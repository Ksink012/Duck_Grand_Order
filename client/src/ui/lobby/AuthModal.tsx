import { useState, type FormEvent } from 'react'
import { remoteSession as remote } from '../../runtime/RemoteSession'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { Modal, run } from '../common/Controls'
import { readableError } from '../common/uiHelpers'

export function AuthModal({ close, host = false }: { close: () => void; host?: boolean }) {
  const [register, setRegister] = useState(false)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [key, setKey] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const gmKey = auth(s => s.gmKey)

  async function submit(e: FormEvent, gm = false) {
    e.preventDefault()
    if (pending) return
    setPending(true)
    setError('')
    try {
      if (gm) await remote.gmLogin(key.trim())
      else if (register) await remote.register(name.trim(), password)
      else await remote.login(name.trim(), password)
    } catch (err) {
      auth.getState().setError(null)
      setError(readableError(err))
      setPending(false)
      return
    }
    close()
    void run(() => Promise.all([remote.fetchMe(), remote.refreshLists()]))
  }

  return (
    <Modal title="登录 / 注册" close={close}>
      <fieldset className="auth-modal stack" disabled={pending} aria-busy={pending}>
        <div className="segments" role="group" aria-label="账号操作">
          {['登录', '注册'].map((label, i) => (
            <button key={label} aria-pressed={register === !!i} onClick={() => {
              setRegister(!!i)
              setError('')
            }}>{label}</button>
          ))}
        </div>
        <form className="stack" onSubmit={submit} aria-describedby={error ? 'auth-error' : undefined}>
          <label>账号<input required autoComplete="username" value={name} onChange={e => setName(e.target.value)} /></label>
          <label>密码<input required type="password" autoComplete={register ? 'new-password' : 'current-password'}
            value={password} onChange={e => setPassword(e.target.value)} /></label>
          <button className="primary">{pending ? '处理中…' : register ? '注册' : '登录'}</button>
        </form>
        <details open={host}>
          <summary>主持人登录</summary>
          {gmKey ? <button onClick={() => remote.clearGm()}>退出主持</button> : (
            <form className="stack" onSubmit={e => submit(e, true)}>
              <label>主持人密钥<input type="password" required autoComplete="off" value={key}
                onChange={e => setKey(e.target.value)} /></label>
              <button>验证密钥</button>
            </form>
          )}
        </details>
        {error && <p id="auth-error" role="alert">{error}</p>}
      </fieldset>
    </Modal>
  )
}
