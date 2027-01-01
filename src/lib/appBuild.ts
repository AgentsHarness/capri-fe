// 同一个版本号可能重新发布。只比较 Vite 入口资源，忽略运行时追加的分包和代理注入的脚本。
export function appBuild(doc: Document): string | undefined {
  const script = doc.querySelector('script[type="module"][src^="/assets/index-"][src$=".js"]')
  const style = doc.querySelector('link[rel="stylesheet"][href^="/assets/index-"][href$=".css"]')
  if (!script || !style || !doc.getElementById('root')) return
  return script.getAttribute('src') + ' ' + style.getAttribute('href')
}
