import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { RoomView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { Modal } from '../common/Controls'
import { zh } from '../common/labels'
import { classIconUrl } from '../common/uiHelpers'
import { DraftCard, RuleText } from './DraftCard'
import { classDef, stackRule, type DraftCardData } from './draftTools'

/** 席位环：谁选好了、包往哪边传 */
export function SeatRing({ d, seat, onPick }: { d: RoomView; seat?: number | null; onPick?: (seat: number) => void }) {
  const { E } = getEngines()
  const mode = d.config?.passMode
  const forward = mode === 'alternate' ? (d.pickNo ?? 1) % 2 === 1 : mode !== 'right'
  return (
    <ol className="dr-ring" aria-label="席位">
      {d.seats?.map((s, i) => {
        const ready = s.ready ?? E.seatReady(d, i)
        const text = (
          <>
            <i data-ready={!!ready} aria-label={ready ? '已就绪' : '还在选'} />
            {i + 1}. {zh(s.name)}
            {s.bot && !/^(AI|电脑)/.test(s.name) && <small>电脑</small>}
          </>
        )
        return (
          <li key={i} data-me={i === seat}>
            {onPick ? <button type="button" aria-pressed={i === seat} onClick={() => onPick(i)}>{text}</button> : <span>{text}</span>}
            {d.phase === 'drafting' && i < d.seats!.length - 1 && <em aria-hidden>{forward ? '→' : '←'}</em>}
          </li>
        )
      })}
    </ol>
  )
}

export function StepHead({ title, note, ring, children }: { title: string; note?: ReactNode; ring?: ReactNode; children?: ReactNode }) {
  return (
    <header className="dr-head">
      <h1>{title}{note && <small>{note}</small>}</h1>
      {ring}
      <div className="dr-head-side">{children}</div>
    </header>
  )
}

export function CardModal({ card, rare, close }: { card: DraftCardData; rare?: boolean; close: () => void }) {
  return (
    <Modal title={card.name} close={close}>
      <DraftCard full card={card} rare={rare} />
    </Modal>
  )
}

const recordVia: Record<string, string> = { longArm: '长臂', fxMem: '青梅竹马' }
/** 已抓列表：序号、★、宝具/技能、每个角色几张 */
export function PicksPanel({ d, ids, total, title = '已抓' }: { d: RoomView; ids: string[]; total?: number; title?: string }) {
  const [peek, setPeek] = useState<string | null>(null)
  const cards = ids.map((id) => d.cards?.[id] as DraftCardData | undefined).filter((c) => !!c)
  const people = new Map<string, number>()
  for (const c of cards) people.set(c.character, (people.get(c.character) ?? 0) + 1)
  const nobles = cards.filter((c) => c.type === 'noble').length
  const seat = d.seats?.[d.seat ?? 0]
  const records: { snapshot: { name: string }; via: string; active?: boolean }[] = (seat?.records ?? []).filter(
    (r: { active?: boolean }) => r.active !== false,
  )
  const shown = peek ? (d.cards?.[peek] as DraftCardData) : null
  return (
    <section className="dr-picks">
      <h3>
        {title} <b>{cards.length}</b>
        {total ? <small> / {total}</small> : null}
        {!!cards.length && (
          <span>
            宝具 {nobles} · 技能 {cards.length - nobles} · ★ {cards.filter((c) => c.hr).length}
          </span>
        )}
      </h3>
      {cards.length ? (
        <ol>
          {cards.map((c, i) => (
            <li key={c.id}>
              <button type="button" data-rare={!!c.hr} onClick={() => setPeek(c.id)}>
                <i>{i + 1}</i>
                <b>{c.hr && '★ '}{zh(c.name)}</b>
                <small>{c.type === 'noble' ? '宝具' : '技能'}</small>
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p>还没有</p>
      )}
      {!!people.size && (
        <p className="dr-people">
          {[...people].sort((a, b) => b[1] - a[1]).map(([name, n]) => <span key={name}>{name}{n > 1 && <b>×{n}</b>}</span>)}
        </p>
      )}
      {!!records.length && (
        <>
          <h3>记录 <b>{records.length}</b></h3>
          <p className="dr-people">
            {records.map((r, i) => <span key={i}>{zh(r.snapshot.name)}<b>{recordVia[r.via] ?? '夜天之书'}</b></span>)}
          </p>
        </>
      )}
      {shown && <CardModal card={shown} close={() => setPeek(null)} />}
    </section>
  )
}

/** 点开一个层数效果：先看规则，再看自己抓了哪些、这一包里还有哪些 */
export function StackModal({ d, name, owned, here, close }: { d: RoomView; name: string; owned: string[]; here: string[]; close: () => void }) {
  const rule = stackRule(d, name, [...owned, ...here])
  const grid = (ids: string[]) => (
    <div className="dr-cards">{ids.map((id) => <DraftCard key={id} card={d.cards![id]} />)}</div>
  )
  return (
    <Modal title={'层数 · ' + name} close={close}>
      {rule && <p className="dr-rule"><RuleText text={rule} /></p>}
      <h3>已抓 {owned.length}</h3>
      {grid(owned)}
      {!!here.length && <><h3>这一包里还有 {here.length}</h3>{grid(here)}</>}
    </Modal>
  )
}

export function PoolModal({ d, title, ids, close }: { d: RoomView; title: string; ids: string[]; close: () => void }) {
  const [query, setQuery] = useState('')
  const cards = ids.map((id) => d.cards?.[id] as DraftCardData).filter(Boolean)
  const key = query.trim().toLowerCase()
  const groups = new Map<string, DraftCardData[]>()
  for (const c of cards) {
    if (key && ![c.name, c.character, c.body].some((x) => x?.toLowerCase().includes(key))) continue
    const who = c.character || '未标注角色'
    groups.set(who, [...(groups.get(who) ?? []), c])
  }
  return (
    <Modal title={`${title} · ${cards.length} 张`} close={close}>
      <input aria-label="搜索" placeholder="搜牌名、角色或效果" value={query} onChange={(e) => setQuery(e.target.value)} />
      {[...groups].sort((a, b) => b[1].length - a[1].length).map(([who, list]) => (
        <section key={who} className="stack">
          <h3>{who} · {list.length}</h3>
          <div className="dr-cards">{list.map((c) => <DraftCard key={c.id} card={c} />)}</div>
        </section>
      ))}
      {!groups.size && <p>没有找到</p>}
    </Modal>
  )
}

/** 职阶技能。固定高度，字多就在框里滚动，不会推动下面的内容 */
export function ClassDetail({ id, badge, children }: { id?: string; badge?: ReactNode; children?: ReactNode }) {
  const def = classDef(id)
  return (
    <section className="dr-class" aria-live="polite">
      <header>
        <img alt="" src={classIconUrl(id)} />
        <h2>{id}</h2>
        {badge && <span className="badge">{badge}</span>}
      </header>
      <div>
        {(def?.abilities ?? []).map((ab) => (
          <article key={ab.name}>
            <b>【{zh(ab.name)}】</b>
            <p><RuleText text={ab.text} /></p>
          </article>
        ))}
        {children}
      </div>
    </section>
  )
}

type Rating = { seat: number; tier: string; by?: string; at: number }
/** 观战评价的大字，只给正在轮抓的本人看 */
export function RateBurst({ d, seat }: { d: RoomView; seat: number }) {
  const last: Rating | undefined = (d.ratings ?? []).filter((r: Rating) => r.seat === seat).at(-1)
  const seen = useRef<number | null>(null)
  const [shown, show] = useState<Rating | null>(null)
  useEffect(() => {
    // 刚打开页面时，几秒前的旧评价不再弹
    seen.current ??= (d.serverNow ?? Date.now()) - 6000
    if (!last || last.at <= seen.current) return
    seen.current = last.at
    show(last)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last?.at])
  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => show(null), shown.tier === '区' ? 3900 : 2700)
    return () => clearTimeout(timer)
  }, [shown])
  return shown && (
    <div key={shown.at} className={'rateburst' + (shown.tier === '区' ? ' qu' : '')} role="status">
      <b>{shown.tier}</b>
      <span>{shown.by || '观战'} 评价</span>
    </div>
  )
}
