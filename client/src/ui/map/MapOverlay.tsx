import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { CardFace } from '../battle/CardFace'
import { zh } from '../common/labels'
import type { AbilityView, GameView, GroupView, StageAPI, UnitRole } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { useInteractionStore as interaction } from '../../stores/interaction'
import {
  abilityFlags,
  colorClass,
  findMyBattle,
  findMyGroup,
  groupName,
  phaseLabel,
  roleName,
  roles,
  toggle,
} from '../common/uiHelpers'
import { send } from '../common/Controls'
import { useShortcut } from '../common/useShortcut'
import { openAbility, triggers } from '../modals/AbilityUseModal'
import { AbilityTip } from '../common/AbilityTip'
import { useMapInset } from './useMapInset'
import { IntelBody } from './StepReport'
import { UnitStrip } from './UnitStrip'

type Way = {
  kind: 'move'
  mode: 'adj' | 'chain' | 'free' | 'stronghold' | 'card' | 'anywhere'
  to: string
  via: string
  card?: string
  /** 目的地可以自己挑的地点牌，to 为空表示还没挑 */
  any?: boolean
}
type Plan =
  | Way
  | { kind: 'scout'; target: string; extra?: string }
  | { kind: 'pass' }
  | { kind: 'build'; card: string; remove?: string }
  /** targets 只拆这几组的，不写就是当前地点全部 */
  | { kind: 'destroy'; targets?: string[] }
  | { kind: 'absorb' }
  | { kind: 'akasha'; op: 'channel' | 'place' | 'carry' }
export function routes(v: GameView, g: GroupView, retreat = false) {
  const gm = getEngines().Gm!
  // Opponent snapshots deliberately omit strongholds and abilities. The route engine
  // only needs public map state and the moving group, never hidden field state.
  const map = { mapId: v.mapId, round: v.round, phase: v.phase, cuts: v.cuts, xn: v.xn }
  const loc = g.loc
  const ways: Way[] = []
  if (retreat || !g.adjMoved) {
    const adj: { to: string; via: string }[] = gm.adjMoves(map, loc, g)
    for (const { to, via } of adj)
      ways.push({ kind: 'move', mode: 'adj', to, via: via === '下坠' ? via : '移动' })
    if (!retreat && g.freeMove)
      for (const to of gm.freeMoves(map, loc))
        if (!ways.some((x) => x.to === to)) ways.push({ kind: 'move', mode: 'free', via: '越界', to })
  }
  for (const to of gm.chainMoves(map, loc, g)) ways.push({ kind: 'move', mode: 'chain', via: '锁链', to })
  return ways
}
/** 御主手里能用来移动的地点牌；打出当前地点的那张可以去任意地点 */
function cardRoutes(v: GameView, g: GroupView) {
  const { u, s } = g.units
  if (u.dead) return []
  const seen = new Map<string, Way & { card: string; name: string; count: number; frozen: boolean }>()
  for (const id of [...(u.hand ?? []), ...(s.dead ? [] : (s.hand ?? []).filter((x) => v.cards[x]?.anyLoc))]) {
    const c = v.cards[id]
    if (!c || !getEngines().Gm!.isLoc(c)) continue
    const wild = !!c.anyLoc || c.loc === '*'
    const here = !wild && c.loc === g.loc
    const name = wild ? c.name : String(c.loc)
    const frozen = !!c.frozen || !!c.st?.includes('冻结')
    const old = seen.get(name)
    if (old && (!old.frozen || frozen)) old.count++
    else
      seen.set(name, {
        kind: 'move',
        mode: here ? 'anywhere' : 'card',
        to: wild || here ? '' : name,
        via: '地点牌',
        card: id,
        any: wild || here,
        name,
        frozen,
        count: (old?.count ?? 0) + 1,
      })
  }
  return [...seen.values()]
}
/** 能在当前地点建据点的牌，先用这里的地点牌，万能牌留到最后 */
function buildCards(v: GameView, g: GroupView) {
  const { u, s } = g.units
  if (u.dead) return []
  const rank = (id: string) => {
    const c = v.cards[id]
    if (!c || !getEngines().Gm!.isLoc(c) || c.noBuild || c.frozen || c.st?.includes('冻结')) return 9
    return c.anyLoc || c.loc === '*' ? 2 : c.loc === g.loc ? 0 : g.sh?.any ? 1 : 9
  }
  return [...(u.hand ?? []), ...(s.dead ? [] : (s.hand ?? []).filter((x) => v.cards[x]?.anyLoc))]
    .filter((id) => rank(id) < 9)
    .sort((a, b) => rank(a) - rank(b))
}
function decisionFor(v: GameView, g: GroupView) {
  if (v.phase === 'encounter' && g.encounter && !g.encounter.decided) return 'encounter'
  if (v.phase !== 'answer') return
  if (v.pursuit?.status === 'await') return 'route'
  if (v.pursuit?.status === 'declare') return 'pursuit'
  if (v.decls.some((d) => d.to === g.id && (!d.status || d.status === 'await'))) return 'answer'
}

