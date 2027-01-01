import { useState, type ReactNode } from 'react'
import type { RoomView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { useShortcut } from '../common/useShortcut'
import { zh } from '../common/labels'
import { DraftCard } from './DraftCard'
import { PicksPanel, SeatRing, StackModal, StepHead } from './DraftParts'
import { cn, readPack, roomAct, stacksOf, stackTags, type DraftCardData } from './draftTools'

interface Props {
  d: RoomView
  seat: number
  /** play 自己抓；watch 只看；host 主持人替某一席推荐或代抓 */
  mode?: 'play' | 'watch' | 'host'
  /** 喵式：点跳过次数再看一遍规则 */
  onRules?: () => void
}
export function PickStep({ d, seat, mode = 'play', onRules }: Props) {
  const s = d.seats![seat]
  const pack: string[] = (d.hand ?? d.packs?.[d.holder?.[seat]] ?? []).filter((id: string) => d.cards?.[id])
  const [read, setRead] = useState<string | null>(null)
  const [stack, setStack] = useState<string | null>(null)
  const [cut, setCut] = useState<{ id: string; trim: number | null } | null>(null)
  const [busy, setBusy] = useState(false)
  const selected: string | undefined = s.selection
  const pending = s.pending?.[0]
  const info = readPack(d, seat, pack)
  // 记录的时候看的是能不能记，不是能不能抓
  if (pending) for (const [id, x] of info) x.legal = pending.options.includes(id)
  const focus = read && pack.includes(read) ? read : selected && pack.includes(selected) ? selected : null
  const card = focus ? (d.cards![focus] as DraftCardData) : null
  const state = focus ? info.get(focus)! : null
  // 能去掉一项的卡：在全文里点掉哪一项，就按那样抓
  const picked: number | null = s.trim ?? null
  const trim = pending || !focus ? null : cut?.id === focus ? cut.trim : focus === selected ? picked : null
  const way = state?.ways.find((w) => w.trim === trim) ?? state?.ways[0]
  const choice = state && state.ways.length > 1 && (mode !== 'watch' || trim !== null) ? { ways: state.ways, value: trim } : undefined
  // 喵式：有 ★ 可拿的时候整场只能跳过一次
  const { E } = getEngines()
  const meow = !!d.config?.meow && d.phase === 'drafting' && !!d.packs
  const skips: number = meow ? E.skipsLeft(d, seat) : 0
  const must: boolean = meow && E.mustRare(d, seat)
  const spends = meow && !must && !pending && !!way?.ok && !way.rare && E.rareOpen(d, seat)
  const hold = d.holds?.[seat]
  const challenged = !!selected && hold?.pickNo === d.pickNo && !!hold.rating
  const recommended: string | undefined = mode === 'host' ? d.gmRecs?.[seat]?.card : d.gmRec?.card
  const owned = stacksOf(d, [...(s.picks ?? []), ...(selected ? [selected] : [])])
  const inPack = (tag: string) => pack.filter((id) => id !== selected && !info.get(id)!.masked && stackTags(d.cards![id]).includes(tag))
  const mine = mode === 'play'

  async function send(action: Record<string, unknown>) {
    if (busy) return
    setBusy(true)
    await roomAct(action)
    setBusy(false)
  }
  const pick = (id: string | null) =>
    send({ type: pending ? 'record' : selected ? 'repick' : 'pick', pickNo: d.pickNo, previous: selected, card: id, trim: pending ? undefined : trim })
  const canRecord = !!focus && !!pending?.options.includes(focus)
  const same = focus === selected && trim === picked
  const canPick = !!focus && !pending && !same && !!way?.ok
  const confirm = () => {
    if (mine && (canRecord || canPick)) void pick(focus)
  }
  useShortcut((e) => {
    if (e.key !== 'Enter' || !mine) return
    const button = e.target instanceof Element ? e.target.closest('button') : null
    // 键盘移到另一张卡上按回车是先看牌，再按一次才是抓取
    if (button && !button.matches('.dcard[aria-pressed="true"]')) return
    e.preventDefault()
    confirm()
  })

  const who = mine ? '你' : zh(s.name)
  let status: ReactNode
  if (challenged)
    status = (
      <>
        <b>【{zh(d.cards?.[selected!]?.name)}】被「区」了</b>
        <span>{mine ? '想改就选别的卡，不改就点' : who + ' 在考虑要不要改'}</span>
        {mine && <button type="button" className="primary" disabled={busy} onClick={() => send({ type: 'holdDone' })}>不改了</button>}
      </>
    )
  else if (pending)
    status = (
      <>
        <b>{pending.via === 'longArm' ? '长臂' : '夜天之书'} · 记录一张</b>
        <span>从剩下的牌里选</span>
        {mine && pending.optional && <button type="button" disabled={busy} onClick={() => pick(null)}>不记录</button>}
      </>
    )
  else if (selected)
    status = <><b>已抓【{zh(d.cards?.[selected]?.name)}】</b><span>等其他人{mine && '，想换就选别的卡'}</span></>
  else if (must) status = <><b>这一包有 ★，必须拿 ★</b><span>跳过的机会已经用掉了</span></>
  else status = <><b>{mine ? '选一张' : who + ' 还在选'}</b>{mine && <span>点卡看全文，双击直接抓</span>}</>

  return (
    <>
      <StepHead title={mode === 'host' ? zh(s.name) : `第${cn(d.pickNo)}抓`} note={mode === 'host' ? '手里的包' : `共${cn(d.config?.picks)}抓`}
        ring={mode === 'host' ? null : <SeatRing d={d} seat={seat} />}>
        {meow && <button type="button" className="dr-left meow-skip" data-must={!skips} disabled={!onRules} title="看喵式规则" onClick={onRules}>{skips ? <>★ 还能跳过 <b>{skips}</b> 次</> : '★ 不能再跳过'}</button>}
        <span className="dr-left">剩 <b>{pack.length}</b> 张</span>
      </StepHead>
      <div className="dr-bar" data-alert={challenged || !!pending}>
        <p role="status">{status}</p>
        {!!owned.size && (
          <div className="dr-stacks" role="group" aria-label="已有的层数效果">
            <small>层数</small>
            {[...owned].sort((a, b) => b[1].length - a[1].length).map(([tag, ids]) => {
              const more = inPack(tag).length
              return (
                <button type="button" key={tag} onClick={() => setStack(tag)} title={`已抓 ${ids.length} 张${more ? `，这一包还有 ${more} 张` : ''}`}>
                  {tag}<b>{ids.length}</b>{!!more && <em>+{more}</em>}
                </button>
              )
            })}
          </div>
        )}
      </div>
      <div className="dr-split">
        <div className="dr-pack" role="group" aria-label="当前卡包">
          {pack.map((id) => {
            const x = info.get(id)!
            const as = id === selected ? x.ways.find((w) => w.trim === picked) : undefined
            return (
              <DraftCard key={id} card={d.cards![id]} rare={(as ?? x).rare} masked={x.masked}
                selected={id === selected} reading={id === focus && id !== selected}
                recommended={id === recommended} dim={!x.legal && !!pending} lock={x.legal || pending || id === selected ? '' : x.reason}
                stacks={x.masked ? [] : stackTags(d.cards![id]).filter((t) => owned.has(t))}
                mark={mode === 'watch' && id === selected ? 'TA 选的' : undefined}
                onClick={() => setRead(id)}
                onDoubleClick={() => {
                  if (mine && x.legal && !pending && id !== selected && x.ways.length === 1) void pick(id)
                }} />
            )
          })}
          {!pack.length && <p>等待下一包</p>}
        </div>
        <aside className="dr-side">
          <div className="dr-reader" data-open={!!read}>
            {card ? <DraftCard full card={card} rare={way!.rare} masked={state!.masked} trim={choice && { ...choice, why: must ? '去掉就不算 ★ 了，这一抓必须拿 ★' : '上一抓拿了 ★，这一抓不能再拿 ★', onChange: mode === 'watch' || pending ? undefined : (n) => setCut({ id: focus!, trim: n }) }} /> : <p className="dr-empty">点一张卡看全文</p>}
            <button type="button" className="dr-reader-close" onClick={() => setRead(null)}>收起</button>
          </div>
          {mine && (
            <button type="button" className="primary dr-action" disabled={busy || !(canRecord || canPick)} onClick={confirm}>
              {pending ? '记录这张' : !focus ? '先选一张卡' : same ? '已抓取这张' : !state?.legal ? state?.reason : !way?.ok ? '先去掉一项' : focus === selected ? '改成这样抓' : selected ? '换抓为这张' : '抓取这张'}
              {canPick && spends && ' · 用掉跳过机会'}
              {(canRecord || canPick) && <kbd>Enter</kbd>}
            </button>
          )}
          {mode === 'host' && (
            <div className="dr-host-actions">
              {focus && focus === recommended ? (
                <button type="button" disabled={busy} onClick={() => send({ type: 'recommend', seat, card: null })}>取消推荐</button>
              ) : (
                <button type="button" className="primary" disabled={busy || !focus || !state?.legal}
                  onClick={() => send({ type: 'recommend', seat, card: focus })}>推荐给 TA</button>
              )}
              {selected && same ? (
                <button type="button" disabled={busy} onClick={() => send({ type: 'pickFor', seat, card: null })}>撤销这一抓</button>
              ) : (
                <button type="button" disabled={busy || !focus || !way?.ok}
                  onClick={() => send({ type: 'pickFor', seat, card: focus, trim })}>{focus && focus === selected ? '替 TA 改成这样' : state?.legal && !way?.ok ? '先去掉一项' : '替 TA 抓这张'}</button>
              )}
            </div>
          )}
          <PicksPanel d={mine ? d : { ...d, seat }} ids={s.picks ?? []} total={d.config?.picks} title={mine ? '已抓' : who + ' 已抓'} />
          {!!d.fx?.log?.length && (
            <details className="dr-fxlog">
              <summary>轮抓效果 · {d.fx.log.length}</summary>
              {d.fx.log.map((x: { r: number; t: string }, i: number) => <p key={i}>第 {x.r} 抓 · {zh(x.t)}</p>)}
            </details>
          )}
        </aside>
      </div>
      {stack && <StackModal d={d} name={stack} owned={owned.get(stack) ?? []} here={inPack(stack)} close={() => setStack(null)} />}
    </>
  )
}
