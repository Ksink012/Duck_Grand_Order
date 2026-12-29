import { useState } from 'react'
import { zh } from '../common/labels'
import type { AbilityFxSeg, AbilityView, CardView, GameView, UnitRole } from '../../protocol/types'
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
      <small>引擎看不出条件什么时候满足。满足时点一下，就按下面的效果结算。</small>
      {aimed && (
        <label>
          效果目标{' '}
          <select value={target} onChange={(e) => aim(e.target.value)}>
            <option value="">请选择</option>
            {foes.map((r) => (
              <option key={r} value={r}>
                {unitName(v, r)}
              </option>
            ))}
          </select>
        </label>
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
export function costText(c: Record<string, unknown> | null | undefined = {}) {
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
  return (
    Object.entries(names)
      .filter(([k]) => cost[k])
      .map(([k, label]) => label + ' ' + cost[k])
      .join(' · ') || '无消耗'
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
  const options = choices(v, ab)
  if (triggers(ab).length) return ui.getState().setSelectedAbility({ unit, abilityId: ab.id })
  if (!options.length) return
  const { s, i } = options[0],
    { attack, target } = inspect(s, ab)
  if (
    options.length === 1 &&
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
  const [index, select] = useState(0)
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
  const [payer, setPayer] = useState(unit)
  const close = () => ui.getState().setSelectedAbility(null)
  if (!options.length)
    return (
      <Modal title={ab.name} close={close}>
        <p>{zh(ab.body)}</p>
        {triggers(ab).length ? <Triggers v={v} unit={unit} ab={ab} close={close} /> : '当前时机不可使用'}
      </Modal>
    )
  const { s, i } = options[index] ?? options[0]
  const { Gm: gm, SC } = getEngines()
  const script = typeof ab.fx === 'object' && ab.fx?.script ? SC.get(ab.fx.script) : undefined
  const g = findMyGroup(v)!,
    b = findMyBattle(v)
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
  const locked = ui.getState().selectedTargetRef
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
    ...costs,
  }
  const changing = gm.hasX(base) || /[XＸ]/.test(ab.body)
  const us = g.units.u
  const hand = roles.flatMap((k) => g.units[k].hand ?? [])
  const legal = (card: CardView) =>
    !card.frozen &&
    !card.st?.includes('冻结') &&
    !card.lock &&
    card.kind !== 'burden' &&
    (script?.payShield || (!card.shield && !card.st?.includes('护盾')))
  const legalCards = hand.filter((id) => v.cards[id] && legal(v.cards[id]))
  const cardCost = (n.cards ?? 0) - style
  const cards = pickedCards ?? (cardCost > 0 && cardCost === legalCards.length ? legalCards : [])
  const stylePay = style
    ? { n: style, colors: us.style === 'rainbow' ? Array(style).fill(effectColor) : undefined }
    : undefined
  const places: string[] = gm.mapFor(v).nodes.map((z: { id: string }) => z.id)
  async function confirm() {
    if (
      await use(v, unit, ab, i, s, {
        ...lv,
        ...payment,
        payer,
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
  return (
    <Modal title={ab.name} close={close}>
      <p>{zh(ab.body)}</p>
      {options.length > 1 && (
        <div className="row">
          {options.map(({ s, i }, j) => (
            <button
              key={i}
              aria-pressed={index === j}
              onClick={() => {
                select(j)
                setLevel(0)
                pay({})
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
        <label>
          消耗方案{' '}
          <select
            value={level}
            onChange={(e) => {
              setLevel(+e.target.value)
              pay({})
              setStyle(0)
              setCards(undefined)
            }}
          >
            {Array.from({ length: c.alts?.length ?? c.stages.length + 1 }, (_, j) => (
              <option key={j} value={j}>
                {j + 1}
              </option>
            ))}
          </select>
        </label>
      )}
      <small>{costText(n)}</small>
      <div className="row">
        {changing && (
          <label>
            变量值{' '}
            <input
              type="number"
              min="0"
              readOnly={ab.xNow != null}
              value={x}
              onChange={(e) => {
                setX(+e.target.value)
                setCards(undefined)
                pay({})
              }}
            />
          </label>
        )}
        {Object.entries({ mp: '魔力', hp: '生命', extraMp: '额外魔力', keys: '秘钥', act: '动作' }).map(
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
        <label>
          支付方{' '}
          <select value={payer} onChange={(e) => setPayer(e.target.value as UnitRole)}>
            <option value="s">幻身</option>
            <option value="u">篡者</option>
          </select>
        </label>
      </div>
      {ab.name === '因果编织' && (
        <label>
          暂时转为无色{' '}
          <select value={effectCard} onChange={(e) => setEffectCard(e.target.value)}>
            <option value="">选择手牌</option>
            {g.units[unit].hand?.map((id) => (
              <option key={id} value={id}>
                {v.cards[id]?.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {need.series === 'curtain' && (
        <label>
          帷幕弹数量{' '}
          <input type="number" min={1} max={3} value={shots} onChange={(e) => setShots(+e.target.value)} />
        </label>
      )}
      {ab.name === '可疑的药' || (!!style && us.style === 'rainbow') ? (
        <label>
          宣言颜色{' '}
          <select value={effectColor} onChange={(e) => setEffectColor(e.target.value)}>
            {(ab.name === '可疑的药' ? ['r', 'g', 'b', 'black', 'white', 'none'] : ['r', 'g', 'b']).map(
              (c) => (
                <option key={c} value={c}>
                  {colorLabel(c)}
                </option>
              ),
            )}
          </select>
        </label>
      ) : null}
      {!!n.cards && unit === 's' && !us.dead && !us.styleUsed && us.style && (
        <label>
          战术风格代付 · {colorLabel(us.style)}{' '}
          <select
            value={style}
            onChange={(e) => {
              setStyle(+e.target.value)
              setCards(undefined)
            }}
          >
            <option value="0">不代付</option>
            <option value="1">一张</option>
            {!us.styleOne && n.cards > 1 && <option value="2">两张</option>}
          </select>
        </label>
      )}
      {!!(n.cards || c.cards || /弃置|消耗.*牌/.test(ab.body)) && (
        <>
          <b>
            支付手牌 · 已选 {cards.length + style} / {n.cards || '按需'}
          </b>
          <Cards v={v} ids={hand} selected={cards} onChange={setCards} legal={legal} />
        </>
      )}
      {need.target && (
        <label>
          效果目标{' '}
          <select value={target} onChange={(e) => aim(e.target.value)}>
            <option value="">请选择</option>
            {[...enemies, ...roles.map((k) => g.units[k].ref)].map((r) => (
              <option key={r} value={r}>
                {unitName(v, r)}
              </option>
            ))}
          </select>
        </label>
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
              <select
                aria-label="攻击地点"
                value={loc}
                onChange={(e) => {
                  setLoc(e.target.value)
                  attackTargets([])
                }}
              >
                <option value="">指定地点</option>
                {places.map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            )}
            <select aria-label="宣言颜色" value={declared} onChange={(e) => setColor(e.target.value)}>
              {['r', 'g', 'b'].map((c) => (
                <option value={c} key={c}>
                  {colorLabel(c)}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
      <button
        className="primary"
        disabled={
          !!(
            (need.attack && need.series !== 'curtain' && !targets.length && !loc) ||
            (s.pick && !target) ||
            n.cards > cards.length + style ||
            (ab.name === '因果编织' && !effectCard)
          )
        }
        onClick={confirm}
      >
        确认发动
      </button>
      <Triggers v={v} unit={unit} ab={ab} close={close} />
    </Modal>
  )
}
