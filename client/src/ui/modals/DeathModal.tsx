import type { GameView, PendingAttackView } from '../../protocol/types'
import { findMyGroup, targetOf, unitName } from '../common/uiHelpers'
import { Modal, send } from '../common/Controls'
export function DeathModal({ v, p }: { v: GameView; p: PendingAttackView }) {
  const u = findMyGroup(v)!.units.u
  return (
    <Modal title="濒死抉择" peek>
      <h3>{unitName(v, targetOf(p))} 受到致命伤害</h3>
      <div className="row">
        <button
          className="primary"
          disabled={!(u.keys ?? 0) || (u.dead && !u.ghostKey)}
          onClick={() => send({ type: 'death', useKey: true })}
        >
          使用秘钥保命 · 余 {u.keys ?? 0} 枚
        </button>
        <button onClick={() => send({ type: 'death', useKey: false })}>确认退场</button>
      </div>
    </Modal>
  )
}
