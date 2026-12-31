import { useState, type ReactNode } from 'react'
import { zh } from '../common/labels'
import type { AbilityFxSeg, AbilityView, CardView, GameView, UnitRole, UnitView } from '../../protocol/types'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { getEngines } from '../../runtime/engineBridge'
import { useInteractionStore as ui } from '../../stores/interaction'
import {
  abilityFlags,
  currentGroup,
  findMyBattle,
  findMyGroup,
  roles,
  unitName,
  toggle,
  colorLabel,
} from '../common/uiHelpers'
import { Cards, Modal, send } from '../common/Controls'

/** 正文的消耗标记里写了要付牌。能自动结算的技能，效果里的「弃置」由它自己来问，不算付出的牌 */
const cardTag = /[<＜][^>＞]*[牌红蓝绿色][^>＞]*[>＞]/
function scriptOf(ab: AbilityView) {
  return typeof ab.fx === 'object' && ab.fx?.script ? getEngines().SC.get(ab.fx.script) : undefined
}

function cardSegment(ab: AbilityView, s: AbilityFxSeg, i: number) {
  if (s.card && s.use) return true
  const fx = typeof ab.fx === 'object' ? ab.fx : undefined
  const form = /\[卡牌[1-9]\d*\]/
  if (!(fx?.copies > 0 || form.test(ab.body))) return false
  const script = scriptOf(ab)
  if (script?.segFix?.i === i) return true
  // Inline card costs can compile as the first script segment without a card flag.
  return !!script?.use && i === 0 && form.test(ab.body.split('》》')[0]) &&
    !fx?.segs?.some(seg => seg?.card)
}

export function needsOwnCard(_u: UnitView, ab: AbilityView) {
  const fx = typeof ab.fx === 'object' ? ab.fx : undefined
  if (!(fx?.copies > 0 || /\[卡牌[1-9]\d*\]/.test(ab.body))) return false
  const active = (fx?.segs ?? []).map((s, i) => ({ s, i }))
    .filter(({ s }) => s && !s.passive && !s.counter && (!s.card || s.use))
  return active.length ? active.every(({ s, i }) => cardSegment(ab, s, i)) : !!scriptOf(ab)?.use
}

export function hasOwnCardInHand(u: UnitView, ab: AbilityView, cards = useAuthoritativeStore.getState().gameView?.cards) {
  return !!u.hand?.some((id) => cards?.[id]?.abilityId === ab.id)
}

