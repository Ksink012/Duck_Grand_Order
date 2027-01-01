import { useRef, useState, type DragEvent } from 'react'
import { Reorder } from 'motion/react'
import type { RoomView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { zh } from '../common/labels'
import { classIconUrl } from '../common/uiHelpers'
import { ClassDetail, PicksPanel, SeatRing, StepHead } from './DraftParts'
import { cn, roomAct, useRemembered, type ClassDef } from './draftTools'

const dragType = 'text/dgo-class'

export function WishesStep({ d, seat, readOnly }: { d: RoomView; seat: number; readOnly?: boolean }) {
  const { E, R } = getEngines()
  const s = d.seats![seat]
  const n: number = E.wishCount()
  const all: ClassDef[] = R.classes
  const sent: string[] = s.build?.wishes ?? []
  const [draft, set] = useRemembered<string[]>(`${d.id}:${seat}:wishes`, sent)
  const list = readOnly ? sent : draft
  const [inspect, setInspect] = useState<string>(list[0] ?? all[0].id)
  const [over, setOver] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const row = useRef<HTMLOListElement>(null)
  const submitted = sent.length === n
  const same = submitted && sent.join() === list.join()

  function choose(id: string) {
    setInspect(id)
    if (readOnly) return
    if (list.includes(id)) set(list.filter((x) => x !== id))
    else if (list.length < n) set([...list, id])
  }
  function move(id: string, to: number) {
    const rest = list.filter((x) => x !== id)
    rest.splice(Math.max(0, Math.min(rest.length, to)), 0, id)
    set(rest)
  }
  // 从下面把职阶拖到某个空位或某个志愿前面
  function drop(e: DragEvent, at: number) {
    const id = e.dataTransfer.getData(dragType)
    setOver(null)
    if (!id || readOnly) return
    e.preventDefault()
    if (!list.includes(id) && list.length >= n) return
    move(id, at)
    setInspect(id)
  }
  const dropProps = (i: number) => ({
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(dragType)) return
      e.preventDefault()
      setOver(i)
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: DragEvent) => drop(e, i),
  })

  return (
    <>
      <StepHead title="职阶志愿" note={submitted ? '已提交' : `选${cn(n)}个`} ring={<SeatRing d={d} seat={seat} />}>
        {!readOnly && (
          <>
            {same && <span className="dr-left">等其他人提交</span>}
            {!!list.length && <button type="button" onClick={() => set([])}>清空</button>}
            <button type="button" className="primary" disabled={busy || same || list.length !== n}
              onClick={async () => {
                setBusy(true)
                await roomAct({ type: 'wishes', wishes: list })
                setBusy(false)
              }}>
              {list.length < n ? `还差 ${n - list.length} 个` : submitted ? '更新志愿' : '提交志愿'}
            </button>
          </>
        )}
      </StepHead>
      <div className="dr-slots" style={{ '--n': n } as React.CSSProperties}>
        <Reorder.Group ref={row} as="ol" axis="x" values={list} onReorder={set} aria-label="职阶志愿，按优先顺序">
          {list.map((id, i) => (
            <Reorder.Item key={id} value={id} drag={readOnly ? false : 'x'} dragElastic={0.05}
              className="dr-slot filled" data-over={over === i} whileDrag={{ scale: 1.04, zIndex: 5 }}
              tabIndex={0} aria-label={`第 ${i + 1} 志愿，${id}`}
              onPointerDown={() => setInspect(id)}
              onFocus={() => setInspect(id)}
              onDragEnd={(_, { point }) => {
                // 拖得太快时中途会漏掉几格，松手时按指针停在哪一格再对一次
                const box = row.current!.getBoundingClientRect()
                move(id, Math.floor(((point.x - box.left) / box.width) * n))
              }}
              onKeyDown={(e) => {
                if (readOnly) return
                const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
                if (step) move(id, i + step)
                else if (e.key === 'Delete' || e.key === 'Backspace') choose(id)
                else return
                e.preventDefault()
              }}
              {...dropProps(i)}>
              <i>{i + 1}</i>
              <img alt="" draggable={false} src={classIconUrl(id)} />
              <b>{id}</b>
              {!readOnly && (
                <button type="button" aria-label={`移除 ${id}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => choose(id)}>×</button>
              )}
            </Reorder.Item>
          ))}
          {Array.from({ length: n - list.length }, (_, k) => list.length + k).map((i) => (
            <li key={'empty' + i} className="dr-slot" data-next={i === list.length} data-over={over === i} {...dropProps(i)}>
              <i>{i + 1}</i>
            </li>
          ))}
        </Reorder.Group>
        {!readOnly && <small>点职阶填入，左右拖动排序。多人抢同一个时掷点决定，没中就顺延到下一个。</small>}
      </div>
      <div className="dr-split">
        <div className="dr-classes">
          {all.map(({ id }) => {
            const rank = list.indexOf(id) + 1
            return (
              <button type="button" key={id} aria-pressed={!!rank} data-full={!rank && list.length >= n}
                data-reading={id === inspect}
                draggable={!readOnly} onDragStart={(e) => e.dataTransfer.setData(dragType, id)}
                onMouseEnter={() => setInspect(id)} onFocus={() => setInspect(id)} onClick={() => choose(id)}>
                <img alt="" draggable={false} src={classIconUrl(id)} />
                <b>{id}</b>
                {!!rank && <i>{rank}</i>}
              </button>
            )
          })}
        </div>
        <aside className="dr-side">
          <ClassDetail id={inspect} badge={list.includes(inspect) ? `第 ${list.indexOf(inspect) + 1} 志愿` : undefined} />
          <PicksPanel d={d} ids={s.picks ?? []} total={d.config?.picks} title={(readOnly ? zh(s.name) + ' ' : '') + (s.gave ? '换来的' : '已抓')} />
        </aside>
      </div>
    </>
  )
}
