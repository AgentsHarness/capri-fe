import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import pkg from './package.json' with { type: 'json' }

/**
 * Build-stamped version for the settings modal's badge (`v<version>`).
 *
 * APP_VERSION wins when it holds a value; otherwise package.json's version is
 * the fallback, so the badge always shows the version being shipped — in dev
 * too, where it reads package.json.
 *
 * Both guards are deliberate: the old `process.env.APP_VERSION || 'dev'`
 * treated a *set-but-empty* APP_VERSION (exported as `APP_VERSION=` by the
 * retired deploy script) as absent and fell through to "dev", which is how
 * every published build shipped a "vdev" badge. An empty or whitespace value
 * now means "not configured", and a leading "v" is dropped because the badge
 * adds its own.
 */
const appVersionEnv = (process.env.APP_VERSION ?? '').trim().replace(/^v/, '')
const appVersion = appVersionEnv || pkg.version

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        // 只归并首屏需要的 Markdown 基础解析器。rehype-katex、rehype-highlight
        // 和语言包跟随动态入口拆分，避免命令行的 bash 高亮引入所有语言。
        codeSplitting: {
          groups: [
            // Mermaid 的动态导入也要用预加载函数。如果它落进入口包，
            // 每次业务代码更新都会改掉图表分包的 URL，旧页面就无法首次加载。
            {
              name: 'preload-helper',
              test: /vite[\\/]preload-helper\.js$/,
            },
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store)[\\/]/,
            },
            {
              name: 'lucide-vendor',
              test: /node_modules[\\/]lucide-react[\\/]/,
            },
            {
              name: 'markdown-vendor',
              test: /node_modules[\\/](react-markdown|remark[^/]*|micromark[^/]*|mdast-util-[^/]*|hast-util-[^/]*|unist-util-[^/]*|unified|vfile[^/]*|comma-separated-tokens|property-information|space-separated-tokens|stringify-entities|parse-entities|character-entities|decode-named-character-reference|ccount|escape-string-regexp|is-plain-obj|trough|bail|devlop|trim-lines|zwitch|html-void-elements)[\\/]/,
            },
          ],
        },
      },
    },
  },
  define: {
    // Build-stamped version; see appVersion above.
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      // Local mode: forward API/SSE to capri-host.
      // Hub mode: VITE_PROXY_TARGET=http://localhost:8787 pnpm run dev
      '/api': { target: process.env.VITE_PROXY_TARGET || 'http://localhost:8765', changeOrigin: true },
      // Hub live stream (WebSocket). Local host has no /ws/fe — FE falls back to SSE.
      '/ws/fe': {
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:8765',
        changeOrigin: true,
        ws: true,
      },
      // Local capri-host live stream (SSE).
      '/events': {
        target: process.env.VITE_PROXY_TARGET || 'http://localhost:8765',
        changeOrigin: true,
        ws: false,
        configure(proxy) {
          // Host 被强制结束时上游只触发 close，pipe 不会结束浏览器侧的 SSE。
          proxy.on('proxyRes', (upstream, _req, res) => {
            upstream.once('close', () => {
              if (!upstream.complete) res.end()
            })
          })
        },
      },
    },
  },
})
