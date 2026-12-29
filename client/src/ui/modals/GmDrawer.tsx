import { useState } from 'react'
import type { GameView } from '../../protocol/types'
import { useInteractionStore } from '../../stores/interaction'
import { Modal, send } from '../common/Controls'
export function GmDrawer({
  v,
  dispatch = send,
}: {
  v: GameView
  dispatch?: (a: Record<string, unknown>) => Promise<boolean>
}) {
  const [text, set] = useState('')
  if (!v.gm) return null
  return (
    <Modal title="主持席" side close={() => useInteractionStore.getState().setGmDrawerOpen(false)}>
      {v.phase === 'lobby' && <button onClick={() => dispatch({ type: 'start' })}>开始对战</button>}
      <button
        disabled={v.phase === 'lobby' || v.phase === 'over'}
        onClick={() => dispatch({ type: 'advance' })}
      >
        强制推进阶段
      </button>
      <button disabled={!v.canUndo} onClick={() => dispatch({ type: 'undo' })}>
        撤销上一步
      </button>
      {v.asks?.map((a) => (
        <button key={a.id} onClick={() => dispatch({ type: 'chooseFor', id: a.id })}>
          代选 · {a.name}
        </button>
      ))}
      <textarea placeholder="公告内容" value={text} onChange={(e) => set(e.target.value)} />
      <button
        disabled={!text.trim()}
        onClick={async () => {
          if (await dispatch({ type: 'announce', text })) set('')
        }}
      >
        发布对局公告
      </button>
    </Modal>
  )
}
