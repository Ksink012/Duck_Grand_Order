import { useState } from 'react'
import { zh } from '../common/labels'
import type { GameView } from '../../protocol/types'
import { useInteractionStore } from '../../stores/interaction'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { Modal, send } from '../common/Controls'

function Note() {
  const local = useAuthoritativeStore((s) => s.mode === 'local')
  const [text, set] = useState('')
  return (
    <form
      className="row note"
      onSubmit={async (e) => {
        e.preventDefault()
        if (text.trim() && (await send({ type: 'note', text: text.trim() }))) set('')
      }}
    >
      <input
        aria-label="留言"
        maxLength={300}
        placeholder={local ? '单人对局没有 GM，留言只记进战报' : '给 GM 留言，别的组看不到'}
        value={text}
        onChange={(e) => set(e.target.value)}
      />
      <button disabled={!text.trim()}>留言</button>
    </form>
  )
}
export function LogDrawer({ v, close }: { v: GameView; close?: () => void }) {
  return (
    <Modal title="战报" side blocking close={close ?? (() => useInteractionStore.getState().setLogOpen(false))}>
      {v.me && <Note />}
      {v.log.length
        ? [...v.log].reverse().map((l, i) => (
            <div className="report" key={i}>
              {zh(l.text)}
            </div>
          ))
        : '暂无战报'}
    </Modal>
  )
}
