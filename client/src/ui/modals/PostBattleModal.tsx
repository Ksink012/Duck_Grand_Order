import { useState, type ReactNode } from 'react'
import { zh } from '../common/labels'
import type { BattleView, GameView, MapDef } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { usePresentationStore } from '../../stores/presentation'
import { claimLabel, classIconUrl, findMyGroup, groupName } from '../common/uiHelpers'
import { Modal, send } from '../common/Controls'
import { claimsOf } from './ClaimModals'
import { routes } from '../map/MapOverlay'
import { markImage, markPad } from '../map/markImage'
import { mapArt } from '../../stage/map/mapArt'
import { themeFor, type MarkKind } from '../../stage/map/mapThemes'

function RetreatMap({ v, children }: { v: GameView; children: ReactNode }) {
  const g = findMyGroup(v)!,
    map: MapDef = getEngines().Gm!.mapFor(v)
  const [to, set] = useState('')
  const bgUrl = (map as MapDef & { bgDataUrl?: string }).bgDataUrl || '/assets/map-bg/' + encodeURIComponent(map.id) + '.jpg'
  const dests = [...new Set(routes(v, g, true).map((w) => w.to))]
  const [noArt, setNoArt] = useState(false)
  const [hot, setHot] = useState('')
  const nw = map.nw ?? 122, nh = map.nh ?? 66
  const places = map.nodes.map((n) => {
    const [x, y, w, h] = mapArt[map.id]?.pictures?.[n.id] ?? [n.x - nw / 2, n.y - nh / 2, nw, nh]
    // 点击范围：配图加上写在旁边的地名
    const left = Math.min(x, n.x - nw / 2), top = Math.min(y, n.y - nh / 2)
    const hit = {
      x: left, y: top,
      width: Math.max(x + w, n.x + nw / 2) - left, height: Math.max(y + h, n.y + nh / 2) - top,
    }
    return { ...n, px: x, py: y, w, h, hit, here: n.id === g.loc, ok: dests.includes(n.id) }
  })
  const mark = (n: (typeof places)[number], kind: MarkKind | 'current') => (
    <image className="mark" href={markImage(map.id, n.w, n.h, kind)}
      x={n.px - markPad} y={n.py - markPad} width={n.w + markPad * 2} height={n.h + markPad * 2} />
  )
  const here = places.find((n) => n.here)
  return (
    <>
      <div className="decision-body stack">
        {children}
        <h3>战术撤离 · {to || '留在原地'}</h3>
        <svg className="retreat" aria-label="撤离目的地地图" viewBox={`0 0 ${map.w} ${map.h}`}>
          <defs>
            <image id="retreat-art" href={bgUrl} width={map.w} height={map.h} preserveAspectRatio="none" />
          </defs>
          <image href={bgUrl} width={map.w} height={map.h} preserveAspectRatio="none" onError={() => setNoArt(true)} />
          {places.map((n) => !n.ok && !n.here &&
            <rect key={n.id} className="shade" x={n.px} y={n.py} width={n.w} height={n.h} />)}
          {here && mark(here, 'current')}
          {places.map((n) => {
            if (!n.ok) return null
            const picked = to === n.id || hot === n.id
            return (
              <g
                key={n.id}
                className={hot === n.id ? 'hot' : ''}
                style={{ transformOrigin: `${n.px + n.w / 2}px ${n.py + n.h / 2}px` }}
                role="button"
                aria-pressed={to === n.id}
                aria-label={'选择撤离至' + n.id}
                tabIndex={0}
                onPointerEnter={() => setHot(n.id)}
                onPointerLeave={() => setHot('')}
                onClick={() => set(n.id)}
                onDoubleClick={() => void send({ type: 'retreat', to: n.id })}
                onKeyDown={(e) => {
                  if (['Enter', ' '].includes(e.key)) {
                    e.preventDefault()
                    set(n.id)
                  }
                }}
              >
                <svg x={n.px} y={n.py} width={n.w} height={n.h} viewBox={[n.px, n.py, n.w, n.h].join(' ')}>
                  <use href="#retreat-art" />
                </svg>
                {mark(n, picked ? 'pick' : 'move')}
                <rect className="hit" {...n.hit} />
              </g>
            )
          })}
          {here && (
            <g className="me" transform={`translate(${here.px + here.w} ${here.py + (themeFor(map.id).inset ? 20 : -8)})`}>
              <circle r="24" />
              <image href={classIconUrl(g.cls ?? g.units.s.cls)} x="-20" y="-20" width="40" height="40" />
              <circle className="tag" cx="19" cy="-19" r="13" />
              <text x="19" y="-19" textAnchor="middle" dy=".36em">我</text>
            </g>
          )}
          {/* 底图里已经写了地名，只有底图没载入时才补 */}
          {noArt && places.map((n) => <text key={n.id} x={n.x} y={n.y} textAnchor="middle" dy=".35em">{n.id}</text>)}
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
                {showHp && x.s && <span>从者生命 {x.s.hp}</span>}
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
  const claims = claimsOf(v)
  return (
    <Modal title={'战斗结算 · ' + b.loc} peek
      notice={claims.length ? '先处理完战斗结算，再' + claims.map((x) => claimLabel[x.kind]).join('、') : ''}>
      {post.retreat === null ? (
        <RetreatMap v={v}>{summary}</RetreatMap>
      ) : (
        <>
          <div className="decision-body stack">
            {summary}
            <h3>替换从者能力</h3>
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
