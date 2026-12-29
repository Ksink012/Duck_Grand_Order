import { useState, type ReactNode } from 'react'
import { zh } from '../common/labels'
import type { BattleView, GameView, MapDef } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { usePresentationStore } from '../../stores/presentation'
import { findMyGroup, groupName } from '../common/uiHelpers'
import { Modal, send } from '../common/Controls'
import { routes } from '../map/MapOverlay'
import { mapArt } from '../../stage/map/mapArt'

function RetreatMap({ v, children }: { v: GameView; children: ReactNode }) {
  const g = findMyGroup(v)!,
    map: MapDef = getEngines().Gm!.mapFor(v)
  const [to, set] = useState('')
  const bgUrl = (map as MapDef & { bgDataUrl?: string }).bgDataUrl || '/assets/map-bg/' + encodeURIComponent(map.id) + '.jpg'
  const ways = routes(v, g, true)
  const dests = [...new Set(ways.map((w) => w.to))]
  const frames = map.nodes.map((n) => {
    const pic = mapArt[map.id]?.pictures?.[n.id]
    const [px, py, pw, ph] = pic ?? [n.x - 52, n.y - 18, 104, 36]
    return { id: n.id, px, py, pw, ph, x: px + pw / 2, y: py + ph / 2 }
  })
  const nodes = new Map(frames.map((n) => [n.id, n]))
  const lines = mapArt[map.id]?.lines
  function edge(a: string | undefined, b: string, chain: boolean, state: string, key: string) {
    if (!a) return null
    const p = nodes.get(a), q = nodes.get(b)
    if (!p || !q) return null
    const path = (prefix: string) => lines?.[prefix + a + '|' + b] ?? lines?.[prefix + b + '|' + a]
    const points = (chain && path('#')) || path('') || [p.x, p.y, q.x, q.y]
    return <polyline key={key} className={state} points={points.join(' ')} />
  }
  return (
    <>
      <div className="decision-body stack">
        {children}
        <h3>战术撤离 · {to || '留在原地'}</h3>
        <svg className="retreat" aria-label="撤离路线" viewBox={`0 0 ${map.w} ${map.h}`}>
          <rect x={0} y={0} width={map.w} height={map.h} fill="#1b1517" />
          <image href={bgUrl} x={0} y={0} width={map.w} height={map.h} preserveAspectRatio="xMidYMid slice" />
          <rect x={0} y={0} width={map.w} height={map.h} fill="#120c10" fillOpacity="0.28" />
          {map.edges.map(({ a, b }, i) => edge(a, b, false, '', 'edge-' + i))}
          {ways.map((w, i) => edge(g.loc, w.to, w.mode === 'chain', w.to === to ? 'selected' : 'reachable', 'way-' + i))}
          {frames.map((n) => {
            const ok = dests.includes(n.id),
              select = () => ok && set(n.id)
            return (
              <g
                key={n.id}
                className={to === n.id ? 'selected' : n.id === g.loc ? 'here' : ok ? 'reachable' : ''}
                role={ok ? 'button' : undefined}
                aria-pressed={ok ? to === n.id : undefined}
                aria-label={ok ? '选择撤离至' + n.id : undefined}
                tabIndex={ok ? 0 : undefined}
                onClick={select}
                onDoubleClick={() => {
                  if (ok) void send({ type: 'retreat', to: n.id })
                }}
                onKeyDown={(e) => {
                  if (['Enter', ' '].includes(e.key)) {
                    e.preventDefault()
                    select()
                  }
                }}
              >
                <rect className="frame" x={n.px} y={n.py} width={n.pw} height={n.ph} />
                <rect className="tag" x={n.x - n.id.length * 9 - 7} y={n.y - 13} width={n.id.length * 18 + 14} height={26} />
                <text x={n.x} y={n.y} textAnchor="middle" dy=".35em">
                  {n.id}
                </text>
              </g>
            )
          })}
        </svg>
      </div>
      <footer className="decision-actions row">
        <div className="choice-group" role="group" aria-label="撤离目的地">
          {['', ...dests].map((x) => (
            <button type="button" key={x} className="choice-btn"
              aria-pressed={to === x} onClick={() => set(x)}>
              {x || '留在原地'}
            </button>
          ))}
        </div>
        <button className="primary" onClick={() => send({ type: 'retreat', to })}>
          {to ? '确认撤离' : '留守'}
        </button>
      </footer>
    </>
  )
}
type Summary = { groups?: Array<{ id?: string; name: string; alive: boolean; s?: { hp: number }; u?: { hp: number } }> }

