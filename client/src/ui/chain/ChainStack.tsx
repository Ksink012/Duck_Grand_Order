import { useShortcut } from '../common/useShortcut'
import { AnimatePresence, motion } from 'motion/react'
import { zh } from '../common/labels'
import type { BattleView, GameView } from '../../protocol/types'
import { colorClass, findMyGroup, kindLabel, mine, unitName } from '../common/uiHelpers'
import { send } from '../common/Controls'
import { usePresentationStore } from '../../stores/presentation'
export function ChainStack({ b, v, blocked }: { b: BattleView; v: GameView; blocked: boolean }) {
  const { activeFrameId: active, phase } = usePresentationStore((s) => s.chainAnimState)
  const frames = b.chain?.frames ?? [],
    w = b.chain?.window
  const priority = !!v.me && w?.priorityGroup === v.me
  const me = findMyGroup(v),
    us = me?.units.u
  const counter =
    me?.counterKey && us && (!us.dead || us.ghostKey) && us.keys
      ? [...frames]
          .reverse()
          .find(
            (f) =>
              f.status === 'pending' &&
              ['attack', 'style'].includes(f.kind) &&
              f.targets.some((t) => mine(v, t)),
          )
      : undefined
  useShortcut((e) => {
    if (!priority || blocked || e.code !== 'Space') return
    e.preventDefault()
    void send({ type: 'chainPass' })
  })
  if (!frames.length) return null
  return (
    <aside className={'chain panel stack ' + (priority ? 'legal' : '')}>
      <b>连锁 · 后进先出</b>
      <div className="frames">
        <AnimatePresence mode="popLayout">
          {frames.map((f, i) => {
            const negated = f.status === 'negated' || (f.id === active && phase === 'negate')
            const resolving = f.status === 'resolving' || (f.id === active && phase === 'resolve')
            const top = i === frames.length - 1
            return (
              <motion.div
                key={f.id}
                layout="position"
                initial={{ x: 44, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: -24, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                className={
                  colorClass(f.color) +
                  (top ? ' chain-top' : '') +
                  (resolving ? ' resolving' : '') +
                  (negated ? ' negated' : '')
                }
              >
                {top && <b className="chain-marker">{resolving ? '结算中' : '栈顶'}</b>}
                <small>
                  第 {i + 1} 链 · {kindLabel(f.kind)} · {unitName(v, f.srcUnit)}
                </small>
                <div>
                  {zh(f.name)} {negated && <b className="negate-seal">无效化</b>}
                </div>
              </motion.div>
            )
          })}
        </AnimatePresence>
      </div>
      {priority && (
        <>
          <button className="primary" disabled={blocked} onClick={() => send({ type: 'chainPass' })}>
            让过优先权（空格）
          </button>
          {counter && (
            <button
              disabled={blocked}
              onClick={() => send({ type: 'useKey', use: 'counter', frameId: counter.id })}
            >
              使用秘钥反制 · {zh(counter.name)}
            </button>
          )}
        </>
      )}
    </aside>
  )
}
