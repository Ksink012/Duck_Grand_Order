import '../../styles/host.css'
import { useState } from 'react'
import type { GameView } from '../../protocol/types'
import { useInteractionStore } from '../../stores/interaction'
import { Modal } from '../common/Controls'
import { zh } from '../common/labels'
import { phaseLabel } from '../common/uiHelpers'
import { FlowButtons, GroupTools, MatchTools, Todos, useHostDispatch, type Dispatch } from '../host/HostTools'

/** 轮抓房间里管理它那场对局用的抽屉。进了对局用主持台 */
export function GmDrawer({ v, dispatch }: { v: GameView; dispatch: Dispatch }) {
  const [tab, setTab] = useState('')
  const { busy, perform } = useHostDispatch(dispatch)
  if (!v.gm) return null
  const props = { v, dispatch: perform }
  return (
    <Modal title="主持台" side close={() => useInteractionStore.getState().setGmDrawerOpen(false)}>
      <fieldset disabled={busy} className="stack host-drawer">
        <div className="row">
          <b>{v.phase === 'lobby' ? '等待开局' : `第 ${v.round} 回合 · ${phaseLabel(v.phase)}`}</b>
          <span className="spacer" />
          <FlowButtons {...props} />
        </div>
        <Todos {...props} />
        <div className="segments host-tabs">
          <button aria-pressed={!tab} onClick={() => setTab('')}>整场对局</button>
          {v.groups.map((g) => (
            <button key={g.id} aria-pressed={tab === g.id} onClick={() => setTab(g.id)}>{zh(g.name)}</button>
          ))}
        </div>
        {tab ? <GroupTools key={tab} group={tab} {...props} /> : <MatchTools {...props} />}
      </fieldset>
    </Modal>
  )
}