function BattleSummary({ v, b }: { v: GameView; b: BattleView }) {
  const summary = b.summary as string | Summary | undefined
  const g = findMyGroup(v)!
  return (
    <section className="decision-summary stack" aria-label="战斗结果">
      <b>{zh(b.why)}</b>
      {b.leavers?.map((l, i) => (
        <div key={i}>
          {zh(l.name || groupName(v, l.group))} · {zh(l.why || l.how || '撤离')}
        </div>
      ))}
      {typeof summary === 'string'
        ? zh(summary)
        : summary?.groups?.map((x, i) => {
            const showHp = v.gm || (x.id ? x.id === g.id : x.name === g.name)
            return (
              <div className="decision-stats row" key={x.id ?? i}>
                <b>{zh(x.name)}</b>
                <span>{x.alive ? '留存' : '退场'}</span>
                {showHp && x.s && <span>幻身生命 {x.s.hp}</span>}
                {showHp && x.u && <span>御主生命 {x.u.hp}</span>}
              </div>
            )
          })}
    </section>
  )
}

export function PostBattleModal({ v, b }: { v: GameView; b: BattleView }) {
  const unlocked = usePresentationStore((s) => s.battleRecapUnlocked)
  const g = findMyGroup(v)!,
    post = b.post?.[g.id]
  const [pick, setPick] = useState('')
  const old = g.units.s.abilities?.filter((a) => a.type !== 'class') ?? []
  const [replace, swap] = useState(old[0]?.id)
  const oldAbility = old.find((a) => a.id === replace)
  if (!unlocked || !b.over || !post || (post.retreat !== null && post.replaced !== null)) return null
  const summary = <BattleSummary v={v} b={b} />
  return (
    <Modal title={'战斗结算 · ' + b.loc} peek>
      {post.retreat === null ? (
        <RetreatMap v={v}>{summary}</RetreatMap>
      ) : (
        <>
          <div className="decision-body stack">
            {summary}
            <h3>替换幻身能力</h3>
            <div className="decision-rewards cards">
              {post.offer.map((pid) => {
                const o = v.offers[pid]
                return (
                  o && (
                    <button
                      key={pid}
                      className="paper"
                      aria-pressed={pick === pid}
                      onClick={() => setPick(pid)}
                    >
                      <strong>{pick === pid && '✓ '}{zh(o.name)}</strong>
                      {zh(o.body)}
                    </button>
                  )
                )
              })}
            </div>
            <div className="replace-grid" role="group" aria-label="选择要被替换的旧能力">
              {old.map((a) => (
                <button type="button" className="choice-btn" key={a.id}
                  aria-pressed={replace === a.id} onClick={() => swap(a.id)}>
                  <small>{a.type === 'noble' ? '宝具' : '技能'}</small> {zh(a.name)}
                </button>
              ))}
            </div>
            {oldAbility && <p>{zh(oldAbility.body)}</p>}
          </div>
          <footer className="decision-actions row">
            <small role="status">
              {!replace ? '没有可替换的能力' : pick ? '已选 ' + zh(v.offers[pick]?.name) : '请选择新能力'}
            </small>
            <button
              className="primary"
              disabled={!pick || !replace}
              onClick={() => send({ type: 'replace', pick, replace })}
            >
              确认替换
            </button>
            <button onClick={() => send({ type: 'replace', pick: null })}>保留原能力</button>
          </footer>
        </>
      )}
    </Modal>
  )
}
