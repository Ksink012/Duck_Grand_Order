import { useState } from 'react'
import type { RoomView, SoloGameOptions } from '../../protocol/types'
import { getActiveSession, leaveToLobby } from '../../runtime/sessionController'
import { localSession } from '../../runtime/LocalSession'
import { remoteSession } from '../../runtime/RemoteSession'
import { getEngines } from '../../runtime/engineBridge'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { classIconUrl, colorLabel, kindLabel, phaseLabel, toggle } from '../common/uiHelpers'
import { run } from '../common/Controls'

const roomAct = (action: Record<string, unknown>) => run(() => getActiveSession().roomAct!(action))
import { HostControls } from './HostControls'
import { classes, zh } from '../common/labels'
function Wishes() {
  const { E, R } = getEngines()
  const n = E.wishCount()
  const [list, set] = useState<string[]>([])
  return (
    <div className="stack">
      <h3>按顺序选择 {n} 个职阶</h3>
      <div className="row">
        {R.classes.map(({ id }: { id: string }) => (
          <button
            key={id}
            aria-pressed={list.includes(id)}
            disabled={list.length === n && !list.includes(id)}
            onClick={() => set(toggle(list, id))}
          >
            <img className="crest" alt="" src={classIconUrl(id)} />
            {classes[id]} {list.includes(id) && list.indexOf(id) + 1}
          </button>
        ))}
      </div>
      <button
        className="primary"
        disabled={list.length !== n}
        onClick={() => roomAct({ type: 'wishes', wishes: list })}
      >
        提交志愿
      </button>
    </div>
  )
}
const attrs = { str: '筋力', end: '耐久', agi: '敏捷', mag: '魔力', luk: '幸运' }
function Build({ d, opts }: { d: RoomView; opts: SoloGameOptions }) {
  const { E } = getEngines()
  const local = auth((s) => s.mode === 'local')
  const seat = d.seats?.[d.seat ?? 0]
  const kept = d.kept ?? seat?.kept ?? []
  const names = [...new Set<string>(kept.map((id) => d.cards?.[id]?.character).filter(Boolean))]
  const [build, set] = useState<Record<string, any>>(d.build ?? seat?.build ?? {})
  const [style, setStyle] = useState('r')
  const [stats, stat] = useState<Record<string, number>>({ str: 1, end: 1, mag: 1, act: 2 })
  const points = E.servantPoints(build)
  function fill() {
    const keys = Object.keys(attrs)
    const values = Object.fromEntries(
      keys.map((k, i) => [k, Math.floor(points / keys.length) + Number(i < points % keys.length)]),
    )
    set({
      ...build,
      trueName: names[0],
      attrs: values,
      tactic: { r: 8, g: 8, b: 8 },
      berserkColor: 'r',
      casterOpt: '2',
    })
    stat({ str: 1, end: 1, mag: 1, act: 2 })
    setStyle('r')
  }
  const usurper = { name: '篡者', attrs: stats, style }
  async function start() {
    if (!d.game && !(await roomAct({ type: 'build', build, submit: true }))) return
    if (local) await run(() => localSession.startGameFromLocalDraft({ ...opts, usurper }))
    else if (d.game && !d.gameStarted) await roomAct({ type: 'setUsurper', usurper })
    else if (!d.game && d.room?.id?.startsWith('S'))
      await run(() => remoteSession.createSoloGame({ ...opts, usurper }))
  }
  const sum = (key: string) => Object.values<number>(build[key] ?? {}).reduce((n, x) => n + x, 0)
  const fields = (key: string, labels: Record<string, string>) => (
    <div className="row">
      {Object.entries(labels).map(([k, l]) => (
        <label key={k}>
          {l}{' '}
          <input
            type="number"
            min={key === 'attrs' ? 0 : 6}
            max={key === 'attrs' ? 6 : 12}
            value={build[key]?.[k] ?? 0}
            onChange={(e) => set({ ...build, [key]: { ...build[key], [k]: +e.target.value } })}
          />
        </label>
      ))}
    </div>
  )
  return (
    <section className="stack panel build">
      <div className="row">
        <h2>幻身 · {classes[build.cls]}</h2>
        <span className="spacer" />
        <button onClick={fill}>一键填充合法构筑</button>
      </div>
      <label>
        真名{' '}
        <select value={build.trueName ?? ''} onChange={(e) => set({ ...build, trueName: e.target.value })}>
          <option value="">选择真名</option>
          {names.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <b>
        属性 {sum('attrs')} / {points}
      </b>
      {fields('attrs', attrs)}
      <b>战术牌 {sum('tactic')} / 24</b>
      {fields('tactic', { r: '红', g: '绿', b: '蓝' })}
      {build.cls === 'Berserker' && (
        <label>
          狂化{' '}
          <select
            value={build.berserkColor ?? ''}
            onChange={(e) => set({ ...build, berserkColor: e.target.value })}
          >
            {['r', 'g', 'b'].map((c) => (
              <option key={c} value={c}>
                {colorLabel(c)}
              </option>
            ))}
          </select>
        </label>
      )}
      {build.cls === 'Caster' && (
        <label>
          阵地作成{' '}
          <select
            value={build.casterOpt ?? ''}
            onChange={(e) => set({ ...build, casterOpt: e.target.value })}
          >
            <option value="1">方案一</option>
            <option value="2">方案二</option>
          </select>
        </label>
      )}
      <h2>篡者</h2>
      {!local && !d.game && !d.room?.id?.startsWith('S') ? (
        <small>主持人创建对局后可提交篡者。</small>
      ) : (
        <div className="row">
          {Object.entries({ str: '筋力', end: '耐久', mag: '魔力', act: '行动' }).map(([k, l]) => (
            <label key={k}>
              {l}{' '}
              <input
                min="0"
                max="6"
                type="number"
                value={stats[k]}
                onChange={(e) => stat({ ...stats, [k]: +e.target.value })}
              />
            </label>
          ))}
          <select aria-label="战术风格" value={style} onChange={(e) => setStyle(e.target.value)}>
            {['r', 'g', 'b'].map((c) => (
              <option key={c} value={c}>
                {colorLabel(c)}
              </option>
            ))}
          </select>
        </div>
      )}
      {d.gameStarted && d.gameSeat ? (
        <button onClick={() => run(() => remoteSession.joinGame(d.game, d.gameSeat.group, 's'))}>
          进入对战
        </button>
      ) : (
        <button className="primary" onClick={start}>
          {local || d.room?.id?.startsWith('S') ? '开始对战' : d.game ? '提交篡者' : '提交幻身构筑'}
        </button>
      )}
    </section>
  )
}
export function DraftScreen({ d, opts }: { d: RoomView; opts: SoloGameOptions }) {
  const { E } = getEngines()
  const i = d.seat ?? 0,
    s = d.seats?.[i]
  const [keep, set] = useState<string[]>([])
  const picks: string[] = s?.picks ?? d.kept ?? []
  const need = Math.min(d.config?.keep ?? 7, picks.length)
  const keeping = d.phase === 'keeping'
  const pending = s?.pending?.[0]
  const pack: string[] = pending?.options ?? d.hand ?? d.packs?.[d.holder?.[i]] ?? []
  const legal: string[] =
    d.phase === 'drafting' && !pending && !d.gm && d.packs && s ? E.legalPicks(d, i) : pack
  function pick(id: string | null) {
    const common = { pickNo: d.pickNo, previous: s?.selection, card: id }
    return roomAct({ type: pending ? 'record' : s?.selection ? 'repick' : 'pick', ...common })
  }
  function cards(ids: string[], action?: 'pick' | 'keep') {
    return (
      <div className="cards">
        {ids.map((id) => {
          const c = d.cards?.[id]
          if (!c) return null
          const text = (
            <>
              <small>
                {kindLabel(c.type)} · {c.character} {c.hr ? '· 高稀有' : ''}
              </small>
              <strong>{zh(c.name)}</strong>
              {zh(c.body)}
            </>
          )
          return action ? (
            <button
              key={id}
              className="paper"
              disabled={action === 'pick' ? !legal.includes(id) : keep.length >= need && !keep.includes(id)}
              aria-pressed={action === 'pick' ? s?.selection === id : keep.includes(id)}
              onClick={() => (action === 'pick' ? pick(id) : set(toggle(keep, id)))}
            >
              {text}
            </button>
          ) : (
            <article key={id} className="paper">
              {text}
            </article>
          )
        })}
      </div>
    )
  }
  return (
    <main className="draft">
      <header className="row">
        <button onClick={leaveToLobby}>返回大厅</button>
        <h2>
          {d.room?.name || '单人轮抓'} · {phaseLabel(d.phase)}
        </h2>
        {d.phase === 'drafting' && <b>第 {d.pickNo ?? d.pick} 抓</b>}
        <span className="spacer" />
        {auth.getState().mode === 'local' && !['building', 'done'].includes(d.phase) && (
          <button onClick={() => roomAct({ type: 'auto' })}>自动选择</button>
        )}
      </header>
      <div className="stack draft-inner">
        {d.gm || d.phase === 'lobby' ? (
          <>
            <h3>房间号 · {d.room?.id || d.id}</h3>
            {d.seats?.map((seat, j) => (
              <div className="row" key={j}>
                {j + 1} 席 · {zh(seat.name)} {seat.taken ? '已入座' : seat.bot ? '电脑' : '空位'}
                {d.gm && !seat.taken && d.phase === 'lobby' && (
                  <button onClick={() => roomAct({ type: 'setSeat', seat: j, bot: !seat.bot })}>
                    {seat.bot ? '改为空位' : '电脑补位'}
                  </button>
                )}
              </div>
            ))}
            {d.gm &&
              d.joinRequests?.map((q: { id: string; name: string }) => (
                <div key={q.id}>
                  {q.name}
                  <button onClick={() => roomAct({ type: 'approveJoin', request: q.id })}>同意入座</button>
                </div>
              ))}
            {d.gm && d.phase === 'lobby' && (
              <button className="primary" onClick={() => roomAct({ type: 'start' })}>
                开始轮抓
              </button>
            )}
            {d.gm && ['building', 'done'].includes(d.phase) && !d.config?.draftOnly && (
              <HostControls room={d} />
            )}
          </>
        ) : (
          <>
            {d.phase === 'drafting' && (
              <>
                <h3>
                  {pending ? '选择记录牌' : s?.selection ? '已选牌，等待其他席位' : '当前卡包 · 点击抓取'}
                </h3>
                {cards(pack, 'pick')}
                {pending?.optional && <button onClick={() => pick(null)}>跳过记录</button>}
              </>
            )}
            {d.phase === 'wishes' && <Wishes />}
            {keeping && (
              <button
                className="primary"
                disabled={keep.length !== need}
                onClick={() => roomAct({ type: 'keep', cards: keep })}
              >
                确认留牌 {keep.length}/{need}
              </button>
            )}
            {['building', 'done'].includes(d.phase) && !d.config?.draftOnly && <Build d={d} opts={opts} />}
            <h3>已抓取 · {picks.length}</h3>
            {cards(picks, keeping ? 'keep' : undefined)}
          </>
        )}
      </div>
    </main>
  )
}
