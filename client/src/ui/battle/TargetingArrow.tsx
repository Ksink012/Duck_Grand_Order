import { createPortal } from 'react-dom'
import { motion, useAnimationFrame, useMotionValue, type MotionValue } from 'motion/react'

export type Point = { x: number; y: number }

export function TargetingArrow({
  pointer,
  target,
}: {
  pointer: MotionValue<Point>
  target: () => Point | undefined
}) {
  const path = useMotionValue('')
  useAnimationFrame(() => {
    const end = target()
    if (!end) return path.set('')
    const origin = pointer.get()
    const { x, y } = end
    const dx = x - origin.x
    const dy = y - origin.y
    const bend = Math.min(0.22, 96 / Math.max(1, Math.hypot(dx, dy)))
    const cx = origin.x + dx / 2 - dy * bend
    const cy = origin.y + dy / 2 + dx * bend
    path.set(`M ${origin.x} ${origin.y} Q ${cx} ${cy} ${x} ${y}`)
  })
  return createPortal(
    <svg className="target-arrow" aria-hidden="true" fill="none">
      <defs>
        <marker
          id="target-tip"
          viewBox="0 0 26 20"
          refX="24"
          refY="10"
          markerWidth="26"
          markerHeight="20"
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path d="M2 2 L24 10 L2 18 L8 10 Z" fill="var(--seal)" stroke="var(--gold)" strokeWidth="1.5" />
        </marker>
      </defs>
      <motion.path d={path} stroke="var(--deep)" strokeWidth="7" />
      <motion.path d={path} stroke="var(--seal)" strokeWidth="4" />
      <motion.path
        d={path}
        stroke="var(--gold)"
        strokeWidth="3"
        strokeDasharray="11 7"
        animate={{ strokeDashoffset: [0, -18] }}
        transition={{ repeat: Infinity, duration: 0.4, ease: 'linear' }}
        markerEnd="url(#target-tip)"
      />
    </svg>,
    document.body,
  )
}
