import { useEffect, useMemo, useState } from 'react'
import type { GameView } from '../../protocol/types'
import {
  clearArchivedMatches, computeCareerStats, deleteArchivedMatch, downloadTextFile,
  exportReplayMarkdown, listArchivedMatches, type ArchivedMatch,
} from '../../runtime/matchArchive'
import { Modal } from '../common/Controls'
import { zh } from '../common/labels'
import { phaseLabel } from '../common/uiHelpers'

type Tab = 'replay' | 'stats'
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8 }
const card = { padding: '10px 12px', border: '1px solid var(--line)', background: 'var(--deep)', gap: 3 }

function Metrics({ items }: { items: [string, string | number][] }) {
  return (
    <div className="stats-grid" style={grid}>
      {items.map(([label, value]) => (
        <div key={label} className="stack" style={card}>
          <small>{label}</small>
          <strong style={{ color: 'var(--gold)', fontSize: 18 }}>{value}</strong>
        </div>
      ))}
    </div>
  )
}

function result(m: ArchivedMatch) {
  if (!m.finished) return '进行中'
  if (m.won == null) return '已结束'
  return m.won ? '胜利' : '未获胜'
}

function matchLabel(m: ArchivedMatch) {
  return [m.name, zh(m.myClass), result(m), new Date(m.updatedAt).toLocaleString('zh-CN')].filter(Boolean).join(' · ')
}

function Timeline({ match, close }: { match: ArchivedMatch; close: () => void }) {
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const last = match.snapshots.length - 1
  const position = Math.min(index, last)
  const s = match.snapshots[position]
  useEffect(() => {
    if (!playing) return
    if (position >= last) {
      setPlaying(false)
      return
    }
    const timer = window.setTimeout(() => setIndex(position + 1), 2000 / speed)
    return () => window.clearTimeout(timer)
  }, [playing, position, last, speed])

  function seek(next: number) {
    setPlaying(false)
    setIndex(next)
  }

  if (!s) return (
    <div className="row">
      <p role="status">这场对局暂无回合记录。</p>
      <button onClick={close}>关闭回放</button>
    </div>
  )
  const spirits = Object.entries(s.spirits).filter(([, n]) => n > 0)
  const filename = match.name || match.id
  return (
    <div className="replay-layout stack">
      <div className="row">
        <strong>{match.myGroupName || '观战'} · {match.mapId}</strong>
        <span className="badge">{result(match)}</span>
        {match.winnerName && <span>胜者 {match.winnerName}</span>}
        {match.winnerWhy && <span>{zh(match.winnerWhy)}</span>}
      </div>
      <div className="stack" style={{ ...card, gap: 10 }}>
        <div className="row">
          <h3 aria-live="polite">第 {s.round} 回合</h3>
          <span>{phaseLabel(s.phase)} · 第 {s.step} 步</span>
          <span className="spacer" />
          <small>共 {match.snapshots.length} 个回合记录</small>
        </div>
        <input type="range" aria-label="选择回合" aria-valuetext={`第${s.round}回合`}
          min={0} max={last} value={position} disabled={!last} style={{ width: '100%' }}
          onChange={(e) => seek(e.target.valueAsNumber)} />
        <div className="row">
          <button disabled={!position} onClick={() => seek(position - 1)}>上一回合</button>
          <button className="primary" disabled={!last} onClick={() => {
            if (!playing && position === last) setIndex(0)
            setPlaying(!playing)
          }}>{playing ? '暂停' : '播放'}</button>
          <button disabled={position === last} onClick={() => seek(position + 1)}>下一回合</button>
          <span className="spacer" />
          <div className="segments" role="group" aria-label="播放速度">
            {[1, 2].map((x) => (
              <button key={x} aria-pressed={speed === x} onClick={() => setSpeed(x)}>{x}x</button>
            ))}
          </div>
        </div>
      </div>
      <Metrics items={[
        ['地点', s.loc || '未知'],
        ['从者生命', `${s.servantHp ?? '—'} / ${s.servantHpMax ?? '—'}`],
        ['御主生命', `${s.usurperHp ?? '—'} / ${s.usurperHpMax ?? '—'}`],
        ['累计击杀', s.kills],
      ]} />
      <div className="row">
        <h3>灵基分布</h3>
        {spirits.length ? spirits.map(([loc, n]) => <span className="badge" key={loc}>{loc} × {n}</span>) : '无灵基'}
      </div>
      <div className="stack" style={{ gap: 6 }}>
        <h3>本回合战斗</h3>
        {s.battles.length ? s.battles.map((b, i) => (
          <div className="row report" key={i}>
            <strong>{b.loc} · 第 {b.round} 战斗轮</strong>
            <span className="badge">{b.over ? '已结束' : '进行中'}</span>
            {b.why && <span>{zh(b.why)}</span>}
          </div>
        )) : <span>暂无战斗记录</span>}
      </div>
      <div className="row">
        <h3>本回合战报</h3><span className="badge">{s.logs.length} 条</span>
        <span className="spacer" />
        <button onClick={() => downloadTextFile(filename + '.md', exportReplayMarkdown(match), 'text/markdown;charset=utf-8')}>
          导出 Markdown
        </button>
        <button onClick={() => downloadTextFile(filename + '.json', JSON.stringify(match, null, 2), 'application/json')}>
          导出 JSON
        </button>
      </div>
      <div key={s.round} className="stack" style={{ maxHeight: '30dvh', overflowY: 'auto' }}>
        {s.logs.length ? s.logs.map((line, i) => <div className="report" key={i}>{zh(line)}</div>) : '暂无战报'}
      </div>
    </div>
  )
}

