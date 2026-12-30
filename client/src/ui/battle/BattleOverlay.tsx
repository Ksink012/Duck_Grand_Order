import { useState, useEffect } from 'react'
import { motion, useAnimate, useReducedMotion } from 'motion/react'
import { zh } from '../common/labels'
import type {
  BattleView,
  CardView,
  GameView,
  StageAPI,
  UnitRole,
  UnitView,
} from '../../protocol/types'
import { useInteractionStore as ui } from '../../stores/interaction'
import { usePresentationStore as presentation } from '../../stores/presentation'
import type { Point } from './TargetingArrow'
import {
  abilityFlags,
  classIconUrl,
  colorLabel,
  currentGroup,
  findMyGroup,
  getDisplayHp,
  groupName,
  mine,
  roleName,
  roles,
  statusText,
  targetOf,
  toggle,
  unitName,
} from '../common/uiHelpers'
import { RoleSwitch, send } from '../common/Controls'
import { useShortcut } from '../common/useShortcut'
import { AttackPreview } from './AttackPreview'
import { HandFan } from './HandFan'
import { response } from './responses'
import { Clash, ResponseButtons } from '../modals/StrikeModal'
import { openAbility, choices, triggers, needsOwnCard, hasOwnCardInHand } from '../modals/AbilityUseModal'
import { getEngines } from '../../runtime/engineBridge'
import { AbilityTip } from '../common/AbilityTip'
import { FoeCast } from './FoeAbilities'