export function choices(v: GameView, ab: AbilityView) {
  const b = findMyBattle(v)
  const freeOnly = b && !b.over && v.phase === 'battle' && (b.chain?.window || currentGroup(b) !== v.me)
  const segments: AbilityFxSeg[] =
    ab.fx && typeof ab.fx === 'object' && ab.fx.segs?.length
      ? ab.fx.segs
      : [{ parts: [], free: abilityFlags(ab).free, passive: abilityFlags(ab).passive }]
  return segments
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => s && !s.passive && !s.counter && (!s.card || s.use) && (!freeOnly || s.free))
}
/** 引擎判断不了时机的被动效果，条件满足时由玩家自己点 */
export function triggers(ab: AbilityView) {
  const segments = ab.fx && typeof ab.fx === 'object' ? (ab.fx.segs ?? []) : []
  return segments.flatMap((s, seg) =>
    !s?.passive || s.card
      ? []
      : (s.parts ?? []).flatMap((p, part) => {
          const auto =
            p.trig ||
            p.empty ||
            (p.evt && !p.gm?.length) ||
            (!p.when && !p.gm?.length && p.fx.every((e) => e.k === 'stat'))
          return auto || !p.fx.some((e) => e.k !== 'attack') ? [] : [{ seg, part, p }]
        }),
  )
}
function Triggers({ v, unit, ab, close }: { v: GameView; unit: UnitRole; ab: AbilityView; close: () => void }) {
  const [target, aim] = useState('')
  const list = triggers(ab)
  if (!list.length) return null
  const { AN } = getEngines()
  const b = findMyBattle(v)
  const foes = v.groups
    .filter((g) => g.alive && g.id !== v.me && (!b || b.groups.includes(g.id)))
    .flatMap((g) => roles.filter((k) => !g.units?.[k]?.dead).map((k) => g.id + ':' + k))
  const aimed = list.some(({ p }) => p.fx.some((e) => e.k === 'status' && e.who !== 'self'))
  return (
    <>
      <h3>手动触发</h3>
      <small>{ab.cdLeft ? '冷却剩余 ' + ab.cdLeft : '条件满足后，点击对应效果立即结算。'}</small>
      {aimed && (
        <div className="choice-group" role="group" aria-label="效果目标">
          <span>效果目标</span>
          {foes.map((r) => (
            <button type="button" key={r} className="choice-btn"
              aria-pressed={target === r} onClick={() => aim(target === r ? '' : r)}>
              {unitName(v, r)}
            </button>
          ))}
        </div>
      )}
      {list.map(({ seg, part, p }) => (
        <button
          key={seg + '.' + part}
          disabled={!!ab.cdLeft || (aimed && !target)}
          onClick={async () =>
            (await send({ type: 'trigger', unit, abilityId: ab.id, seg, part, target: target || undefined })) &&
            close()
          }
        >
          {p.when ? zh(p.when) + '：' : ''}
          {zh(
            p.fx
              .filter((e) => e.k !== 'attack')
              .map(AN.fxText)
              .join('，'),
          )}
        </button>
      ))}
    </>
  )
}
function inspect(s: AbilityFxSeg, ab: AbilityView) {
  const fx = s.parts?.flatMap((part) => part.fx) ?? []
  return {
    series: fx.find((e) => e.k === 'attack')?.series,
    attack: fx.some((e) => e.k === 'attack') || s.attack,
    target:
      !!s.pick ||
      s.target ||
      ab.name === '跨屏入侵' ||
      fx.some((e) => e.sameLoc || (e.k === 'status' && e.who !== 'self')),
  }
}
type Cost = Record<string, unknown> | null | undefined
/** from 是正文里的消耗：御主的地点牌、子弹、层数这些由技能自己扣，算不成数字，照原文写出来 */
function costLabels(c: Cost, from: Cost = c) {
  const cost = c ?? {}
  const names: Record<string, string> = {
    mp: '魔力',
    hp: '生命',
    extraMp: '额外魔力',
    hpMax: '生命上限',
    keys: '秘钥',
    cards: '手牌',
    ap: '行动点',
    act: '动作',
  }
  const labels = Object.entries(names)
    .filter(([k]) => cost[k])
    .map(([k, label]) => label + ' ' + cost[k])
    .concat(((from?.other as string[] | undefined) ?? []).map((text) => zh(text)))
  if (labels.length) return labels
  const text = from?.stages || from?.x ? '' : zh(from?.text as string | undefined)
  return [!text || /^[-—]$/.test(text) ? '无消耗' : text]
}

export function costText(c: Cost) {
  return costLabels(c).join(' · ')
}

function AbilityDialog({
  ab,
  close,
  children,
  actions,
}: {
  ab: AbilityView
  close: () => void
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <Modal title={ab.name} close={close}>
      <div className="decision-body stack">
        <p>{zh(ab.body)}</p>
        {children}
      </div>
      <footer className="decision-actions row">
        <button onClick={close}>{actions ? '取消' : '返回'}</button>
        {actions}
      </footer>
    </Modal>
  )
}

