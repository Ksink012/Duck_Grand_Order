import { useRef } from 'react'
import { CellBar } from './CellBar'

type Color = 'r' | 'g' | 'b'
export type Tactic = Record<Color, number>
const rows: [Color, string, string][] = [['r', '红', '猛击'], ['g', '绿', '迅击'], ['b', '蓝', '技击']]
const presets: [string, Tactic][] = [
  ['均衡', { r: 8, g: 8, b: 8 }],
  ['主红', { r: 12, g: 6, b: 6 }],
  ['主绿', { r: 6, g: 12, b: 6 }],
  ['主蓝', { r: 6, g: 6, b: 12 }],
]
const MIN = 6, MAX = 12, TOTAL = 24
export const balancedTactic: Tactic = { r: 8, g: 8, b: 8 }
export const isTactic = (t?: Partial<Tactic>): t is Tactic =>
  rows.every(([k]) => (t?.[k] ?? 0) >= MIN && t![k]! <= MAX) && t!.r! + t!.g! + t!.b! === TOTAL

/** 战术牌固定 24 张：调一种颜色，另外两种自动补齐，永远是合法的分布 */
export function TacticSlider({ value, disabled, onChange }: { value: Tactic; disabled?: boolean; onChange: (t: Tactic) => void }) {
  // 上一次调过的颜色尽量不动，先从另一种里匀
  const last = useRef<Color | null>(null)
  function set(color: Color, n: number) {
    const next = { ...value, [color]: n }
    const others = rows.map(([k]) => k).filter((k) => k !== color)
    let diff = TOTAL - (next.r + next.g + next.b)
    const step = Math.sign(diff)
    const free = (k: Color) => (step > 0 ? next[k] < MAX : next[k] > MIN)
    while (diff) {
      const open = others.filter(free)
      const fresh = open.filter((k) => k !== last.current || last.current === color)
      const pool = fresh.length ? fresh : open
      const k = pool.sort((a, b) => step * (next[a] - next[b]))[0]
      next[k] += step
      diff -= step
    }
    last.current = color
    onChange(next)
  }
  return (
    <div className="tactics">
      <div className="tactic-presets" role="group" aria-label="预设分布">
        {presets.map(([name, t]) => (
          <button type="button" key={name} disabled={disabled}
            aria-pressed={rows.every(([k]) => value[k] === t[k])}
            onClick={() => {
              last.current = null
              onChange(t)
            }}>
            <b>{name}</b>
            <span>{t.r} / {t.g} / {t.b}</span>
            <i aria-hidden>{rows.map(([k]) => <u key={k} className={'tone-' + k} style={{ flexGrow: t[k] }} />)}</i>
          </button>
        ))}
      </div>
      {rows.map(([k, name, kind]) => (
        <div className="tactic-row" key={k}>
          <b className={'tone-' + k}>{name}<small>{kind}</small></b>
          <CellBar label={`${name}色战术牌`} tone={'tone-' + k} min={MIN} max={MAX} value={value[k]} disabled={disabled}
            valueText={`${value[k]} 张`} cells={Array.from({ length: MAX }, (_, i) => (i + 1 >= MIN ? i + 1 : ''))}
            onChange={(n) => set(k, n)} />
          <output>{value[k]}<small>张</small></output>
        </div>
      ))}
      <p>共 24 张，每色 6～12 张。红克绿，绿克蓝，蓝克红。</p>
    </div>
  )
}
