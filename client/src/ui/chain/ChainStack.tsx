import { useState } from 'react'
import { useShortcut } from '../common/useShortcut'
import { ruleOf } from '../common/abilityBook'
import { RuleText } from '../common/RuleText'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { zh } from '../common/labels'
import type { BattleView, GameView } from '../../protocol/types'
import { colorClass, findMyGroup, groupName, kindLabel, mine, unitName } from '../common/uiHelpers'
import { send } from '../common/Controls'
import { usePresentationStore } from '../../stores/presentation'
export function ChainStack({ b, v, blocked }: { b: BattleView; v: GameView; blocked: boolean }) {
  const { activeFrameId: active, phase } = usePresentationStore((s) => s.chainAnimState)
  const frames = b.chain?.frames ?? [],
    w = b.chain?.window
  const priority = !!v.me && w?.priorityGroup === v.me
  const reduced = useReducedMotion()
  const me = findMyGroup(v),
    us = me?.units.u
  // 点连锁里的能力名看效果
  const [reading, read] = useState<string>()
  const rule = ruleOf(v, frames.find((f) => f.id === reading)?.name)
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
    if (!priority || blocked || e.code !== 'Space' || document.activeElement?.closest('button')) return
    e.preventDefault()
    void send({ type: 'chainPass' })
  })
  if (!frames.length) return null
  return (
    <>
    {rule && (
      <aside className="ability-tip chain-rule panel stack" aria-label={zh(rule.name)}>
        <strong>{zh(rule.name)}</strong>
        <p className="rule-text"><RuleText text={rule.body} /></p>
        <button type="button" onClick={() => read(undefined)}>关闭</button>
      </aside>
    )}
    <aside className="chain panel stack" aria-label="连锁" data-priority={priority}>
      <header>
        <b>连锁</b>
        <small>后进先出</small>
      </header>
      <ol className="frames" aria-label="连锁顺序">
        <AnimatePresence initial={false}>
          {frames.map((f, i) => {
            const negated = f.status === 'negated' || (f.id === active && phase === 'negate')
            const resolving = f.status === 'resolving' || (f.id === active && phase === 'resolve')
            const top = i === frames.length - 1
            return (
              <motion.li
                key={f.id}
                initial={reduced ? false : { x: 12, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                exit={reduced ? undefined : { x: -10, opacity: 0 }}
                transition={{ duration: reduced ? 0 : 0.16, ease: 'easeOut' }}
                className={
                  colorClass(f.color) +
                  (top ? ' chain-top' : '') +
                  (resolving ? ' resolving' : '') +
                  (negated ? ' negated' : '')
                }
              >
                <div className="link-heading">
                  <b className="link-number">#{f.seq ?? i + 1}</b>
                  <small>{kindLabel(f.kind)}</small>
                  {(top || resolving) && <b className="chain-marker">{resolving ? '结算中' : '栈顶'}</b>}
                </div>
                <strong>
                  {ruleOf(v, f.name) ? (
                    <button type="button" className="rule-link" aria-expanded={reading === f.id}
                      onClick={() => read(reading === f.id ? undefined : f.id)}>
                      {zh(f.name)}
                    </button>
                  ) : zh(f.name)}
                </strong>
                {negated && <b className="negate-seal">无效化</b>}
                <div className="link-flow">
                  {unitName(v, f.srcUnit)}
                  {!!f.targets.length && <> <b>→</b> {f.targets.map((t) => unitName(v, t)).join('、')}</>}
                </div>
              </motion.li>
            )
          })}
        </AnimatePresence>
      </ol>
      {w && (
        <footer>
          <b role="status" key={w.priorityGroup}>
            {priority ? (blocked ? '请先完成选择' : '轮到你响应') : '等待' + groupName(v, w.priorityGroup) + '响应'}
          </b>
          {priority && (
            <button className="primary" disabled={blocked} onClick={() => send({ type: 'chainPass' })}>
              让过优先权<kbd>空格</kbd>
            </button>
          )}
          {priority && counter && (
            <button
              disabled={blocked}
              onClick={() => send({ type: 'useKey', use: 'counter', frameId: counter.id })}
            >
              使用秘钥反制 · {zh(counter.name)}
            </button>
          )}
        </footer>
      )}
    </aside>
    </>
  )
}
