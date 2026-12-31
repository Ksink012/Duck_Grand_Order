import { useEffect, useRef, useState } from 'react'
import type { AccountView } from '../../protocol/types'
import { remoteSession as remote } from '../../runtime/RemoteSession'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { run } from '../common/Controls'
import { MyStyleModal } from '../common/StyleCharts'

/** 右上角的账号：点名字展开，里面看自己的风格、切换账号或登出 */
export function AccountMenu({ account, onSwitch }: { account: AccountView; onSwitch: () => void }) {
  const [open, setOpen] = useState(false)
  const [style, setStyle] = useState(false)
  const busy = auth((s) => s.busy)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      root.current?.querySelector('button')?.focus()
    }
    addEventListener('pointerdown', away)
    addEventListener('keydown', key)
    return () => {
      removeEventListener('pointerdown', away)
      removeEventListener('keydown', key)
    }
  }, [open])
  const pick = (act: () => unknown) => () => {
    setOpen(false)
    act()
  }
  return (
    <div className="account-menu" ref={root}>
      <button type="button" className="identity" aria-expanded={open} aria-label={`账号 ${account.name}`} onClick={() => setOpen(!open)}>
        <b aria-hidden="true">{Array.from(account.name)[0]}</b>
        <span title={account.name}>{account.name}</span>
        {account.gm && <em>GM</em>}
        <svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" /></svg>
      </button>
      {open && (
        <div className="account-pop" role="group" aria-label="账号操作">
          <button type="button" onClick={pick(() => setStyle(true))}>我的风格</button>
          <button type="button" onClick={pick(onSwitch)}>切换账号</button>
          <button type="button" disabled={busy} onClick={pick(() => run(() => remote.logout()))}>登出</button>
        </div>
      )}
      {style && <MyStyleModal close={() => setStyle(false)} />}
    </div>
  )
}
