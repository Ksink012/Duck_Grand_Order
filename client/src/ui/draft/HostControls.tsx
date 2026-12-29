import { useEffect, useState } from 'react'
import type { GameView, RoomView } from '../../protocol/types'
import { getMaps } from '../../runtime/engineBridge'
import { remoteSession } from '../../runtime/RemoteSession'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { useInteractionStore as ui } from '../../stores/interaction'
import { run } from '../common/Controls'
import { readableError } from '../common/uiHelpers'
import { zh } from '../common/labels'
import { GmDrawer } from '../modals/GmDrawer'

async function post<T>(route: 'create' | 'act', body: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/game/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok || result.error) throw Error(result.error || '主持操作失败')
  return result
}

export function HostControls({ room }: { room: RoomView }) {
  if (!room.gm) return null
  const canCreate = !room.config?.draftOnly && ['building', 'done'].includes(room.phase)
  return (
    <>
      <RoomHostTools room={room} />
      {(room.game || canCreate) && <GameControls key={room.room?.id ?? room.id} room={room} />}
    </>
  )
}

export function RoomHostTools({ room }: { room: RoomView }) {
  const [busy, setBusy] = useState(false)
  const [mapping, setMapping] = useState<Record<string, number>>({})
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const auto = ['drafting', 'wishes', 'keeping'].includes(room.phase)
  const left: string[] = room.phase === 'leftover' ? room.leftover ?? [] : []
  const matches = query ? left.filter(id => room.cards?.[id]?.name?.includes(query)) : left
  const pageSize = 20
  const seats = room.seats ?? []
  const requests: { id: string; name: string }[] = room.joinRequests ?? []
  if (!room.gm || (!requests.length && !left.length && !seats.some(s => s.taken))) return null
  async function act(action: Record<string, unknown>) {
    if (busy) return
    setBusy(true)
    await run(() => remoteSession.roomAct(action))
    setBusy(false)
  }
  return (
    <fieldset disabled={busy} className="stack">
      {requests.map(q => (
        <div className="row" key={q.id}>
          {zh(q.name)}
          <button onClick={() => act({ type: 'rejectJoin', request: q.id })}>拒绝入座</button>
        </div>
      ))}
      {seats.some(s => s.taken) && !room.game && (
        <details>
          <summary>座位管理</summary>
          {seats.map((s, seat) => s.taken && (
            <div key={seat} className="row">
              {seat + 1} 席 · {zh(s.name)}
              {auto && <button onClick={() => act({ type: 'auto', seat })}>电脑代选本轮</button>}
              <button onClick={() => {
                if (window.confirm('确认将' + zh(s.name) + '移出座位？')) void act({ type: 'kick', seat })
              }}>移出座位</button>
            </div>
          ))}
        </details>
      )}
      {!!left.length && (
        <>
          <h3>分配余牌 · {left.length} 张</h3>
          <div className="row">
            <input placeholder="按牌名筛选" value={query} onChange={e => {
              setQuery(e.target.value)
              setPage(0)
            }} />
            <button disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
            <small>{page + 1} / {Math.max(1, Math.ceil(matches.length / pageSize))}</small>
            <button disabled={(page + 1) * pageSize >= matches.length} onClick={() => setPage(page + 1)}>下一页</button>
          </div>
          <div style={{ maxHeight: '35vh', overflow: 'auto' }}>
            {matches.slice(page * pageSize, (page + 1) * pageSize).map(card => (
              <label className="row" key={card}>
                {zh(room.cards?.[card]?.name)}
                <span className="spacer" />
                <select value={mapping[card] ?? ''} onChange={e => {
                  const next = { ...mapping }
                  if (e.target.value === '') delete next[card]
                  else next[card] = Number(e.target.value)
                  setMapping(next)
                }}>
                  <option value="">弃掉</option>
                  {seats.map((_, i) => <option key={i} value={i}>第 {i + 1} 包</option>)}
                </select>
              </label>
            ))}
          </div>
          <button className="primary" onClick={() => act({
            type: 'assignLeftover', mapping: Object.entries(mapping).map(([card, seat]) => ({ card, seat })),
          })}>确认分配并开始轮抓 · 弃掉 {left.length - Object.keys(mapping).length} 张</button>
        </>
      )}
    </fieldset>
  )
}

