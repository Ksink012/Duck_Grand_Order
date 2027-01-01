import { useState } from 'react'
import type { RoomView } from '../../protocol/types'
import { zh } from '../common/labels'
import { DraftCard } from './DraftCard'
import { ClassDetail, SeatRing, StepHead } from './DraftParts'
import { cn, roomAct, useRemembered, type DraftCardData } from './draftTools'

export function KeepStep({ d, seat, readOnly }: { d: RoomView; seat: number; readOnly?: boolean }) {
  const s = d.seats![seat]
  const picks: string[] = s.picks ?? []
  const kept: string[] | null = s.kept ?? d.kept ?? null
  const need = Math.min(d.config?.keep ?? 7, picks.length)
  const [stored, setKeep] = useRemembered<string[]>(`${d.id}:${seat}:keep`, [])
  const [read, setRead] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const keep = stored.filter((id) => picks.includes(id))
  const focus = read ? (d.cards?.[read] as DraftCardData) : null
  const wish = s.build?.clsWish
  const cls = (
    <ClassDetail id={s.build?.cls} badge={wish ? `第 ${wish} 志愿` : '随机分配'} />
  )
  const over = d.phase === 'done' && d.config?.draftOnly
  if (kept || readOnly)
    return (
      <>
        <StepHead title={kept ? `已保留${cn(kept.length)}张` : '选择保留'} note={readOnly ? zh(s.name) : over ? '轮抓结束' : '等其他人'} ring={<SeatRing d={d} seat={seat} />} />
        <div className="dr-split dr-keep">
          <div className="dr-pack">{(kept ?? picks).map((id) => d.cards?.[id] && <DraftCard key={id} card={d.cards[id]} />)}</div>
          <aside className="dr-side">{cls}</aside>
        </div>
      </>
    )
  const left = need - keep.length
  return (
    <>
      <StepHead title={`留${cn(need)}张`} note={`从${s.gave ? '换来' : '抓到'}的 ${picks.length} 张里选，其余丢入场内`} ring={<SeatRing d={d} seat={seat} />}>
        <span className="dr-left"><b>{keep.length}</b> / {need}</span>
      </StepHead>
      <div className="dr-split dr-keep">
        <div className="dr-pack" role="group" aria-label={s.gave ? '换来的牌' : '抓到的牌'}>
          {picks.map((id) => {
            const on = keep.includes(id)
            return d.cards?.[id] && (
              <DraftCard key={id} card={d.cards[id]} checked={on} selected={on} reading={!on && id === read}
                dim={!on && !left}
                onClick={() => {
                  setRead(id)
                  if (on) setKeep(keep.filter((x) => x !== id))
                  else if (left) setKeep([...keep, id])
                }} />
            )
          })}
        </div>
        <aside className="dr-side">
          <div className="dr-reader" data-open={!!read}>
            {focus ? <DraftCard full card={focus} /> : <p className="dr-empty">点卡选中，这里显示全文</p>}
            <button type="button" className="dr-reader-close" onClick={() => setRead(null)}>收起</button>
          </div>
          <button type="button" className="primary dr-action" disabled={busy || left !== 0}
            onClick={async () => {
              setBusy(true)
              await roomAct({ type: 'keep', cards: keep })
              setBusy(false)
            }}>
            {left ? `还要选 ${left} 张` : `保留这${cn(need)}张`}
          </button>
          {cls}
        </aside>
      </div>
    </>
  )
}
