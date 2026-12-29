import { useState } from 'react'
import type { GameView, RoomView } from '../../protocol/types'
import { getActiveSession } from '../../runtime/sessionController'
import { remoteSession } from '../../runtime/RemoteSession'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { useInteractionStore as ui } from '../../stores/interaction'
import { run } from '../common/Controls'
import { GmDrawer } from '../modals/GmDrawer'

// RemoteSession owns the room stream. Hosting a game from that same room has
// two additional server operations which aren't exposed on SessionAPI.
export function HostControls({ room }: { room: RoomView }) {
  const [busy, setBusy] = useState(false)
  const [game, setGame] = useState<GameView>()
  const [id, setId] = useState<string>()
  const open = ui((s) => s.gmDrawerOpen)
  const gameId = room.game || id
  async function request(action?: Record<string, unknown>) {
    if (busy) return false
    setBusy(true)
    try {
      return await run(async () => {
        const { gmKey: key, roomId, lastChainMode } = auth.getState()
        if (getActiveSession() !== remoteSession || !room.gm || !key || roomId !== room.room?.id)
          throw Error('请重新登录主持席')
        const response = await fetch(action ? '/api/game/act' : '/api/game/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            action
              ? { key, game: gameId, action }
              : { key, fromRoom: roomId, name: room.room.name, chainMode: lastChainMode },
          ),
        })
        const result = await response.json()
        if (!response.ok || result.error) throw Error(result.error || '主持操作失败')
        if (auth.getState().roomId !== roomId) return
        if (action) setGame(result.view)
        else setId(result.id)
      })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="row">
      {!gameId ? (
        <button disabled={busy} onClick={() => request()}>
          创建联机对局
        </button>
      ) : !room.gameStarted && !game ? (
        <>
          <span>已提交篡者 · {room.usurperSent?.length ?? 0} 组</span>
          <button className="primary" disabled={busy} onClick={() => request({ type: 'start' })}>
            开始对战
          </button>
        </>
      ) : (
        <b>对局进行中 · {gameId}</b>
      )}
      {game && <button onClick={() => ui.getState().setGmDrawerOpen(true)}>主持席</button>}
      {game && open && <GmDrawer v={game} dispatch={request} />}
    </div>
  )
}
