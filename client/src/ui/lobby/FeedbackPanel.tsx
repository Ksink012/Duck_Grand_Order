import '../../styles/feedback.css'
import { useEffect, useState } from 'react'
import { deleteFeedback, listFeedback, markFeedback, openFeedback, type FeedbackItem } from '../../runtime/feedback'
import { run } from '../common/Controls'
import { phaseLabel } from '../common/uiHelpers'

/** GM 才有：还没处理的反馈条数 */
export function useOpenFeedback(key: string) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    setCount(0)
    if (!key) return
    let active = true
    listFeedback(key).then((items) => { if (active) setCount(items.filter((x) => !x.done).length) }).catch(() => {})
    return () => { active = false }
  }, [key])
  return [count, setCount] as const
}

function place({ where: w }: FeedbackItem) {
  return [w.page, w.mode, w.map, w.round && (w.page === '轮抓' ? `第 ${w.round} 抓` : `第 ${w.round} 回合`), w.phase && phaseLabel(w.phase)]
    .filter(Boolean).join(' · ')
}

function Entry({ item, gmKey, reload }: { item: FeedbackItem; gmKey: string; reload: () => Promise<void> }) {
  const [image, setImage] = useState('')
  const w = item.where
  async function download() {
    const { save } = await openFeedback(gmKey, item.id)
    if (!save) throw new Error('这条反馈没有存档')
    const link = document.createElement('a')
    link.href = 'data:application/gzip;base64,' + save
    link.download = `反馈-${item.id}.json.gz`
    link.click()
  }
  return (
    <article className="desk-section stack fb-entry" data-done={item.done || undefined}>
      <header className="row">
        <h3>{item.name || '没留名字'}</h3>
        <small>{!item.account && item.name ? '未登录 · ' : ''}{new Date(item.at).toLocaleString('zh-CN')}</small>
      </header>
      <p>{item.text}</p>
      <small>{place(item)}</small>
      {image && <a href={image} target="_blank" rel="noreferrer"><img src={image} alt="反馈附的截图" /></a>}
      <details>
        <summary>当时的情况</summary>
        <dl>
          {w.game && <><dt>对局</dt><dd>{w.game}</dd></>}
          {w.room && <><dt>房间</dt><dd>{w.room}</dd></>}
          {w.screen && <><dt>窗口</dt><dd>{w.screen}</dd></>}
          {w.version && <><dt>版本</dt><dd>{w.version}</dd></>}
          {w.browser && <><dt>浏览器</dt><dd>{w.browser}</dd></>}
          <dt>报错</dt><dd>{item.errors.length ? item.errors.map((e, i) => <div key={i}>{e}</div>) : '没有'}</dd>
        </dl>
      </details>
      <div className="row">
        {item.hasImage && !image && <button onClick={() => run(async () => setImage((await openFeedback(gmKey, item.id)).image))}>看截图</button>}
        {item.hasSave && <button onClick={() => run(download)}>下载存档</button>}
        <button onClick={() => run(async () => { await markFeedback(gmKey, item.id, !item.done); await reload() })}>
          {item.done ? '重新打开' : '标为已处理'}
        </button>
        <button onClick={() => {
          if (window.confirm('删除这条反馈？删了就找不回来了。')) void run(async () => { await deleteFeedback(gmKey, item.id); await reload() })
        }}>删除</button>
      </div>
    </article>
  )
}

export function FeedbackPanel({ gmKey, onCount }: { gmKey: string; onCount: (open: number) => void }) {
  const [items, setItems] = useState<FeedbackItem[]>()
  const [all, setAll] = useState(false)
  async function reload() {
    const next = await listFeedback(gmKey)
    setItems(next)
    onCount(next.filter((x) => !x.done).length)
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void run(reload) }, [gmKey])
  const open = items?.filter((x) => !x.done) ?? []
  const shown = all ? items ?? [] : open
  return (
    <>
      <div className="row">
        <h2>玩家反馈</h2>
        <span className="spacer" />
        <div className="segments" role="group" aria-label="筛选">
          <button aria-pressed={!all} onClick={() => setAll(false)}>未处理 {open.length}</button>
          <button aria-pressed={all} onClick={() => setAll(true)}>全部 {items?.length ?? 0}</button>
        </div>
        <button onClick={() => run(reload)}>刷新</button>
      </div>
      {items && !shown.length && <p>{all ? '还没有人发过反馈。' : '没有要处理的反馈。'}</p>}
      <div className="fb-list">{shown.map((x) => <Entry key={x.id} item={x} gmKey={gmKey} reload={reload} />)}</div>
    </>
  )
}
