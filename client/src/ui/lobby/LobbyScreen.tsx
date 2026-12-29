import { useEffect, useState } from 'react'
import type { ChainMode, LobbyGameItem, SoloGameOptions, UnitRole } from '../../protocol/types'
import { getMaps, hasEngines, loadSeedLibrary } from '../../runtime/engineBridge'
import { remoteSession as remote } from '../../runtime/RemoteSession'
import { loadLobbyTab, saveLobbyTab } from '../../runtime/sessionPersistence'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { phaseLabel } from '../common/uiHelpers'
import { Modal, RoleSwitch, run } from '../common/Controls'
import { UsurperBuilder } from '../draft/UsurperBuilder'
import { blankUsurper, loadUsurper, saveUsurper, toEngine } from '../draft/usurper'
import { chainLabels } from '../hud/TopBar'
import { RoomSettingsModal } from '../modals/RoomSettingsModal'
import { AuthModal } from './AuthModal'
import { DashboardScreen, Identity, ResumeList } from './DashboardScreen'

function GameJoin({ game }: { game: LobbyGameItem }) {
  const [role, set] = useState<UnitRole>('s')
  const groups: { id: string; name: string }[] = game.groupList ?? []
  const [id, choose] = useState(groups[0]?.id)
  return (
    <div className="row lobby-listing">
      <strong>{game.name}</strong>
      <small>{phaseLabel(game.phase)}</small>
      <select aria-label="加入组别" value={id} onChange={(e) => choose(e.target.value)}>
        {groups.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </select>
      <RoleSwitch role={role} onChange={set} />
      <button
        disabled={!id || game.phase === 'lobby'}
        onClick={() => run(() => remote.joinGame(game.id, id, role))}
      >
        加入对局
      </button>
      <button onClick={() => run(() => remote.watchGame(game.id))}>观战</button>
    </div>
  )
}
function Online({ cloud }: { cloud: () => void }) {
  const { account, gmKey, roomsList, gamesList, busy } = auth()
  const [roomModal, setRoomModal] = useState(false)
  const [id, setId] = useState('')
  const refresh = () => run(() => remote.refreshLists())
  useEffect(() => { void refresh() }, [])
  return (
    <>
      {busy && (
        <button
          onClick={() => {
            remote.disconnect()
            auth.getState().resetSession()
          }}
        >
          取消连接
        </button>
      )}
      <fieldset disabled={busy} className="stack lobby-rooms" aria-label="联机房间">
        <div className="row lobby-join">
          <input value={id} aria-label="房间号" placeholder="房间号" onChange={(e) => setId(e.target.value.trim())} />
          <button className="primary" disabled={!id} onClick={() => run(() => remote.joinRoom(id))}>
            加入房间
          </button>
          <button onClick={refresh}>刷新列表</button>
        </div>
        <h3>轮抓房间</h3>
        {roomsList.length ? (
          roomsList.map((r) => (
            <div className="row lobby-listing" key={r.id}>
              <b>{r.name}</b>
              <small>
                {phaseLabel(r.phase)} · {r.players}/{r.seats}
              </small>
              <span className="spacer" />
              <button onClick={() => run(() => remote.joinRoom(r.id))}>加入</button>
              <button onClick={() => run(() => remote.watchRoom(r.id))}>观战</button>
            </div>
          ))
        ) : (
          <small>暂无公开房间。输入房间号即可加入。</small>
        )}
        <h3>进行中的对局</h3>
        {gamesList.length ? (
          gamesList.map((g) => <GameJoin game={g} key={g.id} />)
        ) : (
          <small>暂无公开对局。稍后点击「刷新列表」查看。</small>
        )}
        {account && <button className="lobby-draft" onClick={cloud}>云端单人轮抓</button>}
        {gmKey && <button className="primary" onClick={() => setRoomModal(true)}>创建房间（含魔女模式 / 设置）</button>}
      </fieldset>
      <RoomSettingsModal open={roomModal} onClose={() => setRoomModal(false)} />
    </>
  )
}
export function LobbyScreen({
  onDraft,
  onQuick,
}: {
  onDraft: (opts: SoloGameOptions) => void
  onQuick: (opts: SoloGameOptions) => void
}) {
  const { lastChainMode, busy, account } = auth()
  const maps = Object.values(getMaps())
  const [mapId, map] = useState(maps.find((m) => m.id === 'chains')?.id ?? maps[0]?.id)
  const [playerCount, count] = useState(4)
  const [mode, control] = useState<NonNullable<SoloGameOptions['mode']>>('su')
  const [chainMode, chain] = useState(lastChainMode)
  const [online, setOnline] = useState(() => loadLobbyTab() === 'online')
  const [usurper, setUsurper] = useState(loadUsurper)
  const [building, build] = useState(false)
  const [dashboard, setDashboard] = useState(false)
  const [login, setLogin] = useState<'account' | 'host' | null>(null)
  useEffect(() => { void run(() => remote.fetchMe()) }, [])
  const show = (next: boolean) => {
    setOnline(next)
    saveLobbyTab(next ? 'online' : 'solo')
  }
  const opts = { mapId, playerCount, mode, chainMode }
  const usurperName = usurper
    ? [usurper.name || usurper.title, usurper.arch].filter(Boolean).join(' · ')
    : '默认御主 · 点这里建卡'
  const ready = hasEngines() && !!mapId
  async function createCloudDraft() {
    const library = await loadSeedLibrary()
    const cards = Object.values(library.cards)
    await remote.createSoloDraft({
      cards,
      config: { seats: playerCount, packSize: 16, leftover: 'discard', rateWindow: false, manualRounds: false },
      seats: Array.from({ length: playerCount }, (_, i) => ({ name: i === 0 ? account?.name || '玩家' : 'AI ' + i, bot: i !== 0 })),
    })
  }
  const cloud = () => void run(createCloudDraft)
  const authModal = login && <AuthModal host={login === 'host'} close={() => setLogin(null)} />
  if (dashboard) return (
    <>
      <DashboardScreen back={() => setDashboard(false)} login={(host) => setLogin(host ? 'host' : 'account')}
        cloud={cloud} local={() => { show(false); setDashboard(false) }}
        mapsChanged={() => {
          const latest = Object.values(getMaps())
          if (!latest.some(m => m.id === mapId)) map(latest[0]?.id ?? 'chains')
        }} />
      {authModal}
    </>
  )
  return (
    <main className="lobby prep">
      <div className="row lobby-tools">
        <small>{busy ? '正在连接…' : ready ? '本地引擎就绪' : '正在准备战场…'}</small>
        <span className="spacer" />
        {account ? <Identity account={account} /> : <button onClick={() => setLogin('account')}>登录 / 注册</button>}
        <button onClick={() => setDashboard(true)}>{account ? '个人控制台' : '藏馆工作台'}</button>
        {account && <button onClick={() => run(() => remote.logout())}>退出</button>}
      </div>
      <section className="lobby-crest">
        <header className="brand">
          <h1>时缝之战</h1>
          <span>圣杯杀</span>
        </header>
        {account && account.games.length + account.rooms.length > 0 && (
          <div className="resume-strip"><ResumeList account={account} /></div>
        )}
      </section>
      <section className="lobby-panel lobby-dock panel stack" aria-labelledby="lobby-mode">
        <header className="row lobby-heading"><h2 id="lobby-mode">准备开战</h2></header>
        <div className="segments lobby-tabs" role="group" aria-label="开战方式">
          <button aria-pressed={!online} onClick={() => show(false)}>单人开战</button>
          <button aria-pressed={online} onClick={() => show(true)}>联机房间</button>
        </div>
        {online ? (
          <Online cloud={cloud} />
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
            <div className="setting" role="group" aria-label="人数">
              人数
              <div className="segments">
                {[2, 3, 4, 5, 6].map((n) => (
                  <button key={n} aria-label={`${n} 人`} onClick={() => count(n)} aria-pressed={n === playerCount}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div className="setting" role="group" aria-label="操控">
              操控
              <div className="segments">
                {(['su', 's', 'u'] as const).map((m, i) => (
                  <button key={m} onClick={() => control(m)} aria-pressed={m === mode}>
                    {['双控', '仅幻身', '仅御主'][i]}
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
            <div className="setting">
              御主
              <button disabled={!ready} title={usurperName} onClick={() => build(true)}>
                {usurperName}
              </button>
            </div>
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
      </section>
      {building && (
        <Modal title="御主建卡" close={() => build(false)}>
          <UsurperBuilder
            u={usurper ?? blankUsurper()}
            onChange={(next) => {
              setUsurper(next)
              saveUsurper(next)
            }}
          />
          <div className="row">
            <small>改动会自动存在这台设备上。</small>
            <span className="spacer" />
            <button className="primary" onClick={() => build(false)}>
              好了
            </button>
          </div>
        </Modal>
      )}
      {authModal}
    </main>
  )
}
