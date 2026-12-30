import { useRef, type PointerEvent, type ReactNode } from 'react'

interface Props {
  label: string
  /** 每一格显示的字 */
  cells: ReactNode[]
  /** 填到第几格；0 表示一格都没填 */
  value: number
  min?: number
  max?: number
  tone?: string
  disabled?: boolean
  valueText?: string
  onChange: (value: number) => void
}
/** 按格的滑块：点某一格、按住拖动、或者用方向键都可以 */
export function CellBar({ label, cells, value, min = 0, max = cells.length, tone = '', disabled, valueText, onChange }: Props) {
  const track = useRef<HTMLDivElement>(null)
  const clamp = (n: number) => Math.max(min, Math.min(max, n))
  const change = (n: number) => {
    const next = clamp(n)
    if (!disabled && next !== value) onChange(next)
  }
  function drag(e: PointerEvent) {
    const box = track.current!.getBoundingClientRect()
    change(Math.ceil(((e.clientX - box.left) / box.width) * cells.length))
  }
  return (
    <div
      ref={track}
      className={'cellbar ' + tone}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={valueText}
      aria-disabled={disabled}
      onPointerDown={(e) => {
        if (disabled || e.button) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag(e)
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && drag(e)}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
        const next = e.key === 'Home' ? min : e.key === 'End' ? max : step ? value + step : null
        if (next === null) return
        e.preventDefault()
        change(next)
      }}
    >
      {cells.map((cell, i) => (
        <i key={i} data-on={i < value} data-fixed={i < min} data-off={i >= max} data-edge={i === value - 1}>{cell}</i>
      ))}
    </div>
  )
}
