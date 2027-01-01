import { Fragment, type ReactNode } from 'react'
import { zh } from '../common/labels'
import type { DraftCardData, PickWay } from './draftTools'

const tone = (tag: string) => {
  if (/万色|虹色|双色|三色/.test(tag)) return 'rt-rainbow'
  const m = tag.match(/^(红|蓝|绿|黑|白|黄)色?$/)
  return m ? { 红: 'rt-r', 蓝: 'rt-b', 绿: 'rt-g', 黑: 'rt-k', 白: 'rt-w', 黄: 'rt-y' }[m[1]] : ''
}
/** 规则正文：颜色词、[关键词]、<消耗> 上色，和旧版一致 */
export function RuleText({ text }: { text?: string }) {
  const parts = zh(text).split(/([[【][^\]】\n]{1,14}[\]】]|<[^<>\n]{1,24}>)/)
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>
        const cls = part[0] === '<' ? 'rt-cost' : tone(part.slice(1, -1).trim()) || (part[0] === '[' ? 'rt-key' : '')
        return <span key={i} className={cls}>{part}</span>
      })}
    </>
  )
}

const edgeColors: Record<string, string> = { 红: '#b8352a', 蓝: '#376696', 绿: '#3c7a57', 黑: '#1d1a1a', 白: '#fbf8f2', 黄: '#c79a2d' }
const unknownEdge = 'repeating-linear-gradient(45deg, #cfc6b6 0 3px, transparent 3px 6px)'
/** 只有 [卡牌X] 类能力才有牌色：左边一条色边 */
function edgeOf(body = '') {
  const head = body.split('\n').slice(0, 2).join(' ')
  if (!/\[卡牌\d*\]/.test(head)) return undefined
  const m = head.match(/[[【]((?:红蓝|红绿|蓝绿)双色|万色|虹色|[红蓝绿黑白黄]色)[\]】]/)?.[1]
  if (!m) return unknownEdge
  if (/万色|虹色/.test(m)) return `linear-gradient(${edgeColors.红}, ${edgeColors.绿}, ${edgeColors.蓝})`
  if (m.endsWith('双色')) return `linear-gradient(${edgeColors[m[0]]} 50%, ${edgeColors[m[1]]} 50%)`
  return edgeColors[m[0]] ?? unknownEdge
}

/** 「抓的时候可以去掉一项」：选了哪一项，点一下去掉或恢复；没有 onChange 就只看 */
export interface TrimChoice {
  ways: PickWay[]
  value: number | null
  onChange?: (trim: number | null) => void
  /** 为什么这一项去不掉 */
  why?: string
}
function TrimBody({ text, trim }: { text: string; trim: TrimChoice }) {
  const lines = text.split('\n')
  const blocks: ReactNode[] = []
  for (let i = 0; i < lines.length; ) {
    const way = trim.ways.find((w) => w.rows?.[0] === i)
    const rows = way?.rows?.length ?? 1
    const part = <RuleText text={lines.slice(i, i + rows).join('\n')} />
    if (!way) blocks.push(<span key={i} className="dcard-line">{part}</span>)
    else {
      const off = trim.value === way.trim
      blocks.push(
        <span key={i} className="dcard-trim" data-off={off}>
          <span>{part}</span>
          {trim.onChange && (
            <button type="button" aria-pressed={off} disabled={!way.ok && !off} title={way.ok ? undefined : trim.why}
              onClick={() => trim.onChange!(off ? null : way.trim)}>{off ? '恢复' : '去掉'}</button>
          )}
        </span>,
      )
    }
    i += rows
  }
  return <>{blocks}</>
}

interface Props {
  card: DraftCardData
  full?: boolean
  rare?: boolean
  masked?: boolean
  selected?: boolean
  reading?: boolean
  checked?: boolean
  recommended?: boolean
  dim?: boolean
  lock?: string
  stacks?: string[]
  mark?: ReactNode
  trim?: TrimChoice
  onClick?: () => void
  onDoubleClick?: () => void
}
export function DraftCard({
  card, full, rare = !!card.hr, masked, selected, reading, checked, recommended, dim, lock, stacks = [], mark, trim, onClick, onDoubleClick,
}: Props) {
  const name = masked ? '？？？' : zh(card.name)
  const kinds = (card.kind ?? []).map(zh).join(' ')
  const cls = ['dcard', full ? 'full' : 'mini', rare && 'rare', selected && 'selected', reading && 'reading', recommended && 'recommended', (dim || lock) && 'dim']
    .filter(Boolean).join(' ')
  const face = (
    <>
      <i className="dcard-edge" style={{ background: masked ? undefined : edgeOf(card.body) }} />
      <span className="dcard-top">
        <span>{card.type === 'noble' ? '宝具' : '技能'}</span>
        {rare && <b>★ 高稀有</b>}
        {checked !== undefined && <i className="dcard-check" data-on={checked}>✓</i>}
      </span>
      {mark && <span className="dcard-mark">{mark}</span>}
      <strong>{full ? `【${name}】` : name}</strong>
      <span className="dcard-who">
        {masked ? '抓取后才显示' : card.character}
        {full && !masked && card.source && !card.character?.includes(card.source) && `（${card.source}）`}
      </span>
      {full && kinds && <span className="dcard-kinds">{kinds}</span>}
      <span className="dcard-body">
        {masked ? '这张的内容被隐藏，只显示是不是 ★ 高稀有。' : trim ? <TrimBody text={card.body} trim={trim} /> : <RuleText text={card.body} />}
      </span>
      {!full && (
        <span className="dcard-foot">
          <span>{kinds}</span>
          {stacks.map((x) => <em key={x} title={`你已经有带 [${x}] 的牌`}>{x}</em>)}
        </span>
      )}
      {lock && <span className="dcard-lock">{lock}</span>}
    </>
  )
  return onClick ? (
    <button type="button" className={cls} aria-pressed={selected || reading || !!checked} onClick={onClick} onDoubleClick={onDoubleClick}>
      {face}
    </button>
  ) : (
    <article className={cls}>{face}</article>
  )
}
