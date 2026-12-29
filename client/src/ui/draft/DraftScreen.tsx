import { useState } from 'react'
import type { RoomView, SoloGameOptions } from '../../protocol/types'
import { getActiveSession, leaveToLobby } from '../../runtime/sessionController'
import { localSession } from '../../runtime/LocalSession'
import { remoteSession } from '../../runtime/RemoteSession'
import { getEngines } from '../../runtime/engineBridge'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { classIconUrl, colorLabel, kindLabel, phaseLabel, toggle } from '../common/uiHelpers'
import { run } from '../common/Controls'
import { UsurperBuilder } from './UsurperBuilder'
import { blankUsurper, loadUsurper, saveUsurper, toEngine } from './usurper'

const roomAct = (action: Record<string, unknown>) => run(() => getActiveSession().roomAct!(action))
import { HostControls } from './HostControls'
import { WatchRatingBar } from './WatchRatingBar'
import { CardExportModal } from './CardExportModal'
import { classes, zh } from '../common/labels'
type ClassAbility = { name: string; text: string }
type ClassDef = { id: string; label?: string; zh?: string; abilities?: ClassAbility[] }

function Wishes() {
  const { E, R } = getEngines()
  const n = E.wishCount()
  const allClasses: ClassDef[] = R.classes ?? []
  const [list, set] = useState<string[]>([])
  const [inspectId, setInspectId] = useState<string>(allClasses[0]?.id ?? 'Saber')
  const inspected = allClasses.find((c) => c.id === inspectId) ?? allClasses[0]
  return (
    <div className="stack">
      <div className="row">
        <h3>按顺序选择 {n} 个职阶</h3>
        <span className="spacer" />
        <small>悬停或点击查看完整职阶技能</small>
      </div>
      {inspected && (
        <section className="class-preview panel stack" aria-live="polite">
          <div className="row">
            <img className="crest" alt="" src={classIconUrl(inspected.id)} />
            <b>{classes[inspected.id] || inspected.zh || inspected.id}</b>
            <small>{inspected.id}</small>
            {list.includes(inspected.id) && (
              <span className="badge">第 {list.indexOf(inspected.id) + 1} 志愿</span>
            )}
          </div>
          <div className="class-abilities">
            {(inspected.abilities ?? []).map((ab) => (
              <article key={ab.name}>
                <b>【{ab.name}】</b>
                <p>{zh(ab.text)}</p>
              </article>
            ))}
          </div>
        </section>
      )}
      <div className="class-grid">
        {allClasses.map(({ id, abilities = [] }) => {
          const rank = list.indexOf(id)
          const picked = rank >= 0
          return (
            <button
              key={id}
              className="class-btn"
              aria-pressed={picked}
              disabled={list.length === n && !picked}
              onMouseEnter={() => setInspectId(id)}
              onFocus={() => setInspectId(id)}
              onClick={() => {
                setInspectId(id)
                set(toggle(list, id))
              }}
            >
              <span className="row">
                <img className="crest" alt="" src={classIconUrl(id)} />
                <b>{classes[id] || id}</b>
                {picked && <span className="badge">{rank + 1}</span>}
              </span>
              <small>{abilities.map((a) => a.name).join(' · ') || '暂无技能'}</small>
            </button>
          )
        })}
      </div>
      <div className="row">
        <small>已选志愿 {list.length}/{n}</small>
        {list.map((id, i) => (
          <button key={id} aria-label={`移除第 ${i + 1} 志愿「${classes[id] || id}」`}
            onClick={() => set(list.filter((x) => x !== id))}>
            {i + 1}. {classes[id] || id} ×
          </button>
        ))}
        <span className="spacer" />
        {list.length > 0 && <button onClick={() => set([])}>清空</button>}
        <button
          className="primary"
          disabled={list.length !== n}
          onClick={() => roomAct({ type: 'wishes', wishes: list })}
        >
          提交志愿
        </button>
      </div>
    </div>
  )
}
const attrs = { str: '筋力', end: '耐久', agi: '敏捷', mag: '魔力', luk: '幸运' }
type OnLanding = (opts: SoloGameOptions, begin: (opts: SoloGameOptions) => unknown) => void
function Build({ d, opts, onLanding }: { d: RoomView; opts: SoloGameOptions; onLanding: OnLanding }) {
  const { E } = getEngines()
  const local = auth((s) => s.mode === 'local')
  const seat = d.seats?.[d.seat ?? 0]
  const kept = d.kept ?? seat?.kept ?? []
  const names = [...new Set<string>(kept.map((id) => d.cards?.[id]?.character).filter(Boolean))]
  const [build, set] = useState<Record<string, any>>(d.build ?? seat?.build ?? {})
  const [draft, setDraft] = useState(() => loadUsurper() ?? blankUsurper())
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
  }
  async function start() {
    const usurper = toEngine(draft)
    if (!d.game && !(await roomAct({ type: 'build', build, submit: true }))) return
    if (local) onLanding({ ...opts, usurper }, (o) => localSession.startGameFromLocalDraft(o))
    else if (d.game && !d.gameStarted) await roomAct({ type: 'setUsurper', usurper })
    else if (!d.game && d.room?.id?.startsWith('S'))
      onLanding({ ...opts, usurper }, (o) => remoteSession.createSoloGame({ ...o }))
  }
  const sum = (key: string) => Object.values<number>(build[key] ?? {}).reduce((n, x) => n + x, 0)
  const { R } = getEngines()
  const clsDef: ClassDef | undefined = (R.classes ?? []).find((c: ClassDef) => c.id === build.cls)
  const attrDefs: Array<{ k: string; n: string; d: string; v: number[] }> = R.servantAttrs?.attrs ?? []
  const levels: string[] = R.servantAttrs?.levels ?? ['E', 'D', 'C', 'B', 'A', 'A+', 'A++']
  const attrUsed = sum('attrs')
  const tacticUsed = sum('tactic')
  const setAttr = (k: string, lv: number) =>
    set({ ...build, attrs: { ...(build.attrs ?? {}), [k]: lv } })
  const setTactic = (k: string, val: number) =>
    set({ ...build, tactic: { ...(build.tactic ?? {}), [k]: Math.max(6, Math.min(12, val)) } })
  return (
    <section className="stack panel build">
      <div className="row">
        <h2>幻身 · {classes[build.cls] || build.cls}</h2>
        <span className="spacer" />
        <button onClick={fill}>一键填充幻身</button>
      </div>
      {clsDef?.abilities?.length ? (
        <div className="class-preview stack">
          <div className="class-abilities">
            {clsDef.abilities.map((ab) => (
              <article key={ab.name}>
                <b>【{ab.name}】</b>
                <p>{zh(ab.text)}</p>
              </article>
            ))}
          </div>
        </div>
      ) : null}
      <label>
        真名{' '}
        <select value={build.trueName ?? ''} onChange={(e) => set({ ...build, trueName: e.target.value })}>
          <option value="">选择真名</option>
          {names.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <div className="row">
        <b>属性 {attrUsed} / {points}</b>
        <small>还剩 {Math.max(0, points - attrUsed)} 点</small>
      </div>
      <div className="stack">
        {attrDefs.map(({ k, n, d, v }) => {
          const cur = Math.max(0, Math.min(levels.length - 1, Number(build.attrs?.[k] ?? 0)))
          return (
            <div className="stat-picker" key={k}>
              <div className="stat-label">
                <b>{n}</b>
                <small>
                  {levels[cur]} · {zh(d)} {v[cur]}
                </small>
              </div>
              <div className="segments">
                {levels.map((lvName, lv) => {
                  const tooHigh = attrUsed - cur + lv > points
                  return (
                    <button
                      key={lvName}
                      aria-pressed={cur === lv}
                      disabled={tooHigh && cur !== lv}
                      title={`${lvName} · ${zh(d)} ${v[lv]}`}
                      onClick={() => setAttr(k, lv)}
                    >
                      {lvName}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
      <div className="row">
        <b>战术牌 {tacticUsed} / 24</b>
        <button onClick={() => set({ ...build, tactic: { r: 8, g: 8, b: 8 } })}>均衡 8/8/8</button>
        <button onClick={() => set({ ...build, tactic: { r: 12, g: 6, b: 6 } })}>主红 12/6/6</button>
        <button onClick={() => set({ ...build, tactic: { r: 6, g: 12, b: 6 } })}>主绿 6/12/6</button>
        <button onClick={() => set({ ...build, tactic: { r: 6, g: 6, b: 12 } })}>主蓝 6/6/12</button>
      </div>
      <div className="row tactic-picker">
        {([
          ['r', '红'],
          ['g', '绿'],
          ['b', '蓝'],
        ] as const).map(([k, l]) => {
          const val = Number(build.tactic?.[k] ?? 0)
          return (
            <div className="row" key={k}>
              <b>{l}</b>
              <button aria-label={`减少${l}色战术牌`} disabled={val <= 6} onClick={() => setTactic(k, val - 1)}>
                −
              </button>
              <span className="tactic-val">{val}</span>
              <button aria-label={`增加${l}色战术牌`} disabled={val >= 12 || tacticUsed >= 24} onClick={() => setTactic(k, val + 1)}>
                +
              </button>
            </div>
          )
        })}
      </div>
      {build.cls === 'Berserker' && (
        <div className="choice-group" role="group" aria-label="狂化">
          <span>狂化</span>
          {['r', 'g', 'b'].map((c) => (
            <button type="button" key={c} className={"choice-btn color-chip color-" + c}
              aria-pressed={build.berserkColor === c} onClick={() => set({ ...build, berserkColor: c })}>
              {colorLabel(c)}
            </button>
          ))}
        </div>
      )}
      {build.cls === 'Caster' && (
        <div className="choice-group" role="group" aria-label="阵地作成">
          <span>阵地作成</span>
          {['1', '2'].map((k) => (
            <button type="button" key={k} className="choice-btn"
              aria-pressed={build.casterOpt === k} onClick={() => set({ ...build, casterOpt: k })}>
              {k === '1' ? '方案一' : '方案二'}
            </button>
          ))}
        </div>
      )}
      <h2>御主</h2>
      <small>
        草稿存在这台设备上，下次开局还在。
        {!local && !d.game && !d.room?.id?.startsWith('S') && '主持人创建对局后才能提交御主。'}
      </small>
      <UsurperBuilder
        u={draft}
        onChange={(next) => {
          setDraft(next)
          saveUsurper(next)
        }}
      />
      {d.gameStarted && d.gameSeat ? (
        <button onClick={() => run(() => remoteSession.joinGame(d.game, d.gameSeat.group, 's'))}>
          进入对战
        </button>
      ) : (
        <button className="primary" onClick={start}>
          {local || d.room?.id?.startsWith('S') ? '开始对战' : d.game ? '提交御主' : '提交幻身构筑'}
        </button>
      )}
    </section>
  )
}
export function DraftScreen({ d, opts, onLanding }: { d: RoomView; opts: SoloGameOptions; onLanding: OnLanding }) {
  const { E } = getEngines()
  const i = d.seat ?? 0,
    s = d.seats?.[i]
  const [keep, set] = useState<string[]>([])
  const [exportOpen, setExportOpen] = useState(false)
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
              <div className="paper-body">{zh(c.body)}</div>
            </>
          )
          return action ? (
            <button
              key={id}
              className={'paper' + (c.hr ? ' paper-hr' : '')}
              disabled={action === 'pick' ? !legal.includes(id) : keep.length >= need && !keep.includes(id)}
              aria-pressed={action === 'pick' ? s?.selection === id : keep.includes(id)}
              onClick={() => (action === 'pick' ? pick(id) : set(toggle(keep, id)))}
            >
              {text}
            </button>
          ) : (
            <article key={id} className={'paper' + (c.hr ? ' paper-hr' : '')}>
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
        {(d.packLog?.length || ['building', 'done'].includes(d.phase)) && (
          <button onClick={() => setExportOpen(true)}>包记录 / 导出</button>
        )}
        {auth.getState().mode === 'local' && !['building', 'done'].includes(d.phase) && (
          <button onClick={() => roomAct({ type: 'auto' })}>自动选择</button>
        )}
      </header>
      <div className="stack draft-inner">
        {d.watch && <WatchRatingBar room={d} />}
        {d.gm || d.phase === 'lobby' ? (
          <>
            <div className="row">
              <h3>房间号 · {d.room?.id || d.id}</h3>
              <span className="spacer" />
              {d.gm && (
                <>
                  <button
                    onClick={() => roomAct({ type: 'rateWindow', on: d.config?.rateWindow === false })}
                  >
                    {d.config?.rateWindow === false ? '开启观战评价' : '关闭观战评价'}
                  </button>
                  <button onClick={() => roomAct({ type: 'delete' })}>删除房间</button>
                </>
              )}
            </div>
            {d.seats?.map((seat, j) => (
              <div className="row" key={j}>
                {j + 1} 席 · {zh(seat.name)} {seat.taken ? '已入座' : seat.bot ? '电脑' : '空位'}
                {d.gm && !seat.taken && d.phase === 'lobby' && (
                  <button onClick={() => roomAct({ type: 'setSeat', seat: j, bot: !seat.bot })}>
                    {seat.bot ? '改为空位' : '电脑补位'}
                  </button>
                )}
                {d.gm && seat.taken && (
                  <button onClick={() => roomAct({ type: 'kick', seat: j })}>释放座位</button>
                )}
              </div>
            ))}
            {d.gm &&
              d.joinRequests?.map((q: { id: string; name: string }) => (
                <div className="row" key={q.id}>
                  <span>{q.name}</span>
                  <button className="primary" onClick={() => roomAct({ type: 'approveJoin', request: q.id })}>同意入座</button>
                  <button onClick={() => roomAct({ type: 'rejectJoin', request: q.id })}>拒绝</button>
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
            {['building', 'done'].includes(d.phase) && !d.config?.draftOnly && <Build d={d} opts={opts} onLanding={onLanding} />}
            <h3>已抓取 · {picks.length}</h3>
            {cards(picks, keeping ? 'keep' : undefined)}
          </>
        )}
      </div>
      <CardExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        room={d}
        servantBuild={d.build ?? s?.build}
        initialTab={d.packLog?.length ? 'packlog' : 'card'}
      />
    </main>
  )
}