function Stats({ matches, replay, refresh }: {
  matches: ArchivedMatch[]
  replay: (id: string) => void
  refresh: () => void
}) {
  const stats = computeCareerStats(matches)
  const [error, setError] = useState('')
  function remove(match?: ArchivedMatch) {
    const target = match ? `「${match.name || match.id}」的回放` : `全部 ${matches.length} 场本地对局记录和战绩`
    if (!window.confirm(`确认删除${target}？删除后无法恢复。`)) return
    if (match) deleteArchivedMatch(match.id)
    else clearArchivedMatches()
    const failed = listArchivedMatches().some((m) => !match || m.id === match.id)
    setError(failed ? '删除失败，请检查浏览器存储权限。' : '')
    refresh()
  }
  return (
    <div className="stack">
      <Metrics items={[
        ['总对局', stats.totalMatches],
        ['胜率', stats.finishedMatches ? stats.winRate.toFixed(1) + '%' : '—'],
        ['总击杀', stats.totalKills],
        ['平均回合', stats.avgRounds.toFixed(1)],
        ['常用职阶', zh(stats.favoriteClass) || '—'],
      ]} />
      <small>本机最多保留最近 20 场。胜率按已结束的 {stats.finishedMatches} 场计算，其中 {stats.wins} 场胜利。</small>
      {stats.byClass.length > 0 && (
        <table style={{ textAlign: 'left', borderSpacing: '0 6px' }}>
          <thead style={{ color: 'var(--gold)' }}>
            <tr><th>职阶</th><th>对局</th><th>胜场</th></tr>
          </thead>
          <tbody>
            {stats.byClass.map(({ cls, games, wins }) => (
              <tr key={cls}><td>{zh(cls)}</td><td>{games}</td><td>{wins}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row">
        <h3>最近对局</h3><span className="spacer" />
        <button disabled={!matches.length} onClick={() => remove()}>清空记录</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {matches.map((m) => (
        <div key={m.id} className="row report">
          <div style={{ flex: '1 1 200px' }}>
            <strong>{matchLabel(m)}</strong>
            <div>{m.myGroupName} · {m.maxRound} 回合 · {m.kills} 击杀</div>
          </div>
          <button onClick={() => replay(m.id)}>回放</button>
          <button aria-label={`删除「${m.name || m.id}」的回放`} onClick={() => remove(m)}>删除</button>
        </div>
      ))}
    </div>
  )
}

export function ReplayModal({ currentView, initialTab = 'replay', close }: {
  currentView?: GameView | null
  initialTab?: 'replay' | 'stats'
  close: () => void
}) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [revision, setRevision] = useState(0)
  // Storage events fire in other tabs only. A live view change or local
  // deletion must refresh this tab as well, without resetting the scrubber.
  const matches = useMemo(listArchivedMatches, [currentView, revision])
  const [selected, setSelected] = useState(currentView?.id)
  const match = matches.find((m) => m.id === selected) ?? matches[0]
  const refresh = () => setRevision((n) => n + 1)
  useEffect(() => {
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])
  return (
    <Modal title="对局回放与战绩" close={close}>
      <div className="segments">
        <button aria-pressed={tab === 'replay'} onClick={() => setTab('replay')}>回放时间轴</button>
        <button aria-pressed={tab === 'stats'} onClick={() => setTab('stats')}>个人战绩</button>
      </div>
      {!matches.length ? (
        <div className="row">
          <p role="status">暂无本地对局记录。参与对局后会自动保存回放。</p>
          <button onClick={close}>{currentView ? '返回对局' : '返回大厅'}</button>
        </div>
      ) : tab === 'stats' ? (
        <Stats matches={matches} refresh={refresh} replay={(id) => { setSelected(id); setTab('replay') }} />
      ) : (
        <>
          <select className="replay-select" aria-label="选择对局" title={matchLabel(match)} value={match.id} onChange={(e) => setSelected(e.target.value)}>
            {matches.map((m) => <option key={m.id} value={m.id}>{matchLabel(m)}</option>)}
          </select>
          <Timeline key={match.id} match={match} close={close} />
        </>
      )}
    </Modal>
  )
}
