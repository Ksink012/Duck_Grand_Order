import '../../styles/feedback.css'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { sendFeedback, shrinkImage } from '../../runtime/feedback'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { Modal } from './Controls'

// 没发出去的内容留着：关掉窗口去看一眼局面，回来接着写
const draft = { text: '', name: '', image: '' }

function FeedbackModal({ close }: { close: () => void }) {
  const account = useAuthoritativeStore((s) => s.account)
  const playing = useAuthoritativeStore((s) => !!(s.gameView || s.roomView))
  const [, redraw] = useState(0)
  const [state, setState] = useState<'write' | 'busy' | 'sent'>('write')
  const [failed, setFailed] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const set = (next: Partial<typeof draft>) => {
    Object.assign(draft, next)
    redraw((n) => n + 1)
  }
  async function attach(file?: Blob | null) {
    if (!file) return
    setFailed('')
    try { set({ image: await shrinkImage(file) }) }
    catch (e) { setFailed(e instanceof Error ? e.message : '这张图读不了') }
  }
  async function submit() {
    if (state !== 'write' || !draft.text.trim()) return
    setState('busy')
    setFailed('')
    try {
      await sendFeedback(draft)
      set({ text: '', image: '' })
      setState('sent')
    } catch (e) {
      setFailed(e instanceof Error && !(e instanceof TypeError) ? e.message : '没发出去，检查一下网络再试')
      setState('write')
    }
  }
  if (state === 'sent') return (
    <Modal title="收到了，谢谢" close={close}>
      <p>已经送到主持人那里了。</p>
      <footer className="fb-foot"><button className="primary" onClick={close}>好</button></footer>
    </Modal>
  )
  return (
    <Modal title="反馈问题" close={state === 'busy' ? undefined : close}>
      <form className="fb-form" onSubmit={(e) => { e.preventDefault(); void submit() }}
        onPaste={(e) => {
          const image = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'))
          if (!image) return
          e.preventDefault()
          void attach(image)
        }}>
        <label>
          遇到了什么问题
          <textarea autoFocus rows={5} maxLength={2000} value={draft.text} placeholder="当时在做什么，结果怎么样，本来应该怎么样"
            onChange={(e) => set({ text: e.target.value })} />
        </label>
        {!account && (
          <label>
            怎么称呼你（选填）
            <input maxLength={20} value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          </label>
        )}
        <div className="fb-image">
          <input ref={picker} type="file" accept="image/*" hidden onChange={(e) => {
            void attach(e.target.files?.[0])
            e.target.value = ''
          }} />
          {draft.image && <img src={draft.image} alt="要发送的截图" />}
          <button type="button" onClick={() => picker.current?.click()}>{draft.image ? '换一张' : '添加截图'}</button>
          {draft.image ? <button type="button" onClick={() => set({ image: '' })}>去掉截图</button>
            : <small>也可以截图后在这里粘贴</small>}
        </div>
        <small>会一起发送{playing ? '这一局的存档、' : ''}所在页面、浏览器版本和最近的报错{account ? '，以及你的账号名' : ''}。</small>
        {failed && <p className="fb-failed" role="alert">{failed}</p>}
        <footer className="fb-foot">
          <button className="primary" disabled={state === 'busy' || !draft.text.trim()}>{state === 'busy' ? '正在发送…' : '发送'}</button>
        </footer>
      </form>
    </Modal>
  )
}

/** 各个页面右上角的反馈入口 */
export function FeedbackButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="fb-open" aria-haspopup="dialog" onClick={() => setOpen(true)}>反馈</button>
      {open && createPortal(<FeedbackModal close={() => setOpen(false)} />, document.body)}
    </>
  )
}
