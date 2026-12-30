import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RoomView } from '../../protocol/types'
import { audioManager } from '../../runtime/AudioManager'
import { zh } from '../common/labels'
import { classIconUrl } from '../common/uiHelpers'

type Relic = NonNullable<NonNullable<RoomView['flow']>['relics']>[number]

/** 信物被抓走的那一刻：这一组看到信物翻开、对方是谁；其他人只看到谁和谁一组。自己会过去，不挡操作 */
export function RelicReveal({ d }: { d: RoomView }) {
  const relics = d.flow?.relics
  // 进房间时已经翻开的不补播；重抓以后重新算
  const seen = useRef<Set<number> | null>(null)
  const [queue, setQueue] = useState<Array<Relic & { key: string }>>([])
  useEffect(() => {
    if (!relics) {
      seen.current = d.flow ? new Set() : null
      setQueue([])
      return
    }
    const opened = relics.flatMap((r, i) => (r.opened ? [i] : []))
    const fresh = seen.current && opened.filter((i) => !seen.current!.has(i))
    seen.current = new Set(opened)
    if (fresh?.length) setQueue((q) => [...q, ...fresh.map((i) => ({ ...relics[i], key: `${d.id}:${i}:${Date.now()}` }))])
  }, [relics, d.id, d.flow])
  const now = queue[0]
  useEffect(() => {
    if (!now) return
    const sounds = now.mine
      ? [setTimeout(() => audioManager.play('diceLock'), 100), setTimeout(() => audioManager.play('trueNameOk'), 1500)]
      : [setTimeout(() => audioManager.play('diceLock'), 100)]
    const end = setTimeout(() => setQueue((q) => q.slice(1)), now.mine ? 4600 : 2400)
    return () => [...sounds, end].forEach(clearTimeout)
  }, [now])
  if (!now) return null
  // 从者看到的是御主，御主看到的是从者；主持人和别的组看到的是两个人
  const toMaster = now.mine && !!d.flow?.me
  // 真名后面括号里的出处写小一点
  const [, name, from] = (now.trueName || zh(now.owner)).match(/^(.+?)(（.+）)?$/) ?? []
  return createPortal(
    <div className="relic-reveal" key={now.key} data-mine={now.mine} role="status">
      {now.mine ? (
        <>
          <p className="relic-item">{now.relic}</p>
          <div className="relic-who">
            {toMaster && now.cls && <img alt="" src={classIconUrl(now.cls)} />}
            <span>{toMaster ? [now.cls, zh(now.owner)].filter(Boolean).join(' · ') : '你的御主'}</span>
            <b>{toMaster ? <>{name}{from && <small>{from}</small>}</> : zh(now.by)}</b>
          </div>
        </>
      ) : (
        <div className="relic-pairing"><span>{now.relic}</span><b>{zh(now.by)}<i>×</i>{zh(now.owner)}</b></div>
      )}
    </div>,
    document.body,
  )
}