function use(
  v: GameView,
  unit: UnitRole,
  ab: AbilityView,
  seg: number,
  s: AbilityFxSeg,
  fields: Record<string, unknown>,
) {
  const body = { unit, abilityId: ab.id, seg, ...fields }
  if (v.phase === 'action' && !s.free) return send({ type: 'submit', action: { kind: 'ability', ...body } })
  return send({
    type: 'useAbility',
    free: !!s.free,
    actions: v.phase === 'battle' && !s.free && !s.noAct ? (fields.act ?? 1) : 0,
    ...body,
  })
}
export function openAbility(v: GameView, unit: UnitRole, ab: AbilityView) {
  const actor = findMyGroup(v)?.units[unit]
  if (actor && needsOwnCard(actor, ab) && !hasOwnCardInHand(actor, ab, v.cards)) return
  const options = choices(v, ab)
  const held = actor && hasOwnCardInHand(actor, ab, v.cards)
  const preferred = options.find(({ s, i }) => cardSegment(ab, s, i) === !!held)
  if (triggers(ab).length) return ui.getState().setSelectedAbility({ unit, abilityId: ab.id, seg: preferred?.i })
  if (!options.length) return
  const { s, i } = preferred ?? options[0],
    { attack, target } = inspect(s, ab)
  if (
    options.length === 1 &&
    !(unit === 's' && ab.type === 'noble' && ab.mpUse) &&
    !['因果编织', '可疑的药'].includes(ab.name) &&
    !attack &&
    !target &&
    !s.cost?.x &&
    !Object.values(s.cost ?? {}).some(Boolean) &&
    !s.parts?.some((p) => p.gm?.length) &&
    !/[XＸ]|选择.*牌/.test(ab.body)
  ) {
    return use(v, unit, ab, i, s, { cards: [] })
  }
  ui.getState().setSelectedAbility({ unit, abilityId: ab.id, seg: i })
}
export function AbilityUseModal({ v, unit, ab }: { v: GameView; unit: UnitRole; ab: AbilityView }) {
  const options = choices(v, ab)
  const [index, select] = useState(() => Math.max(0, options.findIndex(({ i }) => i === ui.getState().selectedAbility?.seg)))
  const [level, setLevel] = useState(0)
  const [x, setX] = useState(ab.xNow ?? 1)
  const [pickedCards, setCards] = useState<string[]>()
  const [shots, setShots] = useState(1),
    [style, setStyle] = useState(0)
  const [effectCard, setEffectCard] = useState(''),
    [effectColor, setEffectColor] = useState('r')
  const [costs, pay] = useState<Record<string, number>>({})
  const [target, aim] = useState(ui.getState().selectedTargetRef ?? '')
  const [pickedTargets, attackTargets] = useState<string[]>()
  const [loc, setLoc] = useState('')
  const [declared, setColor] = useState('r')
  const [mate, share] = useState<{ mp?: number; x?: number }>({})
  const close = () => ui.getState().setSelectedAbility(null)
  if (!options.length)
    return (
      <AbilityDialog ab={ab} close={close}>
        {triggers(ab).length ? <Triggers v={v} unit={unit} ab={ab} close={close} /> : '当前时机不可使用'}
      </AbilityDialog>
    )
  const { s, i } = options[index] ?? options[0]
  const { Gm: gm } = getEngines()
  const script = scriptOf(ab)
  const g = findMyGroup(v)!,
    b = findMyBattle(v)
  const us = g.units.u
  const c = s.cost ?? {}
  const lv = c.stages ? { stage: level + 1 } : c.alts ? { alt: level } : {}
  const prepaid = ab.prepaid?.r === v.round && ab.prepaid?.seg === i
  const base = prepaid ? {} : (gm.costLv(c, lv) ?? {})
  const n = gm.costAt(base, x) ?? {}
  const need = inspect(s, ab)
  const enemies = v.groups
    .filter((y) => y.alive && y.id !== g.id && (!b || b.groups.includes(y.id)))
    .flatMap((y) => roles.filter((k) => !y.units?.[k]?.dead).map((k) => y.id + ':' + k))
  // Only infer single targets. Keep manual targeting available for area attacks and exceptions.
  const actor = g.units[unit]
  const candidates = need.attack
    ? enemies.filter((ref) => {
        if (b?.duel && b.round <= 1 && b.duel.includes(ref) !== b.duel.includes(actor.ref)) return false
        if (!ref.endsWith(':u')) return true
        if (b && actor.duelB === b.id) return false
        const foe = v.groups.find((y) => y.id === ref.split(':')[0])
        return unit !== 's' || script?.canHitU || script?.pick === 'foeU' || !foe?.units?.s || foe.units.s.dead
      })
    : []
  const locked = target
  const defaultTarget =
    locked && candidates.includes(locked) ? locked : candidates.length === 1 ? candidates[0] : null
  const targets = pickedTargets ?? (defaultTarget ? [defaultTarget] : [])
  const payment = {
    mp: n.mp ?? 0,
    hp: n.hp ?? 0,
    act: n.act ?? (s.noAct || s.free ? 0 : 1),
    keys: n.keys ?? 0,
    extraMp: n.extraMp ?? 0,
    hpMax: n.hpMax ?? 0,
    ...(v.gm ? costs : {}),
  }
  // 从者宝具的魔力可以两人分着付：从者先出，不够的由御主补，也能自己调
  const shared = unit === 's' && ab.type === 'noble' && (!script?.ownMp || !!ab.acu) && !us.dead && !gm.flag(actor, 'mateNoPay')
  // 有的能力由脚本自己扣魔力：不在这里付，只告诉它御主出几点；从者不够的部分一定由御主补
  const inside = !payment.mp && (script?.seg == null || script.seg === i) ? (ab.mpUse ?? 0) : 0
  const split = (total: number, own: number, spare: number, want?: number) => {
    const max = shared ? Math.min(total, Math.max(0, spare)) : 0
    const lack = Math.min(max, Math.max(0, total - Math.max(0, own)))
    const min = inside ? lack : 0
    return { total, min, max, by: Math.max(min, Math.min(max, want ?? lack)) }
  }
  const xPay = split(payment.extraMp, actor.extraMp ?? 0, us.extraMp ?? 0, mate.x)
  const mpPay = split(
    payment.mp || inside,
    (actor.mp ?? 0) + (actor.extraMp ?? 0) - (xPay.total - xPay.by),
    (us.mp ?? 0) + (us.extraMp ?? 0) - xPay.by,
    mate.mp,
  )
  const changing = gm.hasX(base) || /[XＸ]/.test(ab.body)
  const hand = roles.flatMap((k) => g.units[k].hand ?? [])
  const requiresCard = needsOwnCard(actor, ab) || cardSegment(ab, s, i)
  const copies = requiresCard ? actor.hand?.filter(id => v.cards[id]?.abilityId === ab.id) ?? [] : []
  const legal = (card: CardView) =>
    !(copies.length === 1 && copies[0] === card.id) &&
    !card.frozen &&
    !card.st?.includes('冻结') &&
    !card.lock &&
    card.kind !== 'burden' &&
    (script?.payShield || (!card.shield && !card.st?.includes('护盾')))
  const legalCards = hand.filter((id) => v.cards[id] && legal(v.cards[id]))
  const cardCost = (n.cards ?? 0) - style
  const cards = pickedCards ?? (cardCost > 0 && cardCost === legalCards.length && !copies.some(id => legalCards.includes(id)) ? legalCards : [])
  const stylePay = style
    ? { n: style, colors: us.style === 'rainbow' ? Array(style).fill(effectColor) : undefined }
    : undefined
  const places: string[] = gm.mapFor(v).nodes.map((z: { id: string }) => z.id)
  function changeX(next: number) {
    setX(next)
    setCards(undefined)
    pay({})
    share({})
  }
  async function confirm() {
    if (
      await use(v, unit, ab, i, s, {
        ...lv,
        ...payment,
        mateMp: mpPay.by,
        mateX: xPay.by,
        cards,
        target,
        stylePay,
        effectCard: effectCard || undefined,
        effectColor: ab.name === '可疑的药' ? effectColor : undefined,
        x: changing ? x : undefined,
        attack: need.attack
          ? {
              shots: need.series === 'curtain' ? shots : undefined,
              targets: loc ? [] : targets,
              loc: loc || undefined,
              declared,
            }
          : undefined,
      })
    )
      close()
  }
  const missing =
    (requiresCard && !copies.length && '需手牌') ||
    (requiresCard && copies.every(id => cards.includes(id)) && '请保留一张对应手牌') ||
    (need.attack && need.series !== 'curtain' && !targets.length && !loc && '请选择攻击目标') ||
    (s.pick && !target && '请选择效果目标') ||
    (n.cards > cards.length + style && '还需支付 ' + (n.cards - cards.length - style) + ' 张手牌') ||
    (ab.name === '因果编织' && !effectCard && '请选择转为无色的手牌')
  return (
    <AbilityDialog
      ab={ab}
      close={close}
      actions={
        <>
          <small role="status">{missing}</small>
          <button className="primary" disabled={!!missing} onClick={confirm}>
            确认发动
          </button>
        </>
      }
    >
      {options.length > 1 && (
        <div className="row" role="group" aria-label="发动方式">
          {options.map(({ s, i }, j) => (
            <button
              key={i}
              aria-pressed={(options[index] ? index : 0) === j}
              onClick={() => {
                select(j)
                setLevel(0)
                pay({})
                share({})
                setCards(undefined)
                setStyle(0)
                attackTargets(undefined)
                setLoc('')
              }}
            >
              {s.label || s.timing || '方式 ' + (i + 1)}
            </button>
          ))}
        </div>
      )}
      {(c.stages || c.alts) && (
        <div className="choice-group" role="group" aria-label="消耗方案">
          <span>消耗方案</span>
          {Array.from({ length: c.alts?.length ?? c.stages.length + 1 }, (_, j) => {
            const alt = c.alts?.[j]
            const plan = alt ?? gm.costLv(c, { stage: j + 1 })
            const cost = costLabels(gm.costAt(plan, x), alt ?? { other: plan?.other }).join(' + ')
            const stage = ['一', '二', '三', '四'][j] ?? String(j + 1)
            return (
              <button type="button" className="choice-btn" key={j} aria-pressed={level === j}
                onClick={() => {
                  setLevel(j)
                  pay({})
                  share({})
                  setStyle(0)
                  setCards(undefined)
                }}>
                {alt ? (cost === '无消耗' ? alt.text || '方案 ' + (j + 1) : cost) : stage + '段解放 · ' + cost}
              </button>
            )
          })}
        </div>
      )}
      <div className="decision-stats row" role="status" aria-label="方案消耗">
        <b>方案消耗</b>
        {costLabels(inside ? { ...n, mp: inside } : n, c.stages ? { other: base.other } : base).map((label) => <span key={label}>{label}</span>)}
      </div>
      <div className="decision-costs row" role="group" aria-label="实际支付">
        {changing && (
          <div className="stepper-field" role="group" aria-label="变量值 X">
            变量值 X
            {ab.xNow == null && (
              <button type="button" aria-label="减少 X" disabled={x <= 0} onClick={() => changeX(x - 1)}>−</button>
            )}
            <output>{x}</output>
            {ab.xNow == null && (
              <button type="button" aria-label="增加 X" onClick={() => changeX(x + 1)}>+</button>
            )}
          </div>
        )}
        {!!v.gm && Object.entries({ mp: '魔力', hp: '生命', extraMp: '额外魔力', keys: '秘钥', act: '动作' }).map(
          ([k, name]) =>
            k === 'act' && v.phase !== 'battle' ? null : (
              <label key={k}>
                {name}{' '}
                <input
                  type="number"
                  min="0"
                  value={payment[k as keyof typeof payment]}
                  onChange={(e) => pay({ ...costs, [k]: +e.target.value })}
                />
              </label>
            ),
        )}
        {([['mp', '魔力', mpPay], ['x', '额外魔力', xPay]] as const).map(([key, name, { total, min, max, by }]) =>
          max > 0 && (
            <div key={key} className="stepper-field mate-share" role="group" aria-label={name + '由谁付'}>
              <b>{name}</b>
              <span>从者</span>
              <output>{total - by}</output>
              <span>御主</span>
              <button type="button" aria-label={'御主少付 1 点' + name} disabled={by <= min} onClick={() => share({ ...mate, [key]: by - 1 })}>−</button>
              <output>{by}</output>
              <button type="button" aria-label={'御主多付 1 点' + name} disabled={by >= max} onClick={() => share({ ...mate, [key]: by + 1 })}>+</button>
            </div>
          ),
        )}
      </div>
      {ab.name === '因果编织' && (
        <div className="choice-group" role="group" aria-label="暂时转为无色">
          <span>暂时转为无色</span>
          {(g.units[unit].hand ?? []).map((id) => (
            <button type="button" key={id} className={'choice-btn color-chip color-' + (v.cards[id]?.color || 'none')}
              aria-pressed={effectCard === id} onClick={() => setEffectCard(effectCard === id ? '' : id)}>
              {zh(v.cards[id]?.name || id)}
            </button>
          ))}
        </div>
      )}
      {need.series === 'curtain' && (
        <div className="choice-group" role="group" aria-label="帷幕弹数量">
          <span>帷幕弹数量</span>
          {[1, 2, 3].map((n) => (
            <button type="button" key={n} className="choice-btn"
              aria-pressed={shots === n} onClick={() => setShots(n)}>
              {n + ' 枚'}
            </button>
          ))}
        </div>
      )}
      {ab.name === '可疑的药' || (!!style && us.style === 'rainbow') ? (
        <div className="choice-group" role="group" aria-label="宣言颜色">
          <span>宣言颜色</span>
          {(ab.name === '可疑的药' ? ['r', 'g', 'b', 'black', 'white', 'none'] : ['r', 'g', 'b']).map((k) => (
            <button type="button" key={k} className={"choice-btn color-chip color-" + k}
              aria-pressed={effectColor === k} onClick={() => setEffectColor(k)}>
              {colorLabel(k)}
            </button>
          ))}
        </div>
      ) : null}
      {!!n.cards && unit === 's' && !us.dead && !us.styleUsed && us.style && (
        <div className="choice-group" role="group" aria-label="战术风格代付">
          <span>战术风格代付 · {colorLabel(us.style)}</span>
          {(!us.styleOne && n.cards > 1 ? [0, 1, 2] : [0, 1]).map((k) => (
            <button type="button" key={k} className="choice-btn"
              aria-pressed={style === k} onClick={() => { setStyle(k); setCards(undefined) }}>
              {k ? '代付 ' + k + ' 张' : '不代付'}
            </button>
          ))}
        </div>
      )}
      {!!(n.cards || c.cards || (script && !script.selfPay ? cardTag : /弃置|消耗.*牌/).test(ab.body)) && (
        <>
          <b role="status">
            支付手牌 · 已选 {cards.length + style} / {n.cards || '按需'}
          </b>
          <Cards v={v} ids={hand} selected={cards} onChange={setCards} legal={legal} />
        </>
      )}
      {need.target && (
        <div className="choice-group" role="group" aria-label="效果目标">
          <span>效果目标</span>
          {[...enemies, ...roles.map((k) => g.units[k].ref)].map((r) => (
            <button type="button" key={r} className="choice-btn"
              aria-pressed={target === r} onClick={() => aim(target === r ? '' : r)}>
              {unitName(v, r)}
            </button>
          ))}
        </div>
      )}
      {need.attack && (
        <>
          <h3>攻击目标</h3>
          <div className="row">
            {enemies.map((r) => (
              <button
                key={r}
                aria-pressed={targets.includes(r)}
                onClick={() => {
                  attackTargets(toggle(targets, r))
                  setLoc('')
                }}
              >
                {unitName(v, r)}
              </button>
            ))}
            {!b && (
              <div className="choice-group" role="group" aria-label="攻击地点">
                <span>攻击地点</span>
                {['', ...places].map((l) => (
                  <button type="button" key={l} className="choice-btn"
                    aria-pressed={loc === l} onClick={() => { setLoc(l); attackTargets([]) }}>
                    {l || '不限地点'}
                  </button>
                ))}
              </div>
            )}
            <div className="choice-group" role="group" aria-label="宣言颜色">
              <span>宣言颜色</span>
              {['r', 'g', 'b'].map((k) => (
                <button type="button" key={k} className={"choice-btn color-chip color-" + k}
                  aria-pressed={declared === k} onClick={() => setColor(k)}>
                  {colorLabel(k)}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      <Triggers v={v} unit={unit} ab={ab} close={close} />
    </AbilityDialog>
  )
}
