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
        // 主 chunk 拆 vendor：react 系与 markdown 栈各归一组独立 chunk。
        // 收益在缓存——vendor 只在依赖升级时重下，日常发版只更新小的
        // 业务 chunk；顺带把主 chunk 压回 500 kB 警告线内。
        // 注意：test 必须精确到包名，绝不能用 /node_modules/ 裸匹配——
        // 会把 mermaid/katex 的懒加载 chunk 合并进 vendor，破坏按需加载。
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store)[\\/]/,
            },
            {
              name: 'markdown-vendor',
              test: /node_modules[\\/](react-markdown|remark[^/]*|rehype[^/]*|micromark[^/]*|mdast-util-[^/]*|hast-util-[^/]*|unist-util-[^/]*|unified|vfile[^/]*|highlight\.js|lowlight|comma-separated-tokens|property-information|space-separated-tokens|stringify-entities|parse-entities|character-entities|decode-named-character-reference|ccount|escape-string-regexp|is-plain-obj|trough|bail|devlop|trim-lines|zwitch|html-void-elements)[\\/]/,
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
