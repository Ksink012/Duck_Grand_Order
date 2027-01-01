import '../../styles/scramble.css'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RoomView } from '../../protocol/types'
import { audioManager } from '../../runtime/AudioManager'
import { burnCards, paintPaper, spread, type BurnStage, type PaperCard } from '../../stage/effects/burnCards'
import { Modal } from '../common/Controls'
import { zh } from '../common/labels'
import { DraftCard } from './DraftCard'
import { SeatRing, StepHead } from './DraftParts'
import type { DraftCardData } from './draftTools'

export const meowName = '喵式轮抽法'

/** 规则弹窗：轮抓开始前自动弹一次，之后从顶栏再看 */
export function MeowRules({ close }: { close: () => void }) {
  return (
    <Modal title={meowName} close={close}>
      <p className="meow-lead">这一场多两条规则，其他和平常一样。</p>
      <ol className="meow-rules">
        <li>
          <b>★ 高稀有只能跳过一次</b>
          <p>包里有你能拿的 ★，却拿了别的，就算跳过。整场只有一次机会，用掉以后再遇到就必须拿。</p>
          <small>上一抓刚拿过 ★、这一抓本来就不能拿，不算跳过。</small>
        </li>
        <li>
          <b>抓完以后，整组换人</b>
          <p>主持人点「开始扰动」，每个人抓到的一整组会随机换给另一个人。你一定拿不回自己抓的那组。</p>
          <small>换到的是谁抓的，只有主持人知道。</small>
        </li>
      </ol>
      <p>换完就用新的这一组填职阶志愿、选保留、建卡。</p>
      <button type="button" className="primary dr-action" autoFocus onClick={close}>知道了</button>
    </Modal>
  )
}

/** 抓完了，等主持人点「开始扰动」 */
export function ScrambleStep({ d, seat, host }: { d: RoomView; seat: number; host?: boolean }) {
  const s = d.seats![seat]
  const picks: string[] = s.picks ?? []
  return (
    <>
      <StepHead title={host ? zh(s.name) : '抓完了'} note={host ? '抓到的一组' : '等主持人开始扰动，这一组会整组换给别人'} ring={host ? null : <SeatRing d={d} seat={seat} />} />
      <div className="dr-cards">{picks.map((id) => d.cards?.[id] && <DraftCard key={id} card={d.cards[id]} />)}</div>
    </>
  )
}

const paper = (c: DraftCardData): PaperCard => ({ name: zh(c.name), kind: c.type === 'noble' ? '宝具' : '技能', rare: !!c.hr, who: c.character, body: zh(c.body) })
/** 每个人看自己那一组烧掉、换来的烧出来；主持人看的是每一席一张 */
function papers(d: RoomView, seat: number | null): { before: PaperCard[]; after: PaperCard[] } | null {
  const cards = (ids: string[] = []) => ids.map((id) => d.cards?.[id] as DraftCardData | undefined).filter((c) => !!c)
  if (seat !== null) {
    const s = d.seats?.[seat]
    return s?.gave ? { before: cards(s.gave).map(paper), after: cards(s.picks).map(paper) } : null
  }
  const from: number[] | undefined = d.scramble?.from
  if (!from) return null
  const seats = d.seats ?? []
  const slip = (i: number, ids: string[], who: string): PaperCard => ({ name: `${i + 1}. ${zh(seats[i].name)}`, who, rows: cards(ids).map((c) => (c.hr ? '★ ' : '') + zh(c.name)) })
  return {
    before: seats.map((s, i) => slip(i, s.gave, '自己抓的')),
    after: seats.map((s, i) => slip(i, s.picks ?? [], `来自 ${from[i] + 1}. ${zh(seats[from[i]].name)}`)),
  }
}

export function ScrambleReveal({ d, seat, close }: { d: RoomView; seat: number | null; close: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState<BurnStage>('before')
  // 放的是扰动那一刻的牌，房间后面再更新也不重来
  const [show] = useState(() => papers(d, seat))
  useEffect(() => {
    const el = host.current
    if (!el || !show) return
    const still = () => {
      // 不动的版本：先看一眼旧的，再换成新的
      const put = (list: PaperCard[]) => {
        const grid = spread(list.length, el.clientWidth, el.clientHeight)
        el.replaceChildren(...list.map((card, i) => {
          const c = paintPaper(card, 1.5)
          Object.assign(c.style, { width: grid.w + 'px', height: grid.h + 'px', left: `calc(50% + ${grid.at[i].x - grid.w / 2}px)`, top: `calc(50% - ${grid.at[i].y + grid.h / 2}px)` })
          return c
        }))
      }
      put(show.before)
      const swap = setTimeout(() => {
        put(show.after)
        setStage('done')
      }, 1800)
      return () => {
        clearTimeout(swap)
        el.replaceChildren()
      }
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return still()
    try {
      return burnCards(el, show.before, show.after, setStage)
    } catch (e) {
      console.warn('没有 WebGL，扰动用不动的版本', e)
      el.replaceChildren()
      return still()
    }
  }, [show])
  useEffect(() => {
    if (!show) return close()
    if (stage === 'burn') audioManager.play('burn')
    if (stage === 'after') audioManager.play('kindle')
    if (stage !== 'done') return
    audioManager.play('trueNameOk')
    const timer = setTimeout(close, 9000)
    return () => clearTimeout(timer)
  }, [stage, show, close])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [close])
  if (!show) return null
  const fresh = stage === 'after' || stage === 'done'
  const who = d.watch && seat !== null ? zh(d.seats?.[seat]?.name) : '你'
  const title = seat === null ? (fresh ? '扰动完成' : '各席抓到的牌') : fresh ? `${who}换来的这一组` : `${who}抓的这一组`
  const note = seat === null ? (fresh ? '谁换给谁，只有你看得到' : '') : fresh ? '是另一位玩家抓的，是谁只有主持人知道' : stage === 'burn' ? '正在换给别人' : ''
  return createPortal(
    <div className="scramble" data-stage={stage} role="dialog" aria-label="扰动">
      <header role="status"><h2>{title}</h2><p>{note}</p></header>
      <div className="scramble-cards" ref={host} aria-hidden />
      <footer><button type="button" className={stage === 'done' ? 'primary' : undefined} onClick={close}>{stage === 'done' ? '继续' : '跳过'}</button></footer>
    </div>,
    document.body,
  )
}
