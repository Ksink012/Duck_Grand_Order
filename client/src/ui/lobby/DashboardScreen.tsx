import { useEffect, useState } from 'react'
import type { AccountView } from '../../protocol/types'
import { listMyCards } from '../../runtime/accountApi'
import { listCustomMaps } from '../../runtime/customMaps'
import { computeCareerStats, listArchivedMatches } from '../../runtime/matchArchive'
import { remoteSession as remote } from '../../runtime/RemoteSession'
import { isTurnNotifyEnabled, setTurnNotifyEnabled } from '../../runtime/turnNotifier'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { run } from '../common/Controls'
import { FeedbackButton } from '../common/FeedbackButton'
import { MyStyle } from '../common/StyleCharts'
import { phaseLabel } from '../common/uiHelpers'
import { zh } from '../common/labels'
import { ReplayModal } from '../modals/ReplayModal'
import { AccountMenu } from './AccountMenu'
import { AccountSecurityModal } from './AccountSecurityModal'
import { FeedbackPanel } from './FeedbackPanel'
import { LibraryPanel } from './LibraryPanel'
import { MapEditorModal } from './MapEditorModal'
import { MyCardsPanel } from './MyCardsPanel'
import { StylePanel } from './StylePanel'

export function ResumeList({ account }: { account: AccountView }) {
  const busy = auth(s => s.busy)
  return (
    <fieldset disabled={busy} className="stack" aria-label="继续云端对局">
      {account.games.map((g) => (
        <div className="row" key={g.id}>
          <b>{g.name}</b>
          <small>
            {phaseLabel(g.phase)} · 第 {g.round} 回合
          </small>
          <span className="spacer" />
          <button className="primary" onClick={() => run(() => remote.resumeAccountGame(g))}>
            回到对局
          </button>
        </div>
      ))}
      {account.rooms.map((r) => (
        <div className="row" key={r.id}>
          <b>{r.name}</b>
          <small>{phaseLabel(r.phase)}</small>
          <span className="spacer" />
          <button className="primary" onClick={() => run(() => remote.resumeAccountRoom(r))}>
            回到房间
          </button>
        </div>
      ))}

    </fieldset>
  )
}

function Overview({ cloud, local, mapCount, stats }: {
  cloud: () => void
  local: () => void
  mapCount: number
  stats: ReturnType<typeof computeCareerStats>
}) {
  const { account, busy } = auth()
  const [count, setCount] = useState<number | string>('…')
  useEffect(() => {
    if (!account) return
    let active = true
    listMyCards().then(cards => { if (active) setCount(cards.length) })
      .catch(() => { if (active) setCount('读取失败') })
    return () => { active = false }
  }, [account])
  return (
    <>
      <div className="career-grid">
        {Object.entries({
          总局数: stats.totalMatches,
          胜率: stats.finishedMatches ? stats.winRate + '%' : '—',
          已存卡数: account ? count : '未登录',
          自定义地图数: mapCount,
        }).map(([label, value]) => <div key={label}><small>{label}</small><strong>{value}</strong></div>)}
      </div>
      {account && <MyStyle />}
      <div className="dashboard-columns">
        <section className="desk-section stack">
          <h2>继续对局</h2>
          {account && account.games.length + account.rooms.length > 0
            ? <ResumeList account={account} />
            : <p>{account ? '暂无进行中的云端对局。' : '登录后可继续云端对局和轮抓。'}</p>}
          <div className="row">
            <button className="primary" disabled={busy} onClick={local}>本地开战</button>
            {account && <button disabled={busy} onClick={cloud}>云端单人轮抓</button>}
          </div>
        </section>
        <section className="desk-section stack">
          <h2>扩展工具</h2>
          <div className="row">
            <a href="review.html">轮抓回顾</a>
            <a href="deduce.html">轮抓推演</a>
            <a href="/legacy">旧版界面</a>
          </div>
        </section>
      </div>
    </>
  )
}

const tabs = ['总览', '我的卡', '素材库', '战绩与回放', '地图工坊', '账号与安全'] as const
const gmTabs = ['玩家风格', '反馈'] as const
type Tab = typeof tabs[number] | typeof gmTabs[number]

