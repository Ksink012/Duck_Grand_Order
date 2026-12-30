import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { animate, motion, useMotionValue, useReducedMotion, useTransform, type MotionValue } from 'motion/react'
import { audioManager } from '../../runtime/AudioManager'

const mod = (x: number, n: number) => ((x % n) + n) % n
/** 滚筒：每格转过的角度、半径 */
const TURN = 25, RADIUS = 140, ROW = 59

function Row({ name, i, n, loop, pos, on, pick }: {
  name: string
  i: number
  n: number
  loop: boolean
  pos: MotionValue<number>
  on: boolean
  pick: () => void
}) {
  // 离中间那格有几格远；够多时首尾相接
  const off = useTransform(pos, (p) => (loop ? mod(i - p + n / 2, n) - n / 2 : i - p))
  const y = useTransform(off, (d) => Math.sin(Math.max(-90, Math.min(90, d * TURN)) * Math.PI / 180) * RADIUS)
  const scaleY = useTransform(off, (d) => Math.max(0, Math.cos(Math.min(90, Math.abs(d) * TURN) * Math.PI / 180)))
  const opacity = useTransform(off, (d) => Math.max(0, 1 - Math.abs(d) * 0.38))
  const [, main, from] = name.match(/^(.+?)([（(].+)$/) ?? [, name, '']
  return (
    <motion.li role="option" aria-selected={on} style={{ y, scaleY, opacity }} onClick={pick}>
      {main}{from && <small>{from}</small>}
    </motion.li>
  )
}

/** 真名：老虎机那样竖着滚的转盘，停在中间那格的就是选中的。滚轮、拖动、点名字、上下键都能转 */
export function NameReel({ names, value, disabled, onChange }: {
  names: string[]
  value?: string
  disabled?: boolean
  onChange: (name: string) => void
}) {
  const n = names.length
  const loop = n >= 5
  const at = names.indexOf(value ?? '')
  const pos = useMotionValue(Math.max(0, at))
  const aim = useRef(Math.max(0, at))
  const reduced = useReducedMotion()
  const box = useRef<HTMLUListElement>(null)
  const drag = useRef<{ y: number; from: number; moved: boolean; last: number; at: number; speed: number } | null>(null)
  const dragged = useRef(false)

  function roll(to: number) {
    aim.current = loop ? to : Math.max(0, Math.min(n - 1, to))
    animate(pos, aim.current, reduced ? { duration: 0 } : { type: 'spring', stiffness: 210, damping: 25 })
    const name = names[mod(aim.current, n)]
    if (name !== value) onChange(name)
  }
  /** 走近路转到第 i 个 */
  const nearest = (i: number) => (loop ? i + Math.round((aim.current - i) / n) * n : i)

  // 停在中间的就是选中的，所以一开始就选着第一个
  useEffect(() => {
    if (at < 0 && !disabled && n) onChange(names[0])
    else if (at >= 0 && mod(aim.current, n) !== at) roll(nearest(at))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, n, disabled])
  // 每转过一格响一下
  useEffect(() => {
    let row = Math.round(pos.get())
    return pos.on('change', (p) => {
      if (Math.round(p) === row) return
      row = Math.round(p)
      audioManager.play('diceTick')
    })
  }, [pos])
  // 鼠标真的移到转盘上才接管滚轮，只是滚动页面路过时不拦
  const live = useRef({ roll, off: false })
  live.current = { roll, off: !!disabled || n < 2 }
  useEffect(() => {
    const el = box.current!
    let armed = false, quiet = 0
    const arm = (e: globalThis.PointerEvent) => { if (e.movementX || e.movementY) armed = true }
    const leave = () => { armed = false }
    const wheel = (e: WheelEvent) => {
      if (!armed || live.current.off || !e.deltaY) return
      e.preventDefault()
      if (e.timeStamp < quiet) return
      quiet = e.timeStamp + 70
      live.current.roll(aim.current + Math.sign(e.deltaY))
    }
    el.addEventListener('pointermove', arm)
    el.addEventListener('pointerleave', leave)
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      el.removeEventListener('pointermove', arm)
      el.removeEventListener('pointerleave', leave)
      el.removeEventListener('wheel', wheel)
    }
  }, [])

  function down(e: PointerEvent) {
    dragged.current = false
    if (disabled || n < 2 || e.button) return
    drag.current = { y: e.clientY, from: pos.get(), moved: false, last: e.clientY, at: e.timeStamp, speed: 0 }
  }
  function move(e: PointerEvent) {
    const d = drag.current
    if (!d) return
    if (!d.moved && Math.abs(e.clientY - d.y) < 5) return
    if (!d.moved) {
      d.moved = dragged.current = true
      box.current!.setPointerCapture(e.pointerId)
    }
    d.speed = (e.clientY - d.last) / Math.max(1, e.timeStamp - d.at)
    d.last = e.clientY
    d.at = e.timeStamp
    const p = d.from - (e.clientY - d.y) / ROW
    pos.set(loop ? p : Math.max(-0.4, Math.min(n - 0.6, p)))
  }
  function up() {
    const d = drag.current
    drag.current = null
    // 甩一下会多转几格
    if (d?.moved) roll(Math.round(pos.get() - Math.max(-3, Math.min(3, d.speed * 2.4))))
  }
  function key(e: KeyboardEvent) {
    const by = { ArrowUp: -1, ArrowDown: 1 }[e.key]
    if (!by || disabled) return
    e.preventDefault()
    roll(aim.current + by)
  }
  return (
    <div className="name-reel" data-off={disabled || undefined}>
      <ul ref={box} role="listbox" aria-label="真名" tabIndex={disabled ? -1 : 0} onKeyDown={key}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {names.map((name, i) => (
          <Row key={name} name={name} i={i} n={n} loop={loop} pos={pos} on={i === at}
            pick={() => { if (!disabled && !dragged.current) roll(nearest(i)) }} />
        ))}
      </ul>
    </div>
  )
}
