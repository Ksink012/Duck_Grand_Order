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
import { ReplayModal } from '../modals/ReplayModal'
import { MapEditorModal } from './MapEditorModal'
import { MyCardsPanel } from './MyCardsPanel'
import { LibraryPanel } from './LibraryPanel'
import { AccountSecurityModal } from './AccountSecurityModal'

function GameJoin({ game }: { game: LobbyGameItem }) {
  const [role, set] = useState<UnitRole>('s')
  const groups: { id: string; name: string }[] = game.groupList ?? []
  const [id, choose] = useState(groups[0]?.id)
  return (
    <div className="row">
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
function Online({ count }: { count: number }) {
  const { account, gmKey, roomsList, gamesList, busy } = auth()
  const [tab, setTab] = useState<'rooms' | 'cards' | 'library'>('rooms')
  const [roomModal, setRoomModal] = useState(false)
  const [pwModal, setPwModal] = useState(false)
  const [name, setName] = useState(''),
    [pw, password] = useState(''),
    [key, setKey] = useState(''),
    [id, setId] = useState('')
  const refresh = () => run(() => remote.refreshLists())
  useEffect(() => {
    void run(async () => {
      await remote.fetchMe()
      await remote.refreshLists()
    })
  }, [])
  async function createCloudDraft() {
    const library = await loadSeedLibrary()
    const cards = Object.values(library.cards)
    await remote.createSoloDraft({
      cards,
      config: { seats: count, packSize: 16, leftover: 'discard', rateWindow: false, manualRounds: false },
      seats: Array.from({ length: count }, (_, i) => ({ name: i === 0 ? account?.name || '玩家' : 'AI ' + i, bot: i !== 0 })),
    })
  }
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
      <div className="segments">
        <button aria-pressed={tab === 'rooms'} onClick={() => setTab('rooms')}>房间与对局</button>
        <button aria-pressed={tab === 'cards'} onClick={() => setTab('cards')}>我的卡</button>
        <button aria-pressed={tab === 'library'} onClick={() => setTab('library')}>素材库</button>
      </div>
      {tab === 'cards' ? (
        <MyCardsPanel />
      ) : tab === 'library' ? (
        <LibraryPanel />
      ) : (
      <fieldset disabled={busy} className="stack">
        {account ? (
          <div className="stack">
            <div className="row">
              <b>已登录 · {account.name}</b>
              <span className="spacer" />
              <button onClick={() => setPwModal(true)}>修改密码</button>
              <button onClick={() => run(createCloudDraft)}>云端单人轮抓</button>
              <button onClick={() => run(() => remote.logout())}>退出登录</button>
            </div>
            {(account.games.length > 0 || account.rooms.length > 0) && (
              <div className="stack">
                <h3>我的进行中场景</h3>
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
              </div>
            )}
          </div>
        ) : (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              void run(() => remote.login(name, pw))
            }}
          >
            <input
              required
              autoComplete="username"
              aria-label="账号" placeholder="账号"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <input
              required
              autoComplete="current-password"
              aria-label="密码" placeholder="密码"
              type="password"
              value={pw}
              onChange={(e) => password(e.target.value)}
            />
            <button className="primary">登录</button>
            <button
              type="button"
              disabled={!pw || !name}
              onClick={() => run(() => remote.register(name, pw))}
            >
              注册
            </button>
          </form>
        )}
        <div className="row">
          <input value={id} aria-label="房间号" placeholder="房间号" onChange={(e) => setId(e.target.value.trim())} />
          <button disabled={!id} onClick={() => run(() => remote.joinRoom(id))}>
            加入房间
          </button>
          <button onClick={refresh}>刷新列表</button>
        </div>
        <h3>轮抓房间</h3>
        {roomsList.length ? (
          roomsList.map((r) => (
            <div className="row" key={r.id}>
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
        <details open={!!gmKey}>
          <summary>主持人 · 创建房间</summary>
          {!gmKey ? (
            <div className="row">
              <input
                type="password"
                aria-label="主持人密钥" placeholder="主持人密钥"
                value={key}
                onChange={(e) => setKey(e.target.value)}
              />
              <button disabled={!key} onClick={() => run(() => remote.gmLogin(key))}>
                主持人登录
              </button>
            </div>
          ) : (
            <div className="row">
              <button className="primary" onClick={() => setRoomModal(true)}>创建房间（含魔女模式 / 设置）</button>
              <button onClick={() => remote.clearGm()}>退出主持</button>
            </div>
          )}
        </details>
      </fieldset>
      )}
      <RoomSettingsModal open={roomModal} onClose={() => setRoomModal(false)} />
      <AccountSecurityModal open={pwModal} onClose={() => setPwModal(false)} />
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
  const [mapsVersion, setMapsVersion] = useState(0)
  const maps = Object.values(getMaps())
  const [mapId, map] = useState(maps.find((m) => m.id === 'chains')?.id ?? maps[0]?.id)
  const [playerCount, count] = useState(4)
  const [mode, control] = useState<NonNullable<SoloGameOptions['mode']>>('su')
  const [chainMode, chain] = useState(lastChainMode)
  const [online, setOnline] = useState(() => loadLobbyTab() === 'online')
  const [usurper, setUsurper] = useState(loadUsurper)
  const [building, build] = useState(false)
  const [replayOpen, setReplayOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  void mapsVersion
  const show = (next: boolean) => {
    setOnline(next)
    saveLobbyTab(next ? 'online' : 'solo')
  }
  const opts = { mapId, playerCount, mode, chainMode }
  const usurperName = usurper
    ? [usurper.name || usurper.title, usurper.arch].filter(Boolean).join(' · ')
    : '默认御主 · 点这里建卡'
  const ready = hasEngines() && !!mapId
  return (
    <main className="lobby">
      <div className="row lobby-tools">
        {account ? (
          <>
            <span className="badge" title={account.name}>账号 · {account.name}</span>
            <button onClick={() => show(true)}>我的对局</button>
            <button onClick={() => run(() => remote.logout())}>退出</button>
          </>
        ) : (
          <button onClick={() => show(true)}>登录 / 注册账号</button>
        )}
      </div>
      <div className="brand">
        <h1>时缝之战</h1>
        <span>圣杯杀</span>
      </div>
      <section className="lobby-panel panel stack">
        <div className="row">
          <h2>{online ? '联机大厅' : '快速单人对局'}</h2>
          <span className="spacer" />
          {online ? <button onClick={() => show(false)}>返回单人</button> : <small>本地引擎</small>}
        </div>
        {online ? (
          <Online count={playerCount} />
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
            <div className="setting">
              人数
              <div className="segments">
                {[2, 3, 4, 5, 6].map((n) => (
                  <button key={n} aria-label={`${n} 人`} onClick={() => count(n)} aria-pressed={n === playerCount}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <div className="setting">
              操控
              <div className="segments">
                {(['su', 's', 'u'] as const).map((m, i) => (
                  <button key={m} onClick={() => control(m)} aria-pressed={m === mode}>
                    {['双控', '仅幻身', '仅御主'][i]}
                  </button>
                ))}
              </div>
            </div>
            <div className="setting">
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
            <button
              className="primary start"
              disabled={busy || !ready}
              onClick={() => onQuick({ ...opts, usurper: usurper ? toEngine(usurper) : undefined })}
            >
              {!ready ? '引擎未就绪' : busy ? '筹备中…' : '选择落点'}
            </button>
            <div className="secondary">
              <button disabled={!ready || busy} onClick={() => onDraft(opts)}>
                本地单人轮抓
              </button>
              <button disabled={busy} onClick={() => show(true)}>
                联机大厅
              </button>
            </div>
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
      <nav className="row" aria-label="辅助入口">
        <button onClick={() => setReplayOpen(true)}>战绩与回放</button>
        <button onClick={() => setEditorOpen(true)}>地图编辑器</button>
        <a href="review.html">轮抓回顾</a>
        <a href="deduce.html">轮抓推演</a>
        <a href="/legacy">旧版界面</a>
      </nav>
      {replayOpen && <ReplayModal initialTab="stats" close={() => setReplayOpen(false)} />}
      {editorOpen && (
        <MapEditorModal
          close={() => setEditorOpen(false)}
          onMapsChanged={() => {
            setMapsVersion((n) => n + 1)
            const latest = Object.values(getMaps())
            if (!latest.some((m) => m.id === mapId)) map(latest[0]?.id ?? 'chains')
          }}
        />
      )}
    </main>
  )
}
