import '../../styles/play-style.css'
import { useEffect, useState } from 'react'
import { fetchMyStyle, type PlayStyle, type StyleChart } from '../../runtime/playStyle'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { Modal } from './Controls'

const R = 100
/** 第 i 个角（正上方起，顺时针），离中心 r */
const at = (i: number, r: number) => {
  const turn = ((i * 60 - 90) * Math.PI) / 180
  return [Math.cos(turn) * r, Math.sin(turn) * r] as const
}
const ring = (r: (i: number) => number) =>
  [0, 1, 2, 3, 4, 5].map((i) => at(i, r(i)).map((n) => n.toFixed(1)).join()).join(' ')
const anchor = ['middle', 'start', 'start', 'middle', 'end', 'end'] as const

/** 六维图。small 用在一排排的列表里：字放大，不写分数 */
export function StyleHex({ name, chart, small, onHint }: {
  name: string
  chart: StyleChart
  small?: boolean
  onHint?: (text: string | null) => void
}) {
  const reach = (i: number) => R * Math.max(0.05, chart.axes[i].v / 100)
  const words = chart.axes.map((a) => a.name + a.v).join('，')
  return (
    <svg className="style-hex" data-small={small || undefined} viewBox={small ? '-162 -140 324 286' : '-166 -128 332 264'}
      role={small ? 'img' : 'group'} aria-label={chart.ok ? `${name}：${words}` : name}>
      <polygon className="hex-edge" points={ring(() => R)} />
      {chart.axes.map((a, i) => <line key={a.k} className="hex-spoke" x2={at(i, R)[0]} y2={at(i, R)[1]} />)}
      <polygon className="hex-mid" points={ring(() => R / 2)} />
      {chart.ok && (
        <g className="hex-mine">
          <polygon points={ring(reach)} />
          {!small && chart.axes.map((a, i) => <circle key={a.k} cx={at(i, reach(i))[0]} cy={at(i, reach(i))[1]} r="4.5" />)}
        </g>
      )}
      {chart.axes.map((a, i) => {
        const [x, y] = at(i, R + (small ? 12 : 14))
        const hint = onHint && {
          tabIndex: 0, 'aria-label': `${a.name}${chart.ok ? ' ' + a.v : ''}：${a.hint}`,
          onPointerEnter: () => onHint(`${a.name}：${a.hint}`), onPointerLeave: () => onHint(null),
          onFocus: () => onHint(`${a.name}：${a.hint}`), onBlur: () => onHint(null),
        }
        return (
          <text key={a.k} x={x} y={y + (i === 0 ? 0 : i === 3 ? (small ? 20 : 12) : small ? 8 : 5)} textAnchor={anchor[i]}
            data-top={a.k === chart.top || undefined} {...hint}>
            {a.name}{chart.ok && !small && <tspan dx="6">{a.v}</tspan>}
          </text>
        )
      })}
    </svg>
  )
}

function StyleCard({ name, chart, unit, empty }: { name: string; chart: StyleChart; unit: string; empty: string }) {
  const [hint, setHint] = useState<string | null>(null)
  return (
    <section className="desk-section style-card">
      <div className="row">
        <h2>{name}</h2>
        <span className="spacer" />
        {chart.n > 0 && <small>{chart.n} {unit}</small>}
      </div>
      <strong data-none={!chart.ok || undefined}>{chart.ok ? chart.title : empty}</strong>
      <StyleHex name={name} chart={chart} onHint={setHint} />
      {hint && <p role="status">{hint}</p>}
    </section>
  )
}

export function StylePair({ battle, draft }: PlayStyle) {
  return (
    <div className="style-pair">
      <StyleCard name="战斗风格" chart={battle} unit="局" empty="多打几回合就有了" />
      <StyleCard name="轮抓风格" chart={draft} unit="次" empty="自己抓完一次就有了" />
      {(battle.ok || draft.ok) && <small>虚线是大家的平均</small>}
    </div>
  )
}

/** 自己账号的两张图 */
export function MyStyle() {
  const name = auth((s) => s.account?.name)
  const [style, setStyle] = useState<PlayStyle>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    setFailed(false)
    fetchMyStyle().then((s) => { if (active) setStyle(s) }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [name])
  if (failed) return <p>风格图没有取到，过会儿再打开看看。</p>
  return style ? <StylePair {...style} /> : <div className="style-pair" aria-busy="true" />
}

export function MyStyleModal({ close }: { close: () => void }) {
  return <Modal title="我的风格" close={close}><MyStyle /></Modal>
}
