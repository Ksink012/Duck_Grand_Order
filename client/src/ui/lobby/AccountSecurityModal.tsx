import { useState, type FormEvent } from 'react'
import { changePassword } from '../../runtime/accountApi'
import { Modal } from '../common/Controls'
import { readableError } from '../common/uiHelpers'

type Props = { open: boolean; onClose: () => void }

export function AccountSecurityModal({ open, onClose }: Props) {
  return open ? <PasswordForm onClose={onClose} /> : null
}

function PasswordForm({ onClose }: Pick<Props, 'onClose'>) {
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const password = String(data.get('password'))
    if (password.length < 6 || password.length > 72) return setError('新密码须为 6～72 位')
    if (password !== data.get('confirm')) return setError('两次输入的新密码不一致')
    setBusy(true)
    setError('')
    try {
      await changePassword(String(data.get('old')), password)
      setDone(true)
    } catch (e) {
      setError(readableError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="修改密码" close={busy ? undefined : onClose}>
      {done ? (
        <div className="row" role="status">
          <h3>密码已修改，其他设备已下线</h3>
          <button className="primary" onClick={onClose}>完成</button>
        </div>
      ) : (
        <form onSubmit={submit} style={{ width: 'min(100%, 390px)', margin: '0 auto', fontFamily: 'var(--display)' }}>
          <fieldset disabled={busy} className="stack">
            <label>原密码
              <input name="old" type="password" required autoComplete="current-password" style={{ width: '100%' }} />
            </label>
            <label>新密码（6～72 位）
              <input name="password" type="password" required minLength={6} maxLength={72}
                autoComplete="new-password" style={{ width: '100%' }} />
            </label>
            <label>确认新密码
              <input name="confirm" type="password" required maxLength={72}
                autoComplete="new-password" style={{ width: '100%' }} />
            </label>
            {error && <p role="alert" style={{ color: 'var(--gold)' }}>{error}</p>}
            <small>修改后，其他设备需要重新登录。</small>
            <button type="submit" className="primary">{busy ? '正在修改…' : '确认修改'}</button>
          </fieldset>
        </form>
      )}
    </Modal>
  )
}
