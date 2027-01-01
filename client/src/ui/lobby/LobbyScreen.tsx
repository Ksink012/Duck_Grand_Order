import { useEffect, useState } from 'react'
import type { ChainMode, LobbyGameItem, SoloGameOptions, StageAPI, UnitRole } from '../../protocol/types'
import { drawSoloPool, type LibraryCard } from '../../runtime/cardPacks'
import { getMaps, hasEngines, loadSeedLibrary } from '../../runtime/engineBridge'
import { remoteSession as remote } from '../../runtime/RemoteSession'
import { resumePausedLocal } from '../../runtime/sessionController'
import { loadLobbyTab, loadPausedLocal, saveLobbyTab } from '../../runtime/sessionPersistence'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { phaseLabel } from '../common/uiHelpers'
import { meowName } from '../draft/Scramble'
import { RoleSwitch, run } from '../common/Controls'
import { FeedbackButton } from '../common/FeedbackButton'
import { zh } from '../common/labels'
import { MasterStudio } from '../draft/MasterStudio'
import { masterName, useMasters } from '../draft/masters'
import { toEngine } from '../draft/usurper'
import { chainLabels } from '../hud/TopBar'
import { RoomSettingsModal } from '../modals/RoomSettingsModal'
import { AuthModal } from './AuthModal'
import { AccountMenu } from './AccountMenu'
import { DashboardScreen, ResumeList } from './DashboardScreen'
import { useOpenFeedback } from './FeedbackPanel'
import { LobbyCrest, useIntro } from './LobbyCrest'