// Keep the room stream alive while previewing or managing its attached game.
function GameControls({ room }: { room: RoomView }) {
  const key = auth(s => s.gmKey)
  const open = ui(s => s.gmDrawerOpen)
  const [busy, setBusy] = useState(false)
  const [mapId, setMapId] = useState('chains')
  const [created, setCreated] = useState<string>()
  const [snapshot, setSnapshot] = useState<GameView>()
  const [error, setError] = useState('')
  const roomId = room.room?.id ?? room.id
  const gameId: string | undefined = room.game || created
  const game = snapshot?.id === gameId ? snapshot : undefined
  const maps = getMaps()

  useEffect(() => {
    if (room.game) setCreated(undefined)
  }, [room.game])

  useEffect(() => {
    if (!gameId || !key || busy) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh(id: string) {
      try {
        const next = await remoteSession.fetchGmGameState(id)
        if (stopped) return
        setSnapshot(next)
        setError('')
        if (!open) return
      } catch (e) {
        if (stopped) return
        setError(readableError(e))
      }
      timer = setTimeout(() => refresh(id), 3000)
    }
    void refresh(gameId)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [gameId, key, room.gameStarted, open, busy])

  async function request(action?: Record<string, unknown>) {
    if (busy) return false
    setBusy(true)
    try {
      return await run(async () => {
        const { mode, lastChainMode } = auth.getState()
        if (mode !== 'remote' || !room.gm || !key || !roomId || auth.getState().roomId !== roomId)
          throw Error('请重新登录主持席')
        const act = async (game: string, action: Record<string, unknown>) =>
          (await post<{ view: GameView }>('act', { key, game, action })).view
        if (action && gameId) {
          setSnapshot(await act(gameId, action))
        } else if (!action) {
          const { id } = await post<{ id: string }>('create', {
            key, fromRoom: roomId, name: room.room?.name ?? room.name, chainMode: lastChainMode, mapId,
          })
          if (auth.getState().roomId !== roomId) return
          setCreated(id)
          let next = await remoteSession.fetchGmGameState(id)
          // Older hosts ignore mapId on create. Only correct a mismatched lobby.
          if (next.phase === 'lobby' && next.mapId !== mapId && auth.getState().roomId === roomId)
            next = await act(id, { type: 'setMap', mapId })
          setSnapshot(next)
        }
      })
    } finally {
      setBusy(false)
    }
  }

  if (!key) return <small>请重新登录主持席</small>
  if (!gameId) return (
    <div className="row">
      <label>地图 <select value={mapId} disabled={busy} onChange={e => setMapId(e.target.value)}>
        {Object.values(maps).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>
      <button className="primary" disabled={busy} onClick={() => request()}>创建联机对局</button>
    </div>
  )
  return (
    <div className="stack">
      <div className="row">
        <b>对局 · {gameId}</b>
        {game && maps[game.mapId]?.name}
        {!room.gameStarted && game?.phase === 'lobby' && (
          <>
            <span>已提交御主 · {room.usurperSent?.length ?? 0} 组</span>
            <button className="primary" disabled={busy} onClick={() => request({ type: 'start' })}>
              开始对战
            </button>
          </>
        )}
      </div>
      <div className="row">
        <button disabled={busy} onClick={() => run(() => remoteSession.enterGmGame(gameId))}>
          进入主持视角
        </button>
        <button disabled={!game || busy} onClick={() => ui.getState().setGmDrawerOpen(true)}>主持席</button>
        {error ? <small role="alert">{error}，正在重试</small> : !game && <small>正在读取对局…</small>}
      </div>
      {game && open && <GmDrawer v={game} dispatch={request} />}
    </div>
  )
}