function Plate({ u, show, ally = false }: { u: UnitView; show: boolean; ally?: boolean }) {
  const [plate, animate] = useAnimate()
  const reducedMotion = useReducedMotion()
  const hit = presentation((s) => (s.lastHitUnit?.ref === u.ref ? s.lastHitUnit.ts : null))
  useEffect(() => {
    if (reducedMotion || !hit || Date.now() - hit > 500) return
    void animate(plate.current, { x: [0, -5, 4, -2, 0], rotate: [0, -1, 1, 0, 0] }, { duration: 0.18, ease: 'easeOut' })
  }, [hit, plate, animate, reducedMotion])
  const hp = presentation((s) => getDisplayHp(u, s.unitHpOverride))
  const mp = presentation((s) => s.unitMpOverride[u.ref] ?? u.mp)
  const max = u.hpMax ?? u.maxHp ?? hp ?? 1
  const ratio = Math.max(0, Math.min(1, (hp ?? 0) / Math.max(1, max)))
  const fill = { transform: `scaleX(${ratio})` }
  const status = statusText(u)
  return (
    <motion.div ref={plate} className="unit">
      {u.cls && <img draggable={false} alt="" src={classIconUrl(u.cls)} />}
      <div>
        <b title={zh(u.name)}>
          {zh(u.name)} {u.dead ? '· 退场' : ''}
        </b>
        {show && hp != null ? (
          <>
            <span>
              {' '}
              生命 {hp}/{max}
            </span>
            <div className="hp" aria-hidden="true">
              <i style={fill} />
              <i style={fill} />
            </div>
          </>
        ) : (
          <small> · 生命未知</small>
        )}
        {ally && (
          <small>
            魔力 {mp}/{u.mpMax ?? u.maxMp}
            {u.extraMp ? ' +' + u.extraMp : ''} · 护甲 {u.ac ?? 0}
            {u.dr ? ' · 减伤 ' + u.dr : ''}
            {u.keys != null ? ' · 秘钥 ' + u.keys : ''}
          </small>
        )}
        {status && <small className="status">{status}</small>}
      </div>
    </motion.div>
  )
}
function Abilities({ v, b, unit, locked }: { v: GameView; b: BattleView; unit: UnitRole; locked: boolean }) {
  const g = findMyGroup(v)!,
    u = g.units[unit],
    window = b.chain?.window
  const [hoverId, set] = useState<string>()
  const hover = u.abilities?.find((ab) => ab.id === hoverId)
  const turn = currentGroup(b) === g.id
  return (
    <div className="abilities" onMouseLeave={() => set(undefined)}>
      <div className="ability-list">
        {unit === 'u' && (
          <div className="style-summary">
            <small>御主范型</small>
            <strong>{zh(u.arch || '未定范型')}</strong>
            <span>
              战术风格 · {colorLabel(u.style)} ·{' '}
              {u.styleUsed ? '已用' : !u.style || u.style === 'none' ? '不可用' : '可用'}
            </span>
            <small>
              {u.ownActions ? '独立动作 ' + (b.uLeft ?? 0) : '共用动作 ' + (b.actionsLeft ?? 0)} · 秘钥{' '}
              {u.keys ?? 0}
            </small>
          </div>
        )}
        {u.abilities?.map((ab) => {
          const f = abilityFlags(ab)
          const requires = needsOwnCard(u, ab)
          const missing = requires && !hasOwnCardInHand(u, ab, v.cards)
          const manual = !!triggers(ab).length && !u.dead && !b.over && !f.cdLeft && !f.off
          const disabled =
            !choices(v, ab).length ||
            u.dead ||
            b.over ||
            f.passive ||
            !!f.cdLeft ||
            f.off ||
            (!turn && !f.free) ||
            !!(
              window &&
              (!f.free || window.priorityGroup !== g.id || window.usedFree?.[u.ref]?.includes(ab.id))
            ) ||
            !!(!window && (b.chain?.frames.length || b.pending) && !f.free)
          return (
            <span key={ab.id} onMouseEnter={() => set(ab.id)} onMouseLeave={() => set(undefined)}>
              <button
                disabled={locked || missing || (disabled && !manual)}
                className={window && f.free && !disabled ? 'legal' : ''}
                onFocus={() => set(ab.id)}
                onBlur={() => set(undefined)}
                onClick={() => openAbility(v, unit, ab)}
              >
                <span className="ability-tags">
                  {requires && <small className="card-required">{missing ? '需手牌' : '手牌可用'}</small>}
                  {ab.type === 'noble' && <small className="noble">宝具</small>}
                  {f.free && <small>自由</small>}
                  {f.swift && <small>迅捷</small>}
                  {f.passive && <small>被动</small>}
                  {manual && <small>可触发</small>}
                  {f.cdLeft > 0 && <small className="cooldown">冷却 {f.cdLeft}</small>}
                </span>
                {zh(ab.name)}
              </button>
            </span>
          )
        })}
      </div>
      {hover && <AbilityTip ab={hover} />}
    </div>
  )
}
export function BattleOverlay({ v, b, stage }: { v: GameView; b: BattleView; stage: StageAPI | null }) {
  const me = findMyGroup(v)
  const p = b.pending
  const incoming = !!p && p.type !== 'death' && mine(v, targetOf(p))
  const [role, setRole] = useState<UnitRole>(v.role ?? 's')
  const [selected, set] = useState<string[]>([])
  const [color, declare] = useState('r')
  const [rounds, load] = useState<string[]>([])
  const [bleed, setBleed] = useState(false)
  const target = ui((s) => s.selectedTargetRef),
    aim = ui.getState().setSelectedTargetRef
  const flight = presentation((s) => s.flyingCard)
  const resetKey = [b.round, currentGroup(b), p?.n, p?.idx, p?.id, targetOf(p)].join('/')
  function select(ids: string[]) {
    set(ids)
    ui.getState().setSelectedCardId(ids.at(-1) ?? null)
  }
  function switchRole(k: UnitRole) {
    setRole(k)
    select([])
  }
  useEffect(() => {
    select([])
    if (incoming && targetOf(p).endsWith(':s')) setRole('s')
  }, [resetKey, incoming])
  const foes = v.groups.filter((g) => g.id !== me?.id && b.groups.includes(g.id) && g.units)
  const actingGroup = groupName(v, currentGroup(b))
  const myTurn =
    !!me && currentGroup(b) === me.id && !p && !b.chain?.frames.length && !b.chain?.window && !b.over
  // 队友在线时，TA 的角色只能看
  const theirs = v.mate?.role === role
  const u = me?.units[role]
  const hand =
    u?.hand
      ?.map((id) => v.cards[id])
      .filter(Boolean)
      .map((card) => {
        const ab = u.abilities?.find((a) => a.id === card.abilityId)
        return {
          ...card,
          body: card.body ?? ab?.body,
          dmg: card.dmg ?? (['base', 'loc'].includes(card.kind) ? u.dmg : undefined),
        }
      }) ?? []
  const chosen = hand.find((c) => selected.includes(c.id))
  function effectOf(card?: CardView) {
    if (!card || !u || (card.kind !== 'ability' && card.kind !== 'token')) return
    const ab = u.abilities?.find((a) => a.id === card.abilityId)
    if (!ab) return
    const options = choices(v, ab)
    if (!options.length) return
    // A synthetic fallback choice alone does not turn an attack modifier into a spell.
    if (card.cfx && !needsOwnCard(u, ab) && !options.some(({ s }) =>
      (s.card && s.use) || s.parts?.some(p => p.fx?.some(effect => effect.k !== 'attack')),
    ) && !(typeof ab.fx === 'object' && ab.fx?.script && getEngines().SC.get(ab.fx.script)?.use)) return
    return ab
  }
  const chosenEffect = effectOf(chosen)
  const dragging = ui((s) => s.draggingCardId)
  const activeCard = hand.find((c) => c.id === dragging) ?? chosen
  const activeEffect = effectOf(activeCard)
  const living = foes
    .filter((g) => g.alive)
    .flatMap((g) => roles.map((k) => g.units[k]))
    .filter((x) => x && !x.dead)
  const guarded = new Set(foes.filter((g) => g.units.s && !g.units.s.dead).map((g) => g.units.u?.ref))
  const pair = (b.pair as string[][] | undefined)?.find((refs) => u && refs.includes(u.ref))
  const opponent = living.find((foe) => pair?.includes(foe.ref))
  function legalEnemies(card?: CardView, style = false) {
    if (!u || b.over) return []
    return living.filter((foe) => {
      if (role === 's' && guarded.has(foe.ref)) return false
      if (b.duel && b.round <= 1 && b.duel.includes(foe.ref) !== b.duel.includes(u.ref)) return false
      if (!style && opponent && opponent !== foe) return false
      if (foe.role === 'usurper' && (u.duelB === b.id || card?.name === '封印之仪')) return false
      return true
    })
  }
  function preferred(list: UnitView[]) {
    return list.find((x) => x.ref === target) ?? list.find((x) => x.role === 'servant') ?? list[0]
  }
  const legal = legalEnemies(activeCard)
  const styleReady = role === 'u' && u?.style && u.style !== 'none' && !u.styleUsed
  const styleTarget = styleReady ? preferred(legalEnemies(undefined, true)) : undefined
  const validTarget = preferred(legal)
  const targetRef = validTarget?.ref ?? null
  useEffect(() => {
    if (target !== targetRef) aim(targetRef)
  }, [target, targetRef, aim])
  useEffect(() => {
    stage?.setSelectedTarget?.(targetRef)
    return () => stage?.setSelectedTarget?.(null)
  }, [stage, targetRef])
  useEffect(() => {
    return stage?.onActorClick((ref) => {
      if (legal.some((foe) => foe.ref === ref)) aim(ref)
    })
  }, [stage, legal, aim])
  useEffect(() => () => aim(null), [aim])

  function atPointer({ x, y }: Point) {
    const plate = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-foe]')
    if (plate) return plate.dataset.foe
    let nearest: string | undefined
    let distance = 120
    for (const foe of living) {
      const pos = stage?.getActorScreenPos(foe.ref)
      if (!pos?.visible) continue
      const d = Math.hypot(pos.x - x, pos.y - y)
      if (d < distance) {
        nearest = foe.ref
        distance = d
      }
    }
    return nearest
  }
  function dragAim(card: CardView, point: Point) {
    const ref = atPointer(point)
    if (ref && target !== ref && legalEnemies(card).some((x) => x.ref === ref)) aim(ref)
  }
  const r = incoming && me ? response(v, p, role, selected) : undefined
  const independent = role === 'u' && u?.ownActions
  const remaining = independent ? b.uLeft : b.actionsLeft
  const shared = me?.units.s.dead ? me.units.u : me?.units.s
  const capacity = independent ? Number(u.ownActions) : shared?.actions
  const pipCount = Math.max(remaining ?? 0, capacity ?? 0)
  const canAttack = myTurn && !theirs && !!u && !u.dead && remaining !== 0
  const other: UnitRole = role === 's' ? 'u' : 's'
  const otherUnit = me?.units[other]
  const plain = (card?: CardView) => !!card && ['base', 'loc'].includes(card.kind)
  // 能随攻击打掉的子弹；通用和失落子弹可以顶替，但要有对应的能力
  function bullets(card?: CardView) {
    const ammo: Record<string, number> = u?.ammo ?? {}
    const spare = (ammo['通用子弹'] ?? 0) + (ammo['失落子弹'] ?? 0)
    return Object.entries({ 燧发枪子弹: '燧发枪', 缎带弹: '缎带之网' })
      .filter(
        ([name, ability]) =>
          (ammo[name] || (spare && u?.abilities?.some((x) => x.name === ability))) &&
          (name !== '燧发枪子弹' || !card || plain(card)),
      )
      .map(([name]) => ({ name, left: ammo[name] ? '剩 ' + ammo[name] : '用通用子弹' }))
  }
  const canBleed = !!u && !!getEngines().Gm!.flag(u, 'hpPay')
  function selectedAmmo(card: CardView) {
    return bullets(card).map((x) => x.name).filter((name) => rounds.includes(name))
  }
  const payWithHp = (card: CardView) => bleed && canBleed && plain(card)
  const previewAmmo = activeCard ? selectedAmmo(activeCard) : []
  const previewBleed = !!activeCard && payWithHp(activeCard)
  const needsMp = (activeCard || !styleReady) && !previewBleed && !previewAmmo.includes('燧发枪子弹')
  // 只提示不拦：有的能力可以用别的东西代付魔力
  const short =
    !me || !u || u.dead
      ? ''
      : v.round <= me.noCardsUntil
        ? '逃离后还不能用牌'
        : needsMp && (u.mp ?? 0) + (u.extraMp ?? 0) < 1
          ? roleName(role) + ((u.mpMax ?? u.maxMp) === 0 ? '魔力上限是 0' : '魔力用完了') + '，出牌要 1 点'
          : ''
  function aimTarget() {
    if (!targetRef) return
    const pos = stage?.getActorScreenPos(targetRef)
    if (pos?.visible) return pos
    const rect = document.querySelector('.enemies [aria-pressed="true"]')?.getBoundingClientRect()
    if (rect) return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }
  function selectCard(c: CardView) {
    select(r ? toggle(selected, c.id) : selected.includes(c.id) ? [] : [c.id])
  }
  function endTurn() {
    if (myTurn) void send({ type: 'endTurn' })
  }
  function basicAllowed(c: CardView) {
    return canAttack && !!validTarget && !!c.color && !['none', 'unknown'].includes(c.color) &&
      !c.frozen && !c.shield && !c.lock && !c.payOnly && !/冻结|护盾/.test(c.st ?? '')
  }
  function canUse(c: CardView) {
    const ab = effectOf(c)
    if (!ab || !u || u.dead || b.over || r || theirs) return false
    const f = abilityFlags(ab)
    const win = b.chain?.window
    return !f.cdLeft && !f.off && (myTurn || (f.free && (!win ||
      (win.priorityGroup === me?.id && !win.usedFree?.[u.ref]?.includes(ab.id)))))
  }
  function play(c: CardView, point?: Point) {
    if (theirs) return
    if (r) {
      if (!r.legal(c)) return
      const ids = [...new Set([...r.cards, c.id])]
      if (ids.length >= r.need(ids)) void r.play(ids)
      else select(ids)
      return
    }
    select([c.id])
    const drop = point && atPointer(point)
    const ab = effectOf(c)
    if (ab) {
      if (!canUse(c)) return
      const enemy = living.find((x) => x.ref === drop)
      if (enemy) aim(enemy.ref)
      void openAbility(v, role, ab)
      return
    }
    attack(c, drop)
  }
  function attack(c: CardView, drop?: string) {
    if (!canAttack) return
    const candidates = legalEnemies(c)
    const enemy = (drop && candidates.find((x) => x.ref === drop)) || preferred(candidates)
    if (!enemy) return
    aim(enemy.ref)
    const ammo = selectedAmmo(c)
    void send({
      type: 'attack',
      unit: role,
      source: 'card',
      card: c.id,
      declared: c.color === 'rainbow' ? color : c.color,
      targets: [enemy.ref],
      ammo: ammo.length ? ammo : undefined,
      hpPay: payWithHp(c) || undefined,
    }).then((ok) => {
      if (!ok) return
      load([])
      setBleed(false)
    })
  }
  useShortcut((e) => {
    const control = e.target instanceof Element && e.target.closest('button, a, summary')
    if (control && (e.key === 'Tab' || (e.key === 'Enter' && !control.matches('.hand-slot')))) return
    if (!me || !u || dragging || b.over) return
    if (/^[1-9]$/.test(e.key)) {
      const card = hand[Number(e.key) - 1]
      if (!card) return
      e.preventDefault()
      if (selected.includes(card.id)) play(card)
      else selectCard(card)
    } else if ((e.key === 'Tab' && !e.shiftKey) || e.key.toLowerCase() === 'q') {
      e.preventDefault()
      switchRole(other)
    } else if (e.key === 'Enter') {
      if (r) {
        e.preventDefault()
        if (r.noOptions) void r.take()
        else if (r.cards.length >= r.need(r.cards)) void r.play()
      } else if (chosen && (myTurn || canUse(chosen))) {
        e.preventDefault()
        play(chosen)
      }
    } else if (e.key.toLowerCase() === 'e' && myTurn) {
      e.preventDefault()
      endTurn()
    }
  })
  return (
    <>
      <div className={me ? 'battle-band' : 'battle-band hosting'} data-picking={selected.length > 0}>
        <div className="ribbon brass-corners">
          第 {b.round} 战斗轮 · <b className="acting-group">{actingGroup}</b> 行动 · {b.damaged ? '已造成' : '尚无'}
          有效伤害
          <span>
            连锁 ·{' '}
            {b.chain?.frames.length
              ? b.chain.frames.length + ' 层'
              : v.chainMode === 'off'
                ? '关闭'
                : '待机'}
          </span>
        </div>
        <div className="enemies">
          {foes.map((g) =>
            roles.map((k) => {
              const foe = g.units[k]
              return (
                foe && (
                  <button
                    key={foe.ref}
                    data-foe={foe.ref}
                    disabled={!legal.includes(foe)}
                    aria-pressed={targetRef === foe.ref}
                    onClick={() => aim(foe.ref)}
                  >
                    <small>
                      {zh(g.name)} · {k === 's' && g.reveal ? g.reveal.trueName : roleName(k)}
                      {!foe.dead && guarded.has(foe.ref) && <span className="guard-tag">护卫中</span>}
                    </small>
                    <Plate u={foe} show={!!v.gm || !!g.reveal || !!foe.revealed} />
                  </button>
                )
              )
            }),
          )}
        </div>
        {me && <FoeCast v={v} b={b} />}
      </div>
      {p && p.type !== 'death' && !flight && (
        <div className="clash panel stack">
          <Clash v={v} p={p} count={r?.need(r.cards)} />
          {r ? <ResponseButtons r={r} /> : <small>等待响应</small>}
        </div>
      )}
      {me && u && (
        <footer className="rail">
          <section className="allies">
            {roles.map((k) => (
              <div className="ally" key={k} data-active={role === k}>
                <span className="role-tag">{roleName(k)}</span>
                <Plate u={me.units[k]} show ally />
                <div className="pile-links">
                  {(['deck', 'discard'] as const).map((kind) => {
                    const label = kind === 'deck' ? '牌堆' : '弃牌堆'
                    const count = me.units[k][kind]?.length ?? me.units[k][kind + 'Count'] ?? 0
                    return (
                      <button
                        key={kind}
                        aria-label={`${roleName(k)}${label}，${count} 张`}
                        onClick={() => ui.getState().setPileView({ unit: k, kind })}
                      >
                        {label} {count}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
            <div className="row">
              <RoleSwitch role={role} onChange={switchRole} />
              {theirs && <span className="badge">{v.mate!.name} 在操作</span>}
              <button onClick={() => ui.getState().setUnitPanel(role)}>状态</button>
              <button onClick={() => ui.getState().setKeyModalOpen(true)}>秘钥</button>
            </div>
          </section>
          <section className="hand-area">
            <HandFan
              cards={hand}
              selected={selected}
              legal={theirs ? () => false : r?.legal ?? ((card) => effectOf(card) ? canUse(card) : canAttack && legalEnemies(card).length > 0)}
              onAim={canAttack ? dragAim : undefined}
              aimTarget={canAttack && targetRef ? aimTarget : undefined}
              dropHint={
                r && activeCard && r.legal(activeCard)
                  ? '释放打出响应'
                  : activeCard && activeEffect && canUse(activeCard)
                    ? '释放发动【' + zh(activeCard.name) + '】'
                  : canAttack && targetRef
                    ? '释放攻击 · ' + unitName(v, targetRef)
                    : undefined
              }
              onSelect={selectCard}
              onClearSelect={() => select([])}
              onCardPlay={play}
            />
            {myTurn && !theirs && !activeEffect && (activeCard || styleReady) && (
              <AttackPreview
                v={v}
                b={b}
                u={u}
                card={activeCard}
                target={activeCard ? validTarget : styleTarget}
                styleMode={!activeCard}
                ammo={previewAmmo}
                bleed={previewBleed}
                declaredColor={color}
              />
            )}
            <div className="row hand-actions">
              {otherUnit && !otherUnit.dead && !!otherUnit.hand?.length && (
                <button className="other-hand" onClick={() => switchRole(other)}>
                  换{roleName(other)}手牌 · {otherUnit.hand.length}
                </button>
              )}
              {theirs && !r ? null : chosen && chosenEffect && !r && (myTurn || canUse(chosen)) ? (
                <>
                  <button className="primary card-activate" disabled={!canUse(chosen)} onClick={() => play(chosen)}>
                    发动【{zh(chosen.name)}】
                  </button>
                  {basicAllowed(chosen) && (
                    <>
                      {chosen.color === 'rainbow' && (
                        <div className="choice-group" role="group" aria-label="普通攻击颜色">
                          {['r', 'g', 'b'].map((c) => (
                            <button type="button" key={c} className={"choice-btn color-chip color-" + c}
                              aria-pressed={color === c} onClick={() => declare(c)}>
                              {colorLabel(c)}
                            </button>
                          ))}
                        </div>
                      )}
                      <button className="card-basic" onClick={() => attack(chosen)}>仅作普通攻击</button>
                    </>
                  )}
                </>
              ) : myTurn ? (
                <>
                  {short && <small className="short">{short}</small>}
                  {!activeCard && !styleReady && (
                    <small>{validTarget ? unitName(v, validTarget.ref) : '暂无可攻击目标'}</small>
                  )}
                  {(chosen?.color === 'rainbow' || u.style === 'rainbow') && (
                    <div className="choice-group" role="group" aria-label="宣言颜色">
                      {['r', 'g', 'b'].map((c) => (
                        <button type="button" key={c} className={"choice-btn color-chip color-" + c}
                          aria-pressed={color === c} onClick={() => declare(c)}>
                          {colorLabel(c)}
                        </button>
                      ))}
                    </div>
                  )}
                  {bullets(chosen).map(({ name, left }) => (
                    <button
                      key={name}
                      aria-pressed={rounds.includes(name)}
                      onClick={() => load(toggle(rounds, name))}
                    >
                      {name} · {left}
                    </button>
                  ))}
                  {canBleed && (!chosen || plain(chosen)) && (
                    <button aria-pressed={bleed} onClick={() => setBleed(!bleed)}>
                      用生命付魔力 · 1 换 3
                    </button>
                  )}
                  <span className="pips" aria-hidden="true">
                    {Array.from({ length: pipCount }, (_, i) => (
                      <i key={i} className={i < (remaining ?? 0) ? 'lit' : ''} />
                    ))}
                  </span>
                  <button
                    disabled={!chosen || !validTarget || u.dead || remaining === 0}
                    onClick={() => chosen && play(chosen)}
                  >
                    攻击 · 余 {remaining ?? 0} 动作
                  </button>
                  {styleReady && (
                    <button
                      disabled={u.dead || !styleTarget}
                      onClick={() =>
                        styleTarget &&
                        send({
                          type: 'attack',
                          source: 'style',
                          unit: 'u',
                          targets: [styleTarget.ref],
                          declared: color,
                        })
                      }
                    >
                      战术风格
                    </button>
                  )}
                </>
              ) : (
                <small>{incoming ? '选择手牌响应' : b.over ? '战斗结束' : '等待行动'}</small>
              )}
            </div>
          </section>
          <section className="commands">
            <Abilities v={v} b={b} unit={role} locked={theirs} />
            <button
              className={myTurn && remaining === 0 ? 'seal ready-end' : 'seal'}
              disabled={!myTurn}
              onClick={endTurn}
            >
              结束
              <br />
              行动
            </button>
          </section>
        </footer>
      )}
    </>
  )
}