function GameJoin({ game, host, enter }: { game: LobbyGameItem; host: boolean; enter: (task: () => unknown) => void }) {
  const [role, set] = useState<UnitRole>('s')
  const groups: { id: string; name: string }[] = game.groupList ?? []
  const [id, choose] = useState(groups[0]?.id)
  return (
    <div className="lobby-listing">
      <span><b>{game.name}</b><small>{game.round && game.phase !== 'over' ? `第 ${game.round} 回合 · ${phaseLabel(game.phase)}阶段` : phaseLabel(game.phase)}</small></span>
      {host && <button onClick={() => enter(() => remote.enterGmGame(game.id))}>主持</button>}
      <button onClick={() => enter(() => remote.watchGame(game.id))}>观战</button>
      {!host && game.phase !== 'over' && <div className="listing-join">
        <select aria-label="加入组别" value={id} onChange={(e) => choose(e.target.value)}>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {zh(g.name)}
            </option>
          ))}
        </select>
        <RoleSwitch role={role} onChange={set} />
        <button
          disabled={!id || game.phase === 'lobby'}
          onClick={() => enter(() => remote.joinGame(game.id, id, role))}
        >
          加入
        </button>
      </div>}
    </div>
  )
}
function Online({ cloud, login }: { cloud: () => void; login: () => void }) {
  const { account, gmKey, roomsList, gamesList, busy } = auth()
  const [roomModal, setRoomModal] = useState(false)
  const [id, setId] = useState('')
  // 从者占座位轮抓；御主带卡进房间等审核
  const [as, setAs] = useState<UnitRole>('s')
  const refresh = () => run(() => remote.refreshLists())
  // 入座和观战都要登录：没登录就直接打开登录窗，不用等服务器报错
  const enter = (task: () => unknown) => (account ? void run(task) : login())
  // 正在申请入座的房间：要等主持人同意才会进去
  const [asking, setAsking] = useState('')
  function join(roomId: string, name = roomId) {
    if (gmKey) return enter(() => remote.enterGmRoom(roomId))
    if (!account) return login()
    if (as === 'u') return void run(() => remote.joinMaster(roomId.toUpperCase()))
    setAsking(name)
    void run(() => remote.joinRoom(roomId)).finally(() => setAsking(''))
  }
  useEffect(() => { void refresh() }, [])
  return (
    <>
      {busy && (
        <div className="lobby-waiting" role="status">
          <span>{asking ? <><b>已申请入座「{asking}」</b>主持人同意后自动进入</> : '正在连接…'}</span>
          <button
            onClick={() => {
              remote.disconnect()
              auth.getState().resetSession()
            }}
          >
            {asking ? '撤回申请' : '取消'}
          </button>
        </div>
      )}
      <fieldset disabled={busy} className="stack lobby-rooms" aria-label="联机房间">
        <div className="row lobby-join">
          <input value={id} aria-label="房间号" placeholder="房间号" onChange={(e) => setId(e.target.value.trim())} />
          <button className="primary" disabled={!id} onClick={() => join(id)}>
            {gmKey ? '主持房间' : '加入'}
          </button>
        </div>
        {!gmKey && <div className="setting" role="group" aria-label="入场身份">我当<RoleSwitch role={as} onChange={setAs} /></div>}
        {!account && (
          <button type="button" className="lobby-login" onClick={login}>入座和观战要先登录 · 去登录 / 注册</button>
        )}
        <div className="row lobby-section">
          <h3>轮抓房间</h3>
          <span className="spacer" />
          <button onClick={refresh}>刷新</button>
        </div>
        {roomsList.length ? (
          roomsList.map((r) => (
            <div className="lobby-listing" key={r.id}>
              <span><b>{r.name}</b><small>{phaseLabel(r.phase)} · 从者 {r.players}/{r.seats}{r.masters && ` · 御主 ${r.masters.n}/${r.seats}`}{r.meow && ' · ' + meowName}</small></span>
              {gmKey && <button onClick={() => enter(() => remote.enterGmRoom(r.id))}>主持</button>}
              {(as === 'u' ? r.masters?.open : r.phase === 'lobby') && !gmKey && <button onClick={() => join(r.id, r.name)}>加入</button>}
              <button onClick={() => enter(() => remote.watchRoom(r.id))}>观战</button>
            </div>
          ))
        ) : (
          <small>暂无公开房间。输入房间号即可加入。</small>
        )}
        <div className="row lobby-section"><h3>进行中的对局</h3></div>
        {gamesList.length ? (
          gamesList.map((g) => <GameJoin game={g} host={!!gmKey} key={g.id} enter={enter} />)
        ) : (
          <small>暂无公开对局</small>
        )}
        {account && <button className="lobby-draft" onClick={cloud}>云端单人轮抓</button>}
        {gmKey && <button className="primary" onClick={() => setRoomModal(true)}>创建房间</button>}
      </fieldset>
      <RoomSettingsModal open={roomModal} onClose={() => setRoomModal(false)} />
    </>
  )
}
export function LobbyScreen({
  stage,
  onDraft,
  onQuick,
}: {
  stage: StageAPI | null
  onDraft: (opts: SoloGameOptions) => void
  onQuick: (opts: SoloGameOptions) => void
}) {
  const { lastChainMode, busy, account, gmKey } = auth()
  const [reports, setReports] = useOpenFeedback(gmKey)
  const maps = Object.values(getMaps())
  const [mapId, map] = useState(maps.find((m) => m.id === 'chains')?.id ?? maps[0]?.id)
  const [playerCount, count] = useState(4)
  const [mode, control] = useState<NonNullable<SoloGameOptions['mode']>>('su')
  const [chainMode, chain] = useState(lastChainMode)
  const [online, setOnline] = useState(() => loadLobbyTab() === 'online')
  const { list: masters, active, select: selectMaster } = useMasters()
  const [plain, setPlain] = useState(false)
  const usurper = plain ? undefined : masters.find((c) => c.id === active)?.u
  const [studio, setStudio] = useState(false)
  const [dashboard, setDashboard] = useState(false)
  const [login, setLogin] = useState(false)
  useEffect(() => { void run(() => remote.fetchMe()) }, [])
  const [paused] = useState(loadPausedLocal)
  const intro = useIntro(stage)
  const show = (next: boolean) => {
    setOnline(next)
    saveLobbyTab(next ? 'online' : 'solo')
  }
  const opts = { mapId, playerCount, mode, chainMode }
  const ready = hasEngines() && !!mapId
  async function createCloudDraft() {
    const library = await loadSeedLibrary()
    const { cards, packSize } = drawSoloPool(Object.values<LibraryCard>(library.cards), playerCount)
    await remote.createSoloDraft({
      cards,
      config: { seats: playerCount, packSize, leftover: 'discard', rateWindow: false, manualRounds: false },
      seats: Array.from({ length: playerCount }, (_, i) => ({ name: i === 0 ? account?.name || '玩家' : 'AI ' + i, bot: i !== 0 })),
    })
  }
  const cloud = () => void run(createCloudDraft)
  const authModal = login && <AuthModal close={() => setLogin(false)} />
  if (studio) return <MasterStudio close={() => { setStudio(false); setPlain(false) }} />
  if (dashboard) return (
    <>
      <DashboardScreen reports={reports} setReports={setReports} back={() => setDashboard(false)} login={() => setLogin(true)}
        cloud={cloud} local={() => { show(false); setDashboard(false) }}
        mapsChanged={() => {
          const latest = Object.values(getMaps())
          if (!latest.some(m => m.id === mapId)) map(latest[0]?.id ?? 'chains')
        }} />
      {authModal}
    </>
  )
  return (
    <main className="lobby prep" data-intro={intro.playing || undefined}>
      <div className="row lobby-tools">
        <small>{busy ? '正在连接…' : ready ? '本地引擎就绪' : '正在准备战场…'}</small>
        <span className="spacer" />
        <button disabled={!ready} onClick={() => setStudio(true)}>御主建卡</button>
        <button onClick={() => setDashboard(true)}>{account ? '个人控制台' : '藏馆工作台'}{reports > 0 && ` · ${reports} 条反馈`}</button>
        {account ? <AccountMenu account={account} onSwitch={() => setLogin(true)} />
          : <button onClick={() => setLogin(true)}>登录 / 注册</button>}
        <FeedbackButton />
      </div>
      <LobbyCrest stage={stage} intro={intro}>
        {(paused || (account && account.games.length + account.rooms.length > 0)) && (
          <div className="resume-strip">
            {paused && (
              <button type="button" className="lobby-paused" disabled={busy || !ready} onClick={() => run(resumePausedLocal)}>
                <b>接着上次的{paused.kind === 'draft' ? '单人轮抓' : '单人对局'}</b>
                <span>{paused.kind === 'draft'
                  ? paused.draftState.phase === 'drafting' ? `第 ${paused.draftState.pickNo} 抓` : phaseLabel(paused.draftState.phase)
                  : `第 ${(paused.gameState as unknown as { round: number }).round} 回合`}</span>
              </button>
            )}
            {account && <ResumeList account={account} />}
          </div>
        )}
      </LobbyCrest>
      <section className="lobby-panel lobby-dock panel stack" aria-labelledby="lobby-mode">
        <header className="row lobby-heading">
          <h2 id="lobby-mode">准备开战</h2>
          <span className="spacer" />
          <a href="/tutorial" target="_blank" rel="noreferrer">战斗教程</a>
        </header>
        <div className="segments lobby-tabs" role="group" aria-label="开战方式">
          <button aria-pressed={!online} onClick={() => show(false)}>单人开战</button>
          <button aria-pressed={online} onClick={() => show(true)}>联机房间</button>
        </div>
        <div className="lobby-body stack">
        {online ? (
          <Online cloud={cloud} login={() => setLogin(true)} />
        ) : (
          <>
            <label className="setting">
              战场
              <select value={mapId} onChange={(e) => map(e.target.value)}>
                {maps.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="setting" role="group" aria-label="对手">
              对手
              <div className="segments">
                {[2, 3, 4, 5, 6].map((n) => (
                  <button key={n} aria-label={`${n - 1} 组 AI 对手`} onClick={() => count(n)} aria-pressed={n === playerCount}>
                    {n - 1} 组
                  </button>
                ))}
              </div>
            </div>
            <div className="setting" role="group" aria-label="操控">
              操控
              <div className="segments">
                {(['su', 's', 'u'] as const).map((m, i) => (
                  <button key={m} onClick={() => control(m)} aria-pressed={m === mode}>
                    {['双控', '仅从者', '仅御主'][i]}
                  </button>
                ))}
              </div>
            </div>
            <div className="setting" role="group" aria-label="连锁">
              连锁
              <div className="segments">
                {(Object.keys(chainLabels) as ChainMode[]).map((k) => (
                  <button key={k} onClick={() => chain(k)} aria-pressed={chainMode === k}>
                    {chainLabels[k]}
                  </button>
                ))}
              </div>
            </div>
            <label className="setting">
              御主
              <select value={usurper ? active : ''} disabled={!ready} onChange={(e) => {
                setPlain(!e.target.value)
                if (e.target.value) selectMaster(e.target.value)
              }}>
                <option value="">默认御主</option>
                {masters.map((c) => <option key={c.id} value={c.id}>{masterName(c.u)} · {c.u.arch}</option>)}
              </select>
            </label>
            <footer className="lobby-actions stack">
              <button
                className="primary start"
                disabled={busy || !ready}
                onClick={() => onQuick({ ...opts, usurper: usurper ? toEngine(usurper) : undefined })}
              >
                {!ready ? '引擎未就绪' : busy ? '筹备中…' : '选择落点'}
              </button>
              <button disabled={!ready || busy} onClick={() => onDraft(opts)}>本地单人轮抓</button>
            </footer>
          </>
        )}
        </div>
      </section>
      {authModal}
    </main>
  )
}