function Encounter({ v, g, mode }: {
  v: GameView
  g: GroupView
  mode: NonNullable<ReturnType<typeof decisionFor>>
}) {
  const reduced = useReducedMotion()
  const [picked, setPicked] = useState<string[]>([])
  const [to, destination] = useState('')
  const pursuit = mode === 'pursuit'
  const others: string[] = pursuit ? v.pursuit?.others ?? [] : g.encounter?.others ?? []
  const forced = mode === 'encounter' ? g.encounter?.forced ?? [] : []
  const targets = [...forced, ...picked.filter((id) => others.includes(id) && !forced.includes(id))]
  const declare = (ids: string[]) => send({ type: pursuit ? 'pursue' : 'declare', targets: ids })
  const flee = mode === 'answer' ? getEngines().Gm!.canFlee(v, g) : null
  const dests: string[] = flee?.ok ? flee.dests : []
  const dest = dests.includes(to) ? to : dests[0]
  const title = {
    encounter: '同地遭遇 · ' + g.loc,
    answer: '遭到宣战 · 立即应对',
    route: '追击 · 选择路线',
    pursuit: '追击 · 决定宣战',
  }[mode]
  return (
    <motion.section
      className="encounter-card brass-corners"
      aria-label={title}
      initial={reduced ? false : { opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.97, pointerEvents: 'none' }}
      transition={{ duration: reduced ? 0 : 0.18 }}
    >
      <h3>{title}</h3>
      {mode === 'route' ? (
        <>
          <div className="war-options">
            {v.pursueWays?.map(({ to, card }) => (
              <button key={to} onClick={() => send({ type: 'pursue', to })}>
                <small>{card ? '地点牌' : '相邻'}</small> · {to}
              </button>
            ))}
          </div>
          <footer><button onClick={() => send({ type: 'pursue', skip: true })}>放弃追击</button></footer>
        </>
      ) : mode === 'answer' ? (
        <div className="war-answer">
          <div>
            <h4>正面迎战</h4>
            <span>{g.loc}</span>
            <button className="primary" onClick={() => send({ type: 'answer', choice: 'fight' })}>确认迎战</button>
          </div>
          <div>
            <h4>紧急逃离</h4>
            {dest ? (
              <>
                <div className="choice-group" role="group" aria-label="逃离地点">
                  {dests.map((id) => (
                    <button key={id} className="choice-btn" aria-pressed={dest === id} onClick={() => destination(id)}>
                      {id}
                    </button>
                  ))}
                </div>
                <button onClick={() => send({ type: 'answer', choice: 'flee', to: dest })}>确认逃离</button>
              </>
            ) : <small>{flee?.why || '无可用逃离地点'}</small>}
          </div>
        </div>
      ) : (
        <>
          <div className="war-options">
            {others.map((id) => {
              const opponent = v.groups.find((group) => group.id === id)
              return (
                <button
                  key={id}
                  className="war-target"
                  aria-pressed={targets.includes(id)}
                  disabled={forced.includes(id)}
                  onClick={() => setPicked(toggle(picked, id))}
                >
                  <span className="badge">{zh(opponent?.cls || opponent?.units?.s?.cls || '未知职阶')}</span>
                  <b>{groupName(v, id)}</b>
                  {forced.includes(id) && <small>强制</small>}
                  {targets.includes(id) && <em aria-hidden="true">战</em>}
                </button>
              )
            })}
          </div>
          <footer>
            <button disabled={!!forced.length} onClick={() => declare([])}>{pursuit ? '避战' : '暂避交战'}</button>
            <button className="primary" disabled={!targets.length} onClick={() => declare(targets)}>
              {pursuit ? '确认宣战' : '发起宣战（' + targets.length + ' 组）'}
            </button>
          </footer>
        </>
      )}
    </motion.section>
  )
}
function Briefing({ v, g }: { v: GameView; g: GroupView }) {
  const battle = findMyBattle(v)
  return (
    <div className="briefing">
      <h3>备战简报 · {battle?.loc ?? g.loc}</h3>
      <small>
        {battle ? '参战组 · ' + battle.groups.map((id) => groupName(v, id)).join('、') : '本组未参战'}
      </small>
    </div>
  )
}
const absorbNeedOf = (g: GroupView) =>
  getEngines().Gm!.flag(g.units.s, 'absorb1') ? 1 : g.units.s.abilities?.some((x) => x.name === '兽之权能') ? 2 : 3
