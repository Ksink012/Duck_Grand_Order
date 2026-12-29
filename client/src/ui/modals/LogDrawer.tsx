import { zh } from '../common/labels'
import type { GameView } from '../../protocol/types'
import { useInteractionStore } from '../../stores/interaction'
import { Modal } from '../common/Controls'
export function LogDrawer({ v, close }: { v: GameView; close?: () => void }) {
  return (
    <Modal title="战报" side blocking close={close ?? (() => useInteractionStore.getState().setLogOpen(false))}>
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
