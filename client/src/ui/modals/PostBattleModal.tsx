import { useState } from 'react'
import { zh } from '../common/labels'
import type { BattleView, GameView, MapDef } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { usePresentationStore } from '../../stores/presentation'
import { findMyGroup, groupName } from '../common/uiHelpers'
import { Modal, send } from '../common/Controls'
import { routes } from '../map/MapOverlay'

function RetreatMap({ v }: { v: GameView }) {
  const g = findMyGroup(v)!,
    map: MapDef = getEngines().Gm!.mapFor(v)
  const [to, set] = useState('')
  const dests = [...new Set(routes(v, g, true).map((w) => w.to))]
  const nodes = new Map(map.nodes.map((n) => [n.id, n]))
  return (
    <>
      <h3>战术撤离 · {to || '留在原地'}</h3>
      <svg className="retreat" viewBox={[-60, -45, map.w + 120, map.h + 90].join(' ')}>
        {map.edges.map(({ a, b }, i) => {
          const p = nodes.get(a),
            q = nodes.get(b)
          return p && q && <line key={i} x1={p.x} x2={q.x} y1={p.y} y2={q.y} />
        })}
        {map.nodes.map((n) => {
          const ok = dests.includes(n.id),
            select = () => ok && set(n.id)
          return (
            <g
              key={n.id}
              transform={'translate(' + n.x + ' ' + n.y + ')'}
              className={to === n.id ? 'selected' : n.id === g.loc ? 'here' : ok ? 'reachable' : ''}
              role={ok ? 'button' : undefined}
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
              <rect x="-52" y="-18" width="104" height="36" />
              <text textAnchor="middle" dy=".35em">
                {n.id}
              </text>
            </g>
          )
        })}
      </svg>
      <div className="row">
        <select aria-label="撤离目的地" value={to} onChange={(e) => set(e.target.value)}>
          <option value="">留在原地</option>
          {dests.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <button className="primary" onClick={() => send({ type: 'retreat', to })}>
          {to ? '确认撤离' : '留守'}
        </button>
      </div>
    </>
  )
}
type Summary = { groups?: Array<{ name: string; alive: boolean; s?: { hp: number }; u?: { hp: number } }> }
export function PostBattleModal({ v, b }: { v: GameView; b: BattleView }) {
  const unlocked = usePresentationStore((s) => s.battleRecapUnlocked)
  const g = findMyGroup(v)!,
    post = b.post?.[g.id]
  const [pick, setPick] = useState('')
  const old = g.units.s.abilities?.filter((a) => a.type !== 'class') ?? []
  const [replace, swap] = useState(old[0]?.id)
  const oldAbility = old.find((a) => a.id === replace)
  if (!unlocked || !b.over || !post || (post.retreat !== null && post.replaced !== null)) return null
  const summary = b.summary as string | Summary | undefined
  return (
    <Modal title={'战斗结算 · ' + b.loc} peek>
      <b>{zh(b.why)}</b>
      {b.leavers?.map((l, i) => (
        <div key={i}>
          {zh(l.name || groupName(v, l.group))} · {l.why || l.how || '撤离'}
        </div>
      ))}
      {typeof summary === 'string'
        ? summary
        : summary?.groups?.map((x, i) => (
            <small key={i}>
              {zh(x.name)} · {x.alive ? '留存' : '退场'}
              {x.name === g.name || v.gm ? ' · 幻身生命 ' + x.s?.hp + ' · 御主生命 ' + x.u?.hp : ''}
            </small>
          ))}
      {post.retreat === null ? (
        <RetreatMap v={v} />
      ) : (
        <>
          <h3>替换幻身能力</h3>
          <div className="cards">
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
                    <strong>{o.name}</strong>
                    {zh(o.body)}
                  </button>
                )
              )
            })}
          </div>
          <label>
            替换{' '}
            <select value={replace} onChange={(e) => swap(e.target.value)}>
              {old.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          {oldAbility && <p>{zh(oldAbility.body)}</p>}
          <div className="row">
            <button
              className="primary"
              disabled={!pick || !replace}
              onClick={() => send({ type: 'replace', pick, replace })}
            >
              确认替换
            </button>
            <button onClick={() => send({ type: 'replace', pick: null })}>保留原能力</button>
          </div>
        </>
      )}
    </Modal>
  )
}
