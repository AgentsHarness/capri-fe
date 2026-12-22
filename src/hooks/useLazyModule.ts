import { useCallback, useEffect, useState } from 'react'

// 同一分包只下载、初始化一次。每个调用方独立决定何时启用，关闭后保留
// 已加载的模块，重新打开无需等待。undefined 表示未就绪，null 表示加载失败。
export function createModuleHook<T extends object>(load: () => Promise<T>) {
  let loaded: T | undefined
  let pending: Promise<T | null> | undefined

  return function useLazyModule(enabled?: boolean) {
    const [result, setResult] = useState<T | null | undefined>(() => enabled === false ? undefined : loaded)
    // 可用 enabled 随视图打开，也可把 request 作为 React 19 的回调 ref，
    // 等解析器真正输出对应节点再加载。节点卸载时只取消自己的更新。
    const request = useCallback(() => {
      let active = true
      pending ??= load().then(module => {
        loaded = module
        return module
      }).catch(() => {
        pending = undefined
        return null
      })
      void pending.then(module => {
        if (active) setResult(module)
      })
      return () => { active = false }
    }, [])
    const needsLoad = enabled && !result
    useEffect(() => {
      if (needsLoad) return request()
    }, [needsLoad, request])
    return [result, request] as const
  }
}