export function DashboardScreen({ reports, setReports, back, login, cloud, local, mapsChanged }: {
  /** 还没处理的反馈条数，只有 GM 看得到 */
  reports: number
  setReports: (n: number) => void
  back: () => void
  login: () => void
  cloud: () => void
  local: () => void
  mapsChanged: () => void
}) {
  const { account, busy, gmKey } = auth()
  const [chosen, setTab] = useState<Tab>('总览')
  const names: readonly Tab[] = gmKey ? [...tabs, ...gmTabs] : tabs
  const tab = names.includes(chosen) ? chosen : '总览'
  const [maps, setMaps] = useState(listCustomMaps)
  const [matches, setMatches] = useState(listArchivedMatches)
  const stats = computeCareerStats(matches)
  const [notify, setNotify] = useState(isTurnNotifyEnabled)
  const [modal, setModal] = useState<'maps' | 'password' | 'replay' | null>(null)
  const prompt = (
    <div className="desk-section stack">
      <p>登录后可管理个人卡片和账号。</p>
      <div><button className="primary" onClick={() => login()}>登录 / 注册</button></div>
    </div>
  )
  return (
    <main className="dashboard">
      <header className="dashboard-header stack">
        <div className="row">
          <button onClick={back}>返回开战大厅</button>
          <span className="spacer" />
          {account ? <AccountMenu account={account} onSwitch={() => login()} />
            : <button onClick={() => login()}>登录 / 注册</button>}
          <FeedbackButton />
        </div>
        <nav aria-label="藏馆工作台">
          {names.map(name => (
            <button key={name} aria-pressed={tab === name} onClick={e => {
              e.currentTarget.closest('main')?.scrollTo(0, 0)
              setTab(name)
            }}>{name}{name === '反馈' && reports > 0 && ` ${reports}`}</button>
          ))}
        </nav>
      </header>
      <section className="dashboard-body stack" aria-label={tab}>
        {tab === '总览' && <Overview key={account?.name} cloud={cloud} local={local} mapCount={maps.length} stats={stats} />}
        {tab === '我的卡' && (account ? <MyCardsPanel /> : prompt)}
        {tab === '素材库' && <LibraryPanel />}
        {tab === '玩家风格' && <StylePanel gmKey={gmKey} />}
        {tab === '反馈' && <FeedbackPanel gmKey={gmKey} onCount={setReports} />}
        {tab === '战绩与回放' && (
          <>
            <div className="row">
              <h2>本机战绩</h2>
              <span>{stats.totalMatches} 局 · 完赛 {stats.finishedMatches} · 获胜 {stats.wins} · 胜率 {stats.winRate}% · 击杀 {stats.totalKills}</span>
              <span className="spacer" />
              <button className="primary" onClick={() => setModal('replay')}>打开回放</button>
            </div>
            {!matches.length && <p>本机还没有对局记录。</p>}
            <div className="collection-grid">
              {matches.map(m => (
                <article className="desk-section stack" key={m.id}>
                  <h3>{zh(m.name)}</h3>
                  <span>{m.finished ? m.won == null ? '已结束' : m.won ? '胜利' : '落败' : '未完赛'} · {m.maxRound} 回合 · {m.kills} 击杀</span>
                  <small>{new Date(m.updatedAt).toLocaleString('zh-CN')} · {m.snapshots.length} 个快照</small>
                </article>
              ))}
            </div>
          </>
        )}
        {tab === '地图工坊' && (
          <>
            <div className="row">
              <h2>本机地图 · {maps.length}</h2>
              <span className="spacer" />
              <button className="primary" onClick={() => setModal('maps')}>地图编辑器 · 新建 / 编辑 / 导入 / 导出</button>
            </div>
            {!maps.length && <p>打开编辑器，创建或导入第一张地图。</p>}
            <div className="collection-grid">
              {maps.map(m => <article className="desk-section" key={m.id}>
                <h3>{m.name}</h3>{m.nodes.length} 地点 · {m.edges.length} 连线
              </article>)}
            </div>
          </>
        )}
        {tab === '账号与安全' && (
          <div className="dashboard-columns">
            {account ? (
              <section className="desk-section stack">
                <h2>{account.name}</h2>
                <p>{account.gm ? 'GM 账号' : '普通账号'} · 云端对局 {account.games.length} · 轮抓房间 {account.rooms.length}</p>
                <div className="row">
                  <button onClick={() => setModal('password')}>修改密码</button>
                  <button onClick={() => login()}>切换账号</button>
                  <button onClick={() => run(() => remote.logout())}>登出</button>
                </div>
              </section>
            ) : prompt}
            <section className="desk-section stack">
              <h2>本机设置</h2>
              <div className="row">
                <button aria-pressed={notify} onClick={() => run(async () => {
                  const result = await setTurnNotifyEnabled(!notify)
                  setNotify(result.enabled)
                })}>浏览器回合提醒 · {notify ? '开' : '关'}</button>
              </div>
            </section>
          </div>
        )}
        {busy && <button onClick={() => { remote.disconnect(); auth.getState().resetSession() }}>取消连接</button>}
      </section>
      {modal === 'replay' && <ReplayModal close={() => { setMatches(listArchivedMatches()); setModal(null) }} />}
      {modal === 'maps' && <MapEditorModal close={() => setModal(null)} onMapsChanged={() => {
        setMaps(listCustomMaps())
        mapsChanged()
      }} />}
      {modal === 'password' && account && <AccountSecurityModal open onClose={() => setModal(null)} />}
    </main>
  )
}
