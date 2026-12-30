import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { StageAPI } from '../protocol/types'
import { Stage } from './Stage'

export interface StageCanvasProps {
  stageRef?: RefObject<StageAPI | null>
  onStageReady?: (stage: StageAPI) => void
}

export function StageCanvas({ stageRef, onStageReady }: StageCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const stageInstance = useRef<Stage | null>(null)
  const ready = useRef(onStageReady)
  useLayoutEffect(() => { ready.current = onStageReady }, [onStageReady])

  useLayoutEffect(() => {
    const el = containerRef.current!
    const stage = new Stage(el)
    stageInstance.current = stage
    let drag: { id: number; x: number; y: number; moved: boolean } | null = null
    function down(e: PointerEvent) {
      if (e.button !== 0 || !e.isPrimary || drag) return
      el.setPointerCapture(e.pointerId)
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
    }
    function move(e: PointerEvent) {
      if (!drag && e.isPrimary && e.pointerType !== 'touch') stage.hover(e.clientX, e.clientY)
      if (!drag || drag.id !== e.pointerId) return
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y
      if (!drag.moved && Math.hypot(dx,dy) < 5) return
      if (!drag.moved) stage.clearHover()
      drag.moved = true
      stage.panBy(dx,dy)
      drag.x = e.clientX
      drag.y = e.clientY
    }
    function leave() { stage.clearHover() }
    function cancel(e: PointerEvent) {
      if (drag?.id === e.pointerId) {
        drag = null
        leave()
      }
    }
    function up(e: PointerEvent) {
      if (drag?.id !== e.pointerId) return
      move(e)
      if (!drag.moved) stage.click(e.clientX, e.clientY)
      drag = null
    }
    function wheel(e: WheelEvent) {
      if (!stage.isMap) return
      e.preventDefault()
      const units = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
      stage.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * units * 0.0015))
    }
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !stage.isMap) return
      if (e.target instanceof HTMLElement && (e.target.isContentEditable ||
        e.target.closest('input,textarea,select,button'))) return
      if (e.code === 'Space') stage.focusOwn()
      else if (e.key === '0') stage.cameraRestore()
      else return
      e.preventDefault()
    }

    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)
    el.addEventListener('lostpointercapture', cancel)
    el.addEventListener('wheel', wheel, { passive: false })
    window.addEventListener('keydown', key)
    ready.current?.(stage)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
      el.removeEventListener('lostpointercapture', cancel)
      el.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', key)
      stage.dispose()
      stageInstance.current = null
    }
  }, [])

  useLayoutEffect(() => {
    if (!stageRef) return
    stageRef.current = stageInstance.current
    return () => { stageRef.current = null }
  }, [stageRef])

  return <div ref={containerRef} style={{
    position: 'absolute', inset: 0, overflow: 'hidden', background: '#1b1517',
    userSelect: 'none', touchAction: 'none',
  }} />
}

export default StageCanvas
