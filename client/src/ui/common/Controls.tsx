import '../../styles/cards-drawer.css'
import { motion, useReducedMotion } from 'motion/react'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { CardFace } from '../battle/CardFace'
import { zh } from '../common/labels'
import type { CardView, GameView, UnitRole } from '../../protocol/types'
import { act } from '../../runtime/sessionController'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { useInteractionStore } from '../../stores/interaction'
import { claimLabel, colorClass, colorLabel, readableError, roleName, roles, toggle } from './uiHelpers'

export async function run(task: () => unknown) {
  const store = useAuthoritativeStore.getState()
  store.setError(null)
  try {
    await task()
    return !useAuthoritativeStore.getState().error
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') return false
    store.setError(readableError(e))
    return false
  }
}
export const send = (action: Record<string, unknown>) => run(() => act(action))
// A native modal makes the rest of the page inert. Keep the single global alert reachable.
export const ToastHost = createContext<(el: HTMLDialogElement | null) => void>(() => {})
export function Modal({
  title,
  children,
  close,
  side = false,
  blocking = !side,
  peek = false,
  notice,
}: {
  title: string
  children: ReactNode
  close?: () => void
  side?: boolean
  blocking?: boolean
  peek?: boolean
  /** 标题下面的一行提示。不传时，如果有奖励在等这一步处理完，会自动写上 */
  notice?: string
}) {
  // 收起状态放在 store 里，点被挡住的「领取奖励」也能把窗口叫回来
  const hidden = useInteractionStore((s) => peek && s.peekBoard)
  const claim = useInteractionStore((s) => s.claim)
  const hide = useInteractionStore.getState().setPeekBoard
  const hint = notice ?? (peek && claim && '先处理完这一步，再' + claimLabel[claim])
  const dialog = useRef<HTMLDialogElement>(null)
  const setHost = useContext(ToastHost)
  useEffect(() => {
    const el = dialog.current
    if (!el || hidden) return
    if (blocking) {
      el.showModal()
      setHost(el)
    } else el.show()
    return () => {
      el.close()
      if (blocking) setHost(document.querySelector('dialog:modal'))
    }
  }, [hidden, blocking, setHost])
  useEffect(() => () => { if (peek) hide(false) }, [peek, hide])
  if (hidden)
    return (
      <button className="resume primary" onClick={() => hide(false)}>
        继续处理 · {title}
      </button>
    )
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      className={side ? 'drawer' : ''}
      onClick={(e) => {
        if (close && e.target === dialog.current) close()
      }}
      onCancel={(e) => {
        e.preventDefault()
        if (close) close()
        else if (peek) hide(true)
      }}
    >
      <header className="row">
        <h2>{zh(title)}</h2>
        <span className="spacer" />
        {peek && <button onClick={() => hide(true)}>先看看局面</button>}
        {close && <button onClick={close}>关闭</button>}
      </header>
      {hint && <p className="modal-notice" role="status">{hint}</p>}
      <div className="dialog-body stack">{children}</div>
    </dialog>
  )
}
export function RoleSwitch({ role, onChange }: { role: UnitRole; onChange: (r: UnitRole) => void }) {
  return (
    <div className="segments">
      {roles.map((k) => (
        <button key={k} aria-pressed={role === k} onClick={() => onChange(k)}>
          {roleName(k)}
        </button>
      ))}
    </div>
  )
}
function cardRules(c: CardView) {
  return zh(
    c.text ||
      c.body ||
      c.desc ||
      (c.kind === 'loc'
        ? '战斗中可以当' + colorLabel(c.color) + '攻击打出（1 魔力、1 动作）。行动阶段打出，可以直接移动到这里。'
        : c.kind === 'base'
          ? '用于攻击或响应。'
          : ''),
  )
}

export function InspectCard({
  card, index = 0, selected = false, onClick, children, className = '',
}: {
  card: CardView
  index?: number
  selected?: boolean
  onClick?: () => void
  children?: ReactNode
  className?: string
}) {
  const reduce = useReducedMotion()
  const content = <CardText card={card} />
  const face = 'inspect-face paper engraved readable-card ' + colorClass(card.color)
  return (
    <motion.article
      className={'inspect-card ' + className}
      data-selected={selected}
      initial={reduce ? false : { opacity: 0, y: 14, scale: 0.96 }}
      animate={{
        opacity: 1, y: 0, scale: 1,
        transition: { duration: reduce ? 0 : 0.22, delay: reduce ? 0 : Math.min(index, 8) * 0.03 },
      }}
      exit={reduce ? undefined : { opacity: 0, scale: 0.96, transition: { duration: 0.12 } }}
      whileHover={reduce ? undefined : { y: -5, scale: 1.015 }}
      whileTap={reduce ? undefined : { scale: 0.985 }}
      transition={{ type: 'spring', stiffness: 420, damping: 28 }}
    >
      {onClick ? (
        <button type="button" className={face} aria-pressed={selected} onClick={onClick}>{content}</button>
      ) : <div className={face}>{content}</div>}
      {children}
    </motion.article>
  )
}

export function CardText({ card: c }: { card: CardView }) {
  return <CardFace {...c} body={cardRules(c)} showBody isResponse={c.isResponse ?? c.kind === 'response'} />
}
export function Cards({
  v,
  ids,
  selected,
  onChange,
  max = Infinity,
  legal = () => true,
}: {
  v: GameView
  ids: string[]
  selected: string[]
  onChange: (s: string[]) => void
  max?: number
  legal?: (c: CardView) => boolean
}) {
  const reduce = useReducedMotion()
  return (
    <div className="cards">
      {ids.map((id) => {
        const c = v.cards[id],
          on = selected.includes(id)
        if (!c) return null
        const disabled = !legal(c) || (!on && selected.length >= max && max !== 1)
        return (
          <motion.button
            whileHover={reduce || disabled ? undefined : { y: -5, scale: 1.015 }}
            transition={{ type: 'spring', stiffness: 420, damping: 28 }}
            className={'paper engraved readable-card ' + colorClass(c.color)}
            key={id}
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(max === 1 && !on ? [id] : toggle(selected, id))}
          >
            <CardText card={c} />
          </motion.button>
        )
      })}
    </div>
  )
}
