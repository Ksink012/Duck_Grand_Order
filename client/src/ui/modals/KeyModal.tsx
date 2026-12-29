import { useState } from 'react'
import type { GameView, UnitRole } from '../../protocol/types'
import { useInteractionStore as ui } from '../../stores/interaction'
import { findMyGroup, findMyBattle } from '../common/uiHelpers'
import { Modal, Cards, RoleSwitch, send } from '../common/Controls'
export function KeyModal({ v }: { v: GameView }) {
  const g = findMyGroup(v)!,
    us = g.units.u,
    b = findMyBattle(v)
  const [role, setRole] = useState<UnitRole>(v.role ?? 's')
  const [cards, setCards] = useState<string[]>([])
  const [destination, setTo] = useState('')
  const to = v.keyDests?.includes(destination) ? destination : (v.keyDests?.[0] ?? '')
  const close = () => ui.getState().setKeyModalOpen(false)
  async function spend(use: string) {
    if (await send({ type: 'useKey', use, unit: role, cards: use === 'redraw' ? cards : [], to })) close()
  }
  const available = (!us.dead || us.ghostKey) && (us.keys ?? 0) > (b?.forced ? 1 : 0)
  return (
    <Modal title={'秘钥 · 余 ' + (us.keys ?? 0) + ' 枚'} close={close}>
      {available ? (
        <>
          <div className="row">
            <RoleSwitch
              role={role}
              onChange={(k) => {
                setRole(k)
                setCards([])
              }}
            />
            <button disabled={g.units[role].dead} onClick={() => spend('mp')}>
              回满魔力
            </button>
          </div>
          <h3>选择要弃置的牌，再补满手牌</h3>
          <Cards v={v} ids={g.units[role].hand ?? []} selected={cards} onChange={setCards} />
          <button disabled={g.units[role].dead} onClick={() => spend('redraw')}>
            弃置 {cards.length} 张并补牌
          </button>
          <div className="row">
            <div className="row">
              移动 / 撤退目的地
              {v.keyDests?.length ? (
                <div className="choice-group" role="group" aria-label="移动 / 撤退目的地">
                  {v.keyDests.map((x) => (
                    <button type="button" key={x} className="choice-btn"
                      aria-pressed={to === x} onClick={() => setTo(x)}>
                      {x}
                    </button>
                  ))}
                </div>
              ) : (
                <small>暂无可移动地点</small>
              )}
            </div>
            <button
              disabled={
                !to ||
                !!(b && (b.round <= 2 || b.pending)) ||
                v.phase === 'encounter' ||
                v.decls?.some((d) => d.to === g.id && d.status === 'await')
              }
              onClick={() => spend('move')}
            >
              {b ? '强制撤退' : '整组移动'}
            </button>
          </div>
          <small>每次消耗一枚秘钥。战斗第三轮起可以强制撤退。</small>
        </>
      ) : (
        '当前没有可用秘钥'
      )}
    </Modal>
  )
}