export function MapOverlay({ v, stage }: { v: GameView; stage: StageAPI | null }) {
  const me = findMyGroup(v)
  const preparing = v.phase === 'preparation'
  const [plan, choose] = useState<Plan>()
  const submitting = useRef(false)
  const dock = useRef<HTMLElement>(null)
  useMapInset(stage, dock)
  const ways = useMemo(() => (me?.loc ? routes(v, me) : []), [v, me])
  const scout: { main: string[]; extra: string[] } = useMemo(
    () =>
      me?.loc
        ? getEngines().Gm!.scoutTargets(
            { mapId: v.mapId, round: v.round, xn: v.xn, cuts: v.cuts },
            me.loc,
            me.scoutRange,
            me,
          )
        : { main: [], extra: [] },
    [me, v],
  )
  const cards = useMemo(() => (me?.loc ? cardRoutes(v, me) : []), [v, me])
  const cardsBlocked = !!me && v.round <= me.noCardsUntil
  const usable = cardsBlocked ? [] : cards.filter((x) => !x.frozen)
  const picking = plan?.kind === 'move' && !!plan.any
  // 据点
  const mine = useMemo(() => me?.strongholds ?? [], [me])
  const homes: Way[] = useMemo(
    () =>
      me?.sh?.back === false
        ? []
        : [...new Set(mine)]
            .filter((to) => to !== me?.loc)
            .map((to) => ({ kind: 'move', mode: 'stronghold', via: '回据点', to })),
    [me, mine],
  )
  const known = useMemo(
    () =>
      Object.keys(me?.known ?? {})
        .map((key) => ({ id: key.slice(0, key.indexOf('@')), at: key.slice(key.indexOf('@') + 1) }))
        .filter((x) => x.id !== me?.id && v.groups.find((g) => g.id === x.id)?.alive !== false),
    [me, v],
  )
  const foesHere = known.filter((x) => x.at === me?.loc).map((x) => x.id)
  const knownHere = foesHere.map((id) => groupName(v, id))
  const cap = me?.sh?.cap ?? 2
  const used = me?.sh?.used ?? mine.length
  const homeText = [...new Set(mine)]
    .map((x) => x + (mine.filter((y) => y === x).length > 1 ? '×' + mine.filter((y) => y === x).length : ''))
    .join('、')
  // 满了要先拆一处，当前地点的排最后
  const removable = used >= cap
    ? [...(me?.sh?.swap ?? new Set(mine.filter((x) => !me?.shKeep?.includes(x))))].sort((x, y) => Number(x === me?.loc) - Number(y === me?.loc))
    : []
  // 当前地点也有自己的据点时，先说清楚拆谁的
  const ownHere = me?.sh?.here ?? 0
  const razing: Array<{ label: string; targets?: string[] }> = ownHere && me
    ? [
        ...(foesHere.length ? [{ label: knownHere.join('、') + '的', targets: foesHere }] : []),
        { label: '自己的', targets: [me.id] },
        { label: '这里全部', targets: undefined },
      ]
    : [{ label: '' }]
  const materials = useMemo(() => (me?.loc ? buildCards(v, me) : []), [v, me])
  const noBuild = !me
    ? ''
    : cardsBlocked
      ? '逃离后还不能用牌'
      : !materials.length
        ? '缺「' + me.loc + '」地点牌'
        : used >= cap && !removable.length
          ? '据点满了'
          : ''
  function build() {
    if (plan?.kind === 'build') return void submit(plan)
    const picked = plan?.kind === 'move' && plan.card && materials.includes(plan.card)
    choose({ kind: 'build', card: picked ? plan.card! : materials[0], remove: removable[0] })
  }
  const elsewhere = useMemo(
    () =>
      getEngines()
        .Gm!.mapFor(v)
        .nodes.map((n: { id: string }) => n.id)
        .filter((id: string) => id !== me?.loc) as string[],
    [v, me?.loc],
  )
  // 指着按钮或地点牌时，地图上同时亮出它通向哪里
  const [pointed, point] = useState<string>()
  const reduced = useReducedMotion()
  const [skills, setSkills] = useState<UnitRole>()
  const [tipId, setTip] = useState<AbilityView['id']>()
  const tip = skills && me?.units[skills].abilities?.find((ab) => ab.id === tipId)
  const [ledger, setLedger] = useState(false)
  // 侦查到的，加上打完、逃离时看见别的组往哪走
  const notes = [
    ...(me?.intel ?? []).map((intel, i) => ({ key: 's' + i, r: intel.r, at: intel.s, intel, trail: undefined })),
    ...(me?.trail ?? []).map((trail, i) => ({ key: 't' + i, r: trail.r, at: trail.how === '逃离' ? 50 : 99, intel: undefined, trail })),
  ].sort((x, y) => y.r - x.r || y.at - x.at)
  function toggleSkills(role?: UnitRole) {
    setSkills(role === skills ? undefined : role)
    setTip(undefined)
  }
  const active = !!me && v.phase === 'action' && me.alive && !me.engaged && !!me.ap && !me.submitted
  async function submit(p?: Plan) {
    if (!p || submitting.current || (p.kind === 'move' && !p.to)) return
    submitting.current = true
    const action = p.kind === 'move' ? { kind: p.kind, mode: p.mode, to: p.to, card: p.card } : p
    try {
      await send({ type: 'submit', action })
    } finally {
      submitting.current = false
    }
  }
  function dockAction(next: Exclude<Plan, { kind: 'scout' }>) {
    const selected =
      next.kind === 'move'
        ? plan?.kind === 'move' && plan.mode === next.mode && plan.to === next.to && plan.card === next.card
        : next.kind === 'akasha'
          ? plan?.kind === 'akasha' && plan.op === next.op
          : plan?.kind === next.kind
    return {
      'aria-pressed': selected,
      onClick: () => {
        if (selected) void submit(next)
        else choose(next)
      },
    }
  }
  function ready() {
    if (preparing && me && !me.ready) void send({ type: 'ready' })
  }
  useShortcut((e) => {
    if (e.key === 'Enter' && e.target instanceof Element && e.target.closest('.map-skills, .intel, .unit-strip, .loc-cards')) return
    if (e.key === 'Escape' && skills) {
      e.preventDefault()
      dock.current?.querySelector<HTMLButtonElement>('.map-skills [aria-expanded="true"]')?.focus()
      toggleSkills()
    } else if (e.key === 'Escape' && ledger) {
      e.preventDefault()
      setLedger(false)
    } else if (e.key === 'Escape' && plan) {
      e.preventDefault()
      choose(undefined)
    } else if (e.key === 'Enter' && active && plan) {
      e.preventDefault()
      void submit(plan)
    } else if (e.key === 'Enter' && preparing && me && !me.ready) {
      e.preventDefault()
      ready()
    }
  })
  // 走到新地点、过了一回合或打出了牌，之前选的就作废
  useEffect(() => {
    choose(undefined)
    point(undefined)
  }, [me?.loc, v.round, me?.units.u.hand?.length])
  // 建、拆据点做完就取消，免得按回车又来一次
  useEffect(() => {
    choose((p) => (p?.kind === 'build' || p?.kind === 'destroy' ? undefined : p))
  }, [me?.ap])
  useEffect(() => {
    if (!skills) return
    function dismiss(e: Event) {
      if (e.target instanceof Element && e.target.closest('.map-skills')) return
      setSkills(undefined)
      setTip(undefined)
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('focusin', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('focusin', dismiss)
    }
  }, [skills])
  useEffect(() => {
    if (!stage) return
    const here = plan?.kind === 'build' || plan?.kind === 'destroy'
    const go = [...ways, ...homes, ...usable].map((x) => x.to).filter(Boolean)
    const move = !active ? [] : picking ? [...elsewhere, ...(noBuild ? [] : [me!.loc!])] : here ? [...go, me!.loc!] : go
    const direct = plan?.kind === 'move' && ['card', 'anywhere', 'stronghold'].includes(plan.mode)
    stage.syncMap(getEngines().Gm!.mapFor(v), v, {
      move,
      jump:
        plan?.kind === 'scout'
          ? []
          : move.filter((to) => !ways.some((x) => x.to === to) || (direct && (picking || plan.to === to))),
      strongholds: { own: mine, foe: known.map((x) => x.at) },
      absorb: me && { loc: me.loc, n: me.absorb ?? 0, need: absorbNeedOf(me) },
      scout: active && plan?.kind === 'scout' ? scout.main : [],
      current: me?.loc,
      akasha: v.akasha?.loc,
      selected: active
        ? (pointed ??
          (plan?.kind === 'move' ? plan.to : plan?.kind === 'scout' ? plan.target : here ? me?.loc : null))
        : null,
      chain: ways
        .filter((x) => x.mode === 'chain')
        .map((x) => x.to)
        .filter((to) =>
          plan?.kind === 'move' && plan.to === to
            ? plan.mode === 'chain'
            : !ways.some((x) => x.to === to && x.mode !== 'chain'),
        ),
    })
  }, [stage, v, ways, homes, cards, active, me, scout, plan, pointed, mine, known, noBuild])
  useEffect(() => {
    if (!stage || !active) return
    return stage.onNodeClick((node) => {
      if (plan?.kind === 'move' && plan.any) {
        if (plan.to === node) void submit(plan)
        else if (node !== me?.loc) choose({ ...plan, to: node })
        else if (!noBuild) build()
        return
      }
      if ((plan?.kind === 'build' || plan?.kind === 'destroy') && node === me?.loc) return void submit(plan)
      const way: Way | undefined = [...ways, ...homes, ...usable].find((x) => x.to === node)
      const canScout = scout.main.includes(node)
      if (
        (plan?.kind === 'move' &&
          plan.to === node &&
          [...ways, ...homes, ...usable].some((x) => x.to === node && x.mode === plan.mode)) ||
        (plan?.kind === 'scout' && plan.target === node && canScout)
      ) {
        void submit(plan)
        return
      }
      choose(canScout && (!way || plan?.kind === 'scout') ? { kind: 'scout', target: node } : way)
    })
  }, [stage, active, ways, homes, cards, scout, plan, noBuild])
  if (!me) return null
  const decision = decisionFor(v, me)
  const ap = me.ap ?? 0
  const maxAp = me.maxAp ?? me.apMax ?? ap
  const a = v.akasha
  const akashaHere = !!a?.mine || (!!a?.loc && a.loc === me.loc)
  const servant = me.units.s
  const spiritsHere = me.loc ? (v.spirits?.[me.loc] ?? 0) : 0
  const spiritList = Object.entries(v.spirits ?? {}).filter(([, n]) => n > 0)
  const absorbNeed = absorbNeedOf(me)
  // 这里会是第几处：据点满了要拆掉的正好也在这里，就不算它
  const nth = plan?.kind === 'build'
    ? mine.filter((x) => x === me.loc).length + (plan.remove === me.loc ? 0 : 1)
    : 0
  const label =
    plan?.kind === 'move'
      ? !plan.card
        ? plan.via + (plan.mode === 'stronghold' ? ' · ' : '至') + plan.to
        : plan.to
          ? '打出地点牌，前往' + plan.to
          : '在地图上点要去的地点'
      : plan?.kind === 'scout'
        ? '侦查' + plan.target
        : plan?.kind === 'pass'
          ? '休整 · 放弃本次行动'
          : plan?.kind === 'akasha'
            ? { channel: '输魔', carry: '携带', place: '放置' }[plan.op]
            : plan?.kind === 'build'
              ? '在' + me.loc + '建' + (nth > 1 ? '第 ' + nth + ' 处' : '') + '据点'
              : plan?.kind === 'destroy'
                ? '拆掉' + (!plan.targets ? '' : plan.targets.includes(me.id) ? '自己' : knownHere.join('、')) + (plan.targets ? '在' : '') + me.loc + '的' + (ownHere && !plan.targets ? '全部' : '') + '据点'
                : plan?.kind === 'absorb'
                  ? '吸收灵基'
                  : '选择地点或行动'
  const hint =
    plan?.kind === 'absorb'
      ? '还要 ' + (absorbNeed - (me.absorb ?? 0)) + ' 个行动点，被宣战或离开会打断。再点一次确认'
      : plan?.kind === 'build'
      ? (plan.remove ? '据点满了，会拆掉' + plan.remove + '的 · ' : '') +
        '打出「' +
        (v.cards[plan.card]?.name ?? me.loc) +
        '」，再点一次确认'
      : plan?.kind === 'destroy'
        ? plan.targets
          ? '再点一次确认'
          : ownHere
            ? '自己的也会一起拆掉，再点一次确认'
            : knownHere.length
              ? '已知有 ' + knownHere.join('、') + ' 的据点，再点一次确认'
              : '还没侦查到这里有别组的据点，可能白拆'
        : plan?.kind === 'move' && !plan.to
          ? noBuild
            ? '除了当前地点都能去'
            : '点别处就过去，点当前地点是建据点'
          : '再次点击该地点或按下方确认'
  return (
    <>
      <div className="intel">
        <button aria-expanded={ledger} onClick={() => setLedger(!ledger)}>
          情报 <b>{notes.length}</b>
        </button>
        <AnimatePresence>
          {ledger && (
            <motion.aside
              className="intel-ledger panel" aria-label="情报"
              initial={reduced ? false : { y: -10, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -10, opacity: 0, pointerEvents: 'none' }}
              transition={{ duration: reduced ? 0 : 0.18 }}
            >
              {!notes.length && <small>暂无情报</small>}
              {notes.map(({ key, intel, trail }) => (
                <article key={key}>
                  {trail ? (
                    <>
                      <header><small>第 {trail.r} 回合 · {trail.how}</small><b>{zh(trail.name)}</b></header>
                      <p className="intel-trail">{trail.from} → <b>{trail.to}</b></p>
                    </>
                  ) : (
                    <>
                      <header><small>第 {intel.r} 回合 · 第 {intel.s} 行动点</small><b>{intel.loc}</b></header>
                      <IntelBody x={intel} />
                    </>
                  )}
                </article>
              ))}
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
      <section className="map-dock panel brass-corners" ref={dock}>
        {!preparing && !decision && (
          <small className="map-hint">
            滚轮缩放 · 拖动平移 · 双击地点直达 · Space 聚焦己方 · Enter 确认
          </small>
        )}
        <AnimatePresence>
          {active && plan && ['move', 'scout', 'build', 'destroy', 'absorb'].includes(plan.kind) && (
            <motion.div
              className="plan-chip" role="status"
              initial={reduced ? false : { y: 6, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 6, opacity: 0 }}
              transition={{ duration: reduced ? 0 : 0.15 }}
            >
              <strong>{label}</strong>
              {hint}
            </motion.div>
          )}
        </AnimatePresence>
        <div className="row map-resources">
          {preparing ? (
            <Briefing v={v} g={me} />
          ) : (
            <>
              <div className="ap-medallion">
                <h3>{me.loc}</h3>
                <span>行动点 <b>{ap}/{maxAp}</b></span>
                <div className="ap-gems" aria-hidden="true">
                  {Array.from({ length: maxAp }, (_, i) => (
                    <i key={i} className={i < ap ? 'lit' : ''} />
                  ))}
                </div>
              </div>
              <span className="sh-count">
                据点 {used}/{cap}
                {!!mine.length && ' · ' + homeText}
              </span>
              {a?.loc && (
                <small>
                  阿克夏 · {a.loc} {a.progress}/{a.need}
                </small>
              )}
              {spiritList.length > 0 && (
                <small className="map-spirits">
                  灵基 · {spiritList.map(([loc, n]) => loc + (n > 1 ? '×' + n : '')).join('、')}
                </small>
              )}
              <span className="spacer" />
            </>
          )}
          <div className="map-skills">
            {roles.map((k) => (
              <button key={k} aria-expanded={skills === k} onClick={() => toggleSkills(k)}>
                {roleName(k)}能力
              </button>
            ))}
            <AnimatePresence>
              {skills && (
                <motion.div
                  key={skills} className="skill-menu panel stack"
                  role="group" aria-label={roleName(skills) + '能力'}
                  initial={reduced ? false : { y: 9, scale: 0.96, opacity: 0 }}
                  animate={{ y: 0, scale: 1, opacity: 1 }}
                  exit={{ y: 6, scale: 0.98, opacity: 0, pointerEvents: 'none' }}
                  transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 480, damping: 34 }}
                >
                  {!me.units[skills].abilities?.length && <small>暂无能力</small>}
                  {me.units[skills].abilities?.map((ab) => {
                    const f = abilityFlags(ab)
                    const disabled = f.off || !!f.cdLeft || (f.passive && !triggers(ab).length)
                    return (
                      <button
                        key={ab.id}
                        aria-disabled={disabled}
                        onMouseEnter={() => setTip(ab.id)}
                        onMouseLeave={(e) => {
                          if (!e.currentTarget.matches(':focus-visible')) setTip(undefined)
                        }}
                        onFocus={() => setTip(ab.id)}
                        onBlur={() => setTip(undefined)}
                        onClick={() => {
                          if (disabled) return
                          toggleSkills()
                          openAbility(v, skills, ab)
                        }}
                      >
                        <b>{zh(ab.name)}</b>
                        {ab.type === 'noble' && <small>宝具</small>}
                        {f.free && <small>自由</small>}
                        {f.swift && <small>迅捷</small>}
                        {f.passive && <small>被动</small>}
                        {f.cdLeft > 0 && <small className="skill-cd">冷却 {f.cdLeft}</small>}
                      </button>
                    )
                  })}
                </motion.div>
              )}
            </AnimatePresence>
            {skills && tip && <AbilityTip ab={tip} />}
          </div>
          <button onClick={() => interaction.getState().setKeyModalOpen(true)}>
            秘钥 · {me.units.u.keys ?? 0}
          </button>
          {preparing && (
            <button className="ready-battle" disabled={me.ready} onClick={ready}>
              {me.ready ? '等待其他组备战' : '进入战斗 · 备战完成'}
            </button>
          )}
        </div>
        <UnitStrip g={me} />
        {!preparing && (
          <div className="row plan">
            {active ? (
              <>
                {[...ways, ...homes].map((w) => (
                  <button
                    key={w.mode + w.to}
                    {...dockAction(w)}
                    onMouseEnter={() => point(w.to)}
                    onMouseLeave={() => point(undefined)}
                  >
                    {w.via} · {w.to}
                  </button>
                ))}
                <button
                  aria-pressed={plan?.kind === 'scout'}
                  disabled={!scout.main.length}
                  onClick={() => choose({ kind: 'scout', target: scout.main[0] })}
                >
                  侦查
                </button>
                {plan?.kind === 'scout' && (
                  <>
                    <div className="choice-group" role="group" aria-label="侦查目标">
                      {scout.main.map((x) => (
                        <button type="button" key={x} className="choice-btn"
                          aria-pressed={plan.target === x} onClick={() => choose({ ...plan, target: x })}>
                          {x}
                        </button>
                      ))}
                    </div>
                    {!!scout.extra.length && (
                      <div className="choice-group" role="group" aria-label="额外侦查">
                        {['', ...scout.extra].map((x) => (
                          <button type="button" key={x} className="choice-btn"
                            aria-pressed={(plan.extra ?? '') === x} onClick={() => choose({ ...plan, extra: x })}>
                            {x || '不额外侦查'}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
                {akashaHere && a && (
                  <>
                    {!a.carried && !a.mine && (
                      <button className="plan-opportunity akasha" {...dockAction({ kind: 'akasha', op: 'channel' })}>
                        输魔（阿克夏）
                      </button>
                    )}
                    {(a.mine || !a.carried) && (
                      <button className="plan-opportunity akasha" {...dockAction({ kind: 'akasha', op: a.mine ? 'place' : 'carry' })}>
                        {a.mine ? '放置' : '携带'}
                      </button>
                    )}
                  </>
                )}
                {spiritsHere > 0 && !servant.dead && !servant.electronic && (
                  <button className="plan-opportunity spirit" {...dockAction({ kind: 'absorb' })}>
                    吸收灵基
                    <span className="absorb-cells" role="img" aria-label={(me.absorb ?? 0) + '/' + absorbNeed}>
                      {Array.from({ length: absorbNeed }, (_, i) => <i key={i} className={i < (me.absorb ?? 0) ? 'lit' : ''} />)}
                    </span>
                  </button>
                )}
                <div className="row plan-secondary">
                  {!me.units.u.dead && (
                    <button aria-pressed={plan?.kind === 'build'} disabled={!!noBuild} title={noBuild || undefined} onClick={build}>
                      建据点
                    </button>
                  )}
                  {plan?.kind === 'build' && plan.remove && (
                    <div className="choice-group" role="group" aria-label="拆掉哪个据点">
                      {removable.map((x) => (
                        <button type="button" key={x} className="choice-btn"
                          aria-pressed={plan.remove === x} onClick={() => choose({ ...plan, remove: x })}>
                          {'拆掉' + x}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    aria-pressed={plan?.kind === 'destroy'}
                    onClick={() => (plan?.kind === 'destroy' ? void submit(plan) : choose({ kind: 'destroy', targets: razing[0].targets }))}
                  >
                    拆据点{!!(knownHere.length || ownHere) && !(plan?.kind === 'destroy' && razing.length > 1) && ' · ' + [...knownHere, ...(ownHere ? ['自己'] : [])].join('、')}
                  </button>
                  {plan?.kind === 'destroy' && razing.length > 1 && (
                    <div className="choice-group" role="group" aria-label="拆谁的据点">
                      {razing.map((x) => (
                        <button type="button" key={x.label} className="choice-btn"
                          aria-pressed={plan.targets?.join() === x.targets?.join()} onClick={() => choose({ kind: 'destroy', targets: x.targets })}>
                          {x.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <button {...dockAction({ kind: 'pass' })}>休整</button>
                </div>
                <span className="spacer" />
                <small>{label}</small>
                <button
                  disabled={!plan || (plan.kind === 'move' && !plan.to)}
                  className="primary plan-confirm"
                  onClick={() => submit(plan)}
                >
                  确认提交
                </button>
              </>
            ) : me.submitted && v.phase === 'action' ? (
              <>
                <span>
                  已提交 · {zh(me.submitted.desc)}
                  {me.submitted.kind === 'scout' && `，第 ${v.step} 行动点结束时出结果`}
                </span>
                <button onClick={() => send({ type: 'unsubmit' })}>撤回</button>
              </>
            ) : (
              <AnimatePresence mode="wait">
                {decision ? (
                  <Encounter key={[decision, me.id, v.round, me.loc].join(':')} mode={decision} v={v} g={me} />
                ) : <span key="waiting">{phaseLabel(v.phase)} · 等待其他组{v.phase === 'battle' && '打完'}</span>}
              </AnimatePresence>
            )}
          </div>
        )}
        <AnimatePresence>
          {active && !me.units.u.dead && (
            <motion.div className="row loc-cards" exit={{ opacity: 0 }} transition={{ duration: reduced ? 0 : 0.14 }}>
              <small>御主地点牌</small>
              <AnimatePresence>
                {cards.map((c) => {
                  const disabled = cardsBlocked || c.frozen
                  const selected = plan?.kind === 'move' && plan.card === c.card
                  return (
                    <motion.button
                      key={c.name}
                      className={'paper engraved loc-card ' + colorClass(v.cards[c.card]?.color)}
                      disabled={disabled}
                      aria-pressed={selected}
                      initial={reduced ? false : { y: 5, opacity: 0 }}
                      animate={{
                        y: !reduced && selected ? -5 : 0,
                        opacity: disabled ? 0.6 : 1,
                      }}
                      exit={{ y: 5, opacity: 0, pointerEvents: 'none' }}
                      whileHover={reduced || disabled ? undefined : { y: -7 }}
                      whileTap={reduced || disabled ? undefined : { y: -1, scale: 0.96 }}
                      transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 31 }}
                      onMouseEnter={() => point(c.to || undefined)}
                      onFocus={() => point(c.to || undefined)}
                      onBlur={() => point(undefined)}
                      onMouseLeave={() => point(undefined)}
                      onClick={() => {
                        if (!selected) choose(c)
                        else if (plan.to) void submit(plan)
                        else choose(undefined)
                      }}
                    >
                      <CardFace
                        name={c.name}
                        kind="loc"
                        color={v.cards[c.card]?.color ?? 'none'}
                        showBody={false}
                        badge={c.count > 1 ? '×' + c.count : undefined}
                        footerNote={c.frozen ? '冻结' : c.any ? '去任意地点' : '直接前往'}
                      />
                    </motion.button>
                  )
                })}
              </AnimatePresence>
              {!cards.length && <span>手里没有</span>}
              {!!cards.length && cardsBlocked && <span>逃离后还不能用牌</span>}
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </>
  )
}
