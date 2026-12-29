import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useMotionValue, useReducedMotion, useSpring, useTransform } from 'motion/react'
import type { CardView } from '../../protocol/types'
import { useInteractionStore as ui } from '../../stores/interaction'
import { audioManager } from '../../runtime/AudioManager'
import { colorClass } from '../common/uiHelpers'
import { CardText } from '../common/Controls'
import { useShortcut } from '../common/useShortcut'
import { CardFace } from './CardFace'
import { TargetingArrow, type Point } from './TargetingArrow'

type Props = {
  cards: CardView[]
  selected: string[]
  onSelect: (card: CardView) => void
  onClearSelect?: () => void
  onCardPlay: (card: CardView, point?: Point) => void
  onAim?: (card: CardView, point: Point) => void
  aimTarget?: () => Point | undefined
  dropHint?: string
  legal?: (card: CardView) => boolean
}
const spring = { type: 'spring', stiffness: 410, damping: 32 } as const
const railReach = 190
const lift = 60
const isPlayZone = (clientY: number, startY: number) =>
  clientY < Math.max(window.innerHeight - railReach, startY - lift)

function cardClass(card: CardView, playable?: boolean) {
  const state = playable === undefined ? '' : playable ? ' legal' : ' unavailable'
  return 'hand-card engraved paper ' + colorClass(card.color) + state
}

