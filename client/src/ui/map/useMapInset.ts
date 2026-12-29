import { useEffect, type RefObject } from 'react'
import type { StageAPI } from '../../protocol/types'

/** 让地图避开底栏。只增不减，底栏内容变化时地图不会跟着忽大忽小 */
export function useMapInset(stage: StageAPI | null, dock: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = dock.current
    if (!stage || !el) return
    let most = 0
    const measure = () => {
      most = Math.max(most, innerHeight - el.getBoundingClientRect().top)
      stage.setMapInset(most)
    }
    const again = () => {
      most = 0
      measure()
    }
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    window.addEventListener('resize', again)
    return () => {
      watch.disconnect()
      window.removeEventListener('resize', again)
    }
  }, [stage, dock])
}
