import { useRef, useState, type FormEvent } from 'react'
import { remoteSession as remote } from '../../runtime/RemoteSession'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { Modal, run } from '../common/Controls'
import { readableError } from '../common/uiHelpers'

export function AuthModal({ close }: { close: () => void }) {
  const [register, setRegister] = useState(false)
  const [gm, setGm] = useState(false)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [key, setKey] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  // 刚注册好的账号名：切回登录页时提示成功，并预填好账号
  const [created, setCreated] = useState('')
  const passwordInput = useRef<HTMLInputElement>(null)
  const current = auth(s => s.account)

  function show(next: boolean) {
    setRegister(next)
    setError('')
    setCreated('')
    setPassword('')
    setAgain('')
    setKey('')
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (pending) return
    const account = name.trim()
    const asGm = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'gm'
    if (register) {
      if (account.length < 2 || account.length > 16) return setError('账号名要 2～16 个字')
      if (password.length < 6) return setError('密码至少 6 位')
      if (password !== again) return setError('两次输入的密码不一样')
    }
    setPending(true)
    setError('')
    try {
      if (register) await remote.register(account, password, gm ? key.trim() : undefined)
      else await remote.login(account, password, asGm)
    } catch (err) {
      auth.getState().setError(null)
      setError(readableError(err))
      setPending(false)
      return
    }
    if (register) {
      show(false)
      setCreated(account)
      setPending(false)
      requestAnimationFrame(() => passwordInput.current?.focus())
      return
    }
    close()
    void run(() => Promise.all([remote.fetchMe(), remote.refreshLists()]))
  }

  return (
    <Modal title={register ? '注册账号' : current ? '切换账号' : '登录'} close={close}>
      <fieldset className="auth-modal stack" disabled={pending} aria-busy={pending}>
        <div className="segments" role="group" aria-label="账号操作">
          {['登录', '注册'].map((label, i) => (
            <button type="button" key={label} aria-pressed={register === !!i} onClick={() => show(!!i)}>{label}</button>
          ))}
        </div>
        {created && (
          <div className="auth-success" role="status">
            <b>注册成功</b>
            <span>账号「{created}」已建好，输入密码登录</span>
          </div>
        )}
        <form className="stack" onSubmit={submit} aria-describedby={error ? 'auth-error' : undefined}>
          {register && (
            <div className="auth-kind" role="group" aria-label="账号类型">
              {[['普通账号', '入座参战、观战'], ['GM 账号', '开房主持，不入座']].map(([label, use], i) => (
                <button type="button" key={label} aria-pressed={gm === !!i} onClick={() => { setGm(!!i); setError('') }}>
                  <b>{label}</b><span>{use}</span>
                </button>
              ))}
            </div>
          )}
          <label>账号
            <input required autoComplete="username" maxLength={register ? 16 : undefined} value={name}
              placeholder={register ? '2～16 个字，不能有空格和符号' : undefined} onChange={e => setName(e.target.value)} />
          </label>
          <label>密码
            <input ref={passwordInput} required type="password" autoComplete={register ? 'new-password' : 'current-password'}
              maxLength={72} placeholder={register ? '至少 6 位' : undefined}
              value={password} onChange={e => setPassword(e.target.value)} />
          </label>
          {register && (
            <label>再输一次密码
              <input required type="password" autoComplete="new-password" maxLength={72}
                value={again} onChange={e => setAgain(e.target.value)} />
            </label>
          )}
          {register && gm && (
            <label>主持人密钥
              <input required type="password" autoComplete="off" value={key} placeholder="架服务器的人设的那一串"
                onChange={e => setKey(e.target.value)} />
            </label>
          )}
          {error && <p id="auth-error" role="alert">{error}</p>}
          <button className="primary">{pending ? '处理中…' : register ? (gm ? '注册 GM 账号' : '注册') : '登录'}</button>
          {!register && <button value="gm">GM 登录</button>}
        </form>
      </fieldset>
    </Modal>
  )
}