export function HandFan({
  cards,
  selected,
  onSelect,
  onClearSelect,
  onCardPlay,
  onAim,
  aimTarget,
  dropHint,
  legal,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, resize] = useState(400)
  const hovered = ui((s) => s.hoveredCardId)
  const { setHoveredCardId: hover, setDraggingCardId: dragging } = ui.getState()
  const press = useRef<{
    pointer: number
    start: Point
    slot: HTMLButtonElement
    lastX: number
    lastT: number
    moved: boolean
  } | null>(null)
  const [drag, setDrag] = useState<{ id: string; startY: number } | null>(null)
  const [armed, setArmed] = useState(false)
  const suppressClick = useRef(false)
  const suppressMenu = useRef(false)
  const pointer = useMotionValue<Point>({ x: 0, y: 0 })
  const dragX = useMotionValue(0)
  const reduced = useReducedMotion()
  // Keep the instruction on the opposite side of the card without re-rendering on every move.
  const cueX = useTransform(dragX, (x) => x < window.innerWidth / 2 ? '110%' : '-110%')
  const dragY = useMotionValue(0)
  const rawTilt = useMotionValue(0)
  const dragTilt = useSpring(rawTilt, { stiffness: 320, damping: 24 })
  function cancel() {
    const p = press.current
    press.current = null
    if (p) {
      suppressClick.current = true
      if (p.slot.hasPointerCapture(p.pointer)) p.slot.releasePointerCapture(p.pointer)
    }
    setDrag(null)
    setArmed(false)
    rawTilt.set(0)
    dragging(null)
    hover(null)
  }
  useShortcut((e) => {
    if (e.key !== 'Escape') return
    if (press.current) cancel()
    else if (selected.length) onClearSelect?.()
    else return
    e.preventDefault()
  })
  useEffect(() => {
    // A second mouse button can fire mousedown without another pointerdown.
    function rightClick(e: MouseEvent) {
      if (e.button !== 2 || !press.current) return
      e.preventDefault()
      suppressMenu.current = true
      cancel()
    }
    function menu(e: MouseEvent) {
      if (!press.current && !suppressMenu.current) return
      e.preventDefault()
      suppressMenu.current = false
      if (press.current) cancel()
    }
    const ob = new ResizeObserver(([e]) => resize(e.contentRect.width))
    ob.observe(ref.current!)
    window.addEventListener('pointerdown', rightClick, true)
    window.addEventListener('mousedown', rightClick, true)
    window.addEventListener('contextmenu', menu, true)
    window.addEventListener('blur', cancel)
    return () => {
      ob.disconnect()
      window.removeEventListener('pointerdown', rightClick, true)
      window.removeEventListener('mousedown', rightClick, true)
      window.removeEventListener('contextmenu', menu, true)
      window.removeEventListener('blur', cancel)
      hover(null)
      dragging(null)
    }
  }, [hover, dragging])
  useEffect(() => {
    if (drag && !cards.some((c) => c.id === drag.id)) cancel()
  }, [drag, cards])
  const h = cards.findIndex((c) => c.id === hovered)
  const draggedCard = drag ? cards.find((c) => c.id === drag.id) : undefined
  const playable = draggedCard && legal?.(draggedCard)
  const spread = Math.min(90, Math.max(0, width - 112) / Math.max(1, cards.length - 1))
  return (
    <div
      className="fan"
      ref={ref}
      onPointerLeave={() => {
        if (!drag) hover(null)
      }}
    >
      {!cards.length && <small>暂无手牌</small>}
      <AnimatePresence mode="popLayout">
        {cards.map((card, i) => {
          const pos = i - (cards.length - 1) / 2
          const isDragging = drag?.id === card.id
          const available = isDragging ? playable : legal?.(card)
          const focus = drag ? isDragging : i === h
          const on = selected.includes(card.id)
          const tilt = pos * Math.min(5, 28 / cards.length)
          return (
            <motion.button
              key={card.id}
              layoutId={card.id}
              layout="position"
              className="hand-slot"
              aria-pressed={on}
              style={{ zIndex: focus ? 'var(--z-overlay)' : on ? 'var(--z-hud)' : 'auto' }}
              initial={{ x: -200, y: 64, scale: 0.55, opacity: 0 }}
              animate={{ x: pos * spread, y: 0, scale: 1, opacity: isDragging ? 0.18 : 1 }}
              exit={{ y: -120, scale: 0.85, opacity: 0, pointerEvents: 'none' }}
              transition={spring}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return
                suppressClick.current = false
                suppressMenu.current = false
                const now = performance.now()
                press.current = {
                  pointer: e.pointerId,
                  moved: false,
                  start: { x: e.clientX, y: e.clientY },
                  slot: e.currentTarget,
                  lastX: e.clientX,
                  lastT: now,
                }
                dragX.set(e.clientX)
                dragY.set(e.clientY)
                pointer.set({ x: e.clientX, y: e.clientY })
                rawTilt.set(0)
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                const p = press.current
                if (!p || p.pointer !== e.pointerId) return
                if (!p.moved) {
                  if (Math.hypot(e.clientX - p.start.x, e.clientY - p.start.y) < 6) return
                  p.moved = true
                  suppressClick.current = true
                  dragging(card.id)
                  setDrag({ id: card.id, startY: p.start.y })
                }
                const now = performance.now()
                const dt = Math.max(8, now - p.lastT)
                const vx = (e.clientX - p.lastX) / dt
                p.lastX = e.clientX
                p.lastT = now
                const point = { x: e.clientX, y: e.clientY }
                dragX.set(e.clientX)
                dragY.set(e.clientY)
                pointer.set(point)
                rawTilt.set(Math.max(-18, Math.min(18, vx * 14)))
                const inZone = isPlayZone(e.clientY, p.start.y)
                setArmed(inZone)
                if (inZone) onAim?.(card, point)
              }}
              onPointerUp={(e) => {
                const p = press.current
                if (!p || p.pointer !== e.pointerId) return
                const play = e.button === 0 && p.moved && isPlayZone(e.clientY, p.start.y)
                if (p.moved) cancel()
                else press.current = null
                if (play) onCardPlay(card, { x: e.clientX, y: e.clientY })
              }}
              onLostPointerCapture={(e) => {
                if (press.current?.pointer === e.pointerId) cancel()
              }}
              onPointerCancel={cancel}
              onPointerEnter={() => {
                if (!drag && h !== i) {
                  hover(card.id)
                  audioManager.play('cardHover')
                }
              }}
              onFocus={() => hover(card.id)}
              onBlur={() => hover(null)}
              onClick={(e) => {
                if (drag || (suppressClick.current && e.detail) || e.detail > 1) return
                audioManager.play('cardSelect')
                onSelect(card)
              }}
              onDoubleClick={() => {
                if (!drag && !press.current && !suppressClick.current) onCardPlay(card)
              }}
            >
              {/* Keep the hit area still as the paper lifts under the pointer. */}
              <motion.span
                className={cardClass(card, available)}
                initial={false}
                animate={{
                  y: focus && !isDragging ? -41 : on ? -22 : tilt * tilt * 0.09,
                  rotate: focus && !isDragging ? 0 : tilt,
                }}
                transition={spring}
              >
                <CardFace {...card} />
                {available === false && <span className="card-blocked">不可打出</span>}
              </motion.span>
            </motion.button>
          )
        })}
      </AnimatePresence>
      {drag && draggedCard &&
        createPortal(
          <div
            className="play-zone"
            data-armed={armed && playable !== false}
            style={{ top: `max(calc(100dvh - ${railReach}px), ${drag.startY - lift}px)` }}
          >
            <motion.span role="status" style={{ x: cueX }}>
              {playable === false ? '不可打出' : armed ? '松手打出' : '向上拖出打出'}
            </motion.span>
          </div>,
          document.body,
        )}
      {draggedCard && armed && aimTarget && <TargetingArrow pointer={pointer} target={aimTarget} />}
      {draggedCard && armed && dropHint &&
        createPortal(
          <div className="drop-cue" role="status">
            {dropHint}
          </div>,
          document.body,
        )}
      {draggedCard &&
        createPortal(
          <motion.div
            className={
              cardClass(draggedCard, playable) + ' dragging-card' + (armed && playable !== false ? ' armed' : '')
            }
            style={{
              left: 0,
              top: 0,
              x: dragX,
              y: dragY,
              translateX: '-50%',
              translateY: '-50%',
              rotate: reduced ? 0 : dragTilt,
              scale: reduced ? 1 : armed && playable !== false ? 1.08 : 1.04,
            }}
            aria-hidden="true"
          >
            <CardFace {...draggedCard} />
          </motion.div>,
          document.body,
        )}
      {h !== -1 && !drag && (
        <aside role="tooltip" className={'inspector panel stack ' + colorClass(cards[h].color)}>
          <CardText card={cards[h]} />
        </aside>
      )}
    </div>
  )
}
