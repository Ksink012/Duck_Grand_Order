import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { zh } from '../common/labels'
import type { AbilityView, GameView, GroupView, StageAPI } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { useInteractionStore as interaction } from '../../stores/interaction'
import {
  abilityFlags,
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
  | { kind: 'destroy' }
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
function Encounter({ v, g }: { v: GameView; g: GroupView }) {
  const [targets, set] = useState<string[]>(g.encounter?.forced ?? [])
  const [to, destination] = useState('')
  const encounter = g.encounter
  if (v.phase === 'answer' && v.pursuit?.status === 'await')
    return (
      <>
        <b>选择追击地点</b>
        {v.pursueWays?.map(({ to, card }) => (
          <button key={to} onClick={() => send({ type: 'pursue', to })}>
            {card ? '地点牌 · ' : ''}
            {to}
          </button>
        ))}
        <button onClick={() => send({ type: 'pursue', skip: true })}>放弃追击</button>
      </>
    )
  if (v.phase === 'answer' && v.pursuit?.status === 'declare')
    return (
      <>
        <b>追击宣战</b>
        {v.pursuit.others.map((id: string) => (
          <button key={id} aria-pressed={targets.includes(id)} onClick={() => set(toggle(targets, id))}>
            {groupName(v, id)}
          </button>
        ))}
        <button onClick={() => send({ type: 'pursue', targets })}>
          {targets.length ? '确认宣战' : '避战'}
        </button>
      </>
    )
  if (v.phase === 'encounter' && encounter && !encounter.decided)
    return (
      <>
        <b>遭遇 · 选择宣战组</b>
        {encounter.others.map((id) => (
          <button
            key={id}
            aria-pressed={targets.includes(id)}
            disabled={encounter.forced?.includes(id)}
            onClick={() => set(toggle(targets, id))}
          >
            {groupName(v, id)}
          </button>
        ))}
        <button className="primary" onClick={() => send({ type: 'declare', targets })}>
          {targets.length ? '确认宣战' : '避战'}
        </button>
      </>
    )
  if (v.phase === 'answer' && v.decls.some((d) => d.to === g.id && (!d.status || d.status === 'await'))) {
    const f = getEngines().Gm!.canFlee(v, g)
    return (
      <>
        <b>遭到宣战</b>
        <button className="primary" onClick={() => send({ type: 'answer', choice: 'fight' })}>
          迎战
        </button>
        {f.ok ? (
          <>
            <div className="choice-group" role="group" aria-label="撤离地点">
              {(f.dests as string[]).map((id) => (
                <button type="button" key={id} className="choice-btn"
                  aria-pressed={(to || f.dests[0]) === id} onClick={() => destination(id)}>
                  {id}
                </button>
              ))}
            </div>
            <button onClick={() => send({ type: 'answer', choice: 'flee', to: to || f.dests[0] })}>
              逃离
            </button>
          </>
        ) : (
          <small>{f.why}</small>
        )}
      </>
    )
  }
  return <span>{phaseLabel(v.phase)} · 等待其他组</span>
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
        : mine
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
  const knownHere = known.filter((x) => x.at === me?.loc).map((x) => groupName(v, x.id))
  const cap = me?.sh?.cap ?? 2
  const used = me?.sh?.used ?? mine.length
  const removable = used >= cap ? mine.filter((x) => !me?.shKeep?.includes(x)) : []
  const materials = useMemo(() => (me?.loc ? buildCards(v, me) : []), [v, me])
  const noBuild = !me
    ? ''
    : mine.includes(me.loc!)
      ? '这里已有你的据点'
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
  const [tip, setTip] = useState<{ ab: AbilityView; style: CSSProperties }>()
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
  function showTip(ab: AbilityView, el: HTMLElement) {
    const box = el.closest('.panel')!.getBoundingClientRect()
    const bottom = Math.max(8, innerHeight - box.bottom)
    setTip({
      ab,
      style:
        box.left > 390
          ? { right: innerWidth - box.left + 10, bottom }
          : innerWidth - box.right > 390
            ? { left: box.right + 10, right: 'auto', bottom }
            : { left: 12, bottom: innerHeight - box.top + 8 },
    })
  }
  function ready() {
    if (preparing && me && !me.ready) void send({ type: 'ready' })
  }
  useShortcut((e) => {
    if (e.key === 'Escape' && plan) {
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
    function dismiss(e: PointerEvent) {
      dock.current?.querySelectorAll<HTMLDetailsElement>('.map-skills[open]').forEach((menu) => {
        if (menu.contains(e.target as Node)) return
        menu.open = false
        setTip(undefined)
      })
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [])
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
  const a = v.akasha
  const servant = me.units.s
  const spiritsHere = me.loc ? (v.spirits?.[me.loc] ?? 0) : 0
  const spiritList = Object.entries(v.spirits ?? {}).filter(([, n]) => n > 0)
  const absorbNeed = getEngines().Gm!.flag(servant, 'absorb1')
    ? 1
    : servant.abilities?.some((x) => x.name === '兽之权能')
      ? 2
      : 3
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
              ? '在' + me.loc + '建据点'
              : plan?.kind === 'destroy'
                ? '拆掉' + me.loc + '的据点'
                : plan?.kind === 'absorb'
                  ? '吸收残灵 ' + (me.absorb ?? 0) + '/' + absorbNeed + (spiritsHere > 0 ? '（残灵×' + spiritsHere + '）' : '（无残灵）')
                  : '选择地点或行动'
  const hint =
    plan?.kind === 'absorb'
      ? spiritsHere > 0
        ? '在原地连做 ' + absorbNeed + ' 个行动点就完成（吸完残灵消失），被宣战或离开会打断。再点一次确认'
        : '当前地点没有残灵（仅从者阵亡或地图开局配置时出现）'
      : plan?.kind === 'build'
      ? (plan.remove ? '据点满了，会拆掉' + plan.remove + '的 · ' : '') +
        '打出「' +
        (v.cards[plan.card]?.name ?? me.loc) +
        '」，再点一次确认'
      : plan?.kind === 'destroy'
        ? knownHere.length
          ? '已知有 ' + knownHere.join('、') + ' 的据点，再点一次确认'
          : '还没侦查到这里有别组的据点，可能白拆'
        : plan?.kind === 'move' && !plan.to
          ? noBuild
            ? '除了当前地点都能去'
            : '点别处就过去，点当前地点是建据点'
          : '再次点击该地点或按下方确认'
  return (
    <>
      <details className="intel panel">
        <summary>侦查情报 · {me.intel?.length ?? 0}</summary>
        {me.intel?.length ? (
          [...me.intel].reverse().map((i, n) => (
            <p key={n}>
              <b>
                第{i.r}回合 · {i.loc}
              </b>
              <br />
              {i.text ||
                i.units
                  ?.map((u: { name: string; action: string }) => zh(u.name) + ' ' + zh(u.action))
                  .join('、') ||
                '未发现其他组'}
              {!i.text && (
                <>
                  <br />
                  {i.strongholds?.length
                    ? '据点：' + i.strongholds.map((x: { name: string }) => zh(x.name)).join('、')
                    : '没有别组的据点'}
                </>
              )}
            </p>
          ))
        ) : (
          <p>暂无情报</p>
        )}
      </details>
      <section className="map-dock panel brass-corners" ref={dock}>
        {!preparing && (
          <small className="map-hint">
            滚轮缩放 · 拖动平移 · 双击地点直达 · Space 聚焦己方 · Enter 确认
          </small>
        )}
        {active && plan && ['move', 'scout', 'build', 'destroy', 'absorb'].includes(plan.kind) && (
          <div className="plan-chip" role="status">
            <strong>{label}</strong>
            {hint}
          </div>
        )}
        <div className="row map-resources">
          {preparing ? (
            <Briefing v={v} g={me} />
          ) : (
            <>
              <h3>{me.loc}</h3>
              <span>行动点 {me.ap ?? 0}</span>
              <div className="pips" aria-hidden="true">
                {Array.from({ length: me.maxAp ?? me.apMax ?? me.ap ?? 0 }, (_, i) => (
                  <i key={i} className={i < (me.ap ?? 0) ? 'lit' : ''} />
                ))}
              </div>
              <span className="sh-count">
                据点 {used}/{cap}
                {!!mine.length && ' · ' + mine.join('、')}
              </span>
              {a?.loc && (
                <small>
                  阿克夏 · {a.loc} {a.progress}/{a.need}
                </small>
              )}
              {spiritList.length > 0 && (
                <small className="map-spirits">
                  残灵 · {spiritList.map(([loc, n]) => loc + (n > 1 ? '×' + n : '')).join('、')}
                </small>
              )}
              <span className="spacer" />
            </>
          )}
          {roles.map((k) => (
            <details className="map-skills" key={k}>
              <summary>{k === 's' ? '幻身' : '御主'}能力</summary>
              <div className="panel stack" onMouseLeave={() => setTip(undefined)}>
                {!me.units[k].abilities?.length && <small>暂无能力</small>}
                {me.units[k].abilities?.map((ab) => (
                  // 不能点的能力也要能看说明，所以悬停挂在外层
                  <span
                    key={ab.id}
                    className={'skill' + (tip?.ab.id === ab.id ? ' on' : '')}
                    onMouseEnter={(e) => showTip(ab, e.currentTarget)}
                    onFocus={(e) => showTip(ab, e.currentTarget)}
                    onBlur={() => setTip(undefined)}
                  >
                    <button
                      disabled={
                        abilityFlags(ab).off ||
                        !!ab.cdLeft ||
                        (abilityFlags(ab).passive && !triggers(ab).length)
                      }
                      onClick={(e) => {
                        e.currentTarget.closest('details')?.removeAttribute('open')
                        setTip(undefined)
                        openAbility(v, k, ab)
                      }}
                    >
                      {zh(ab.name)}
                    </button>
                  </span>
                ))}
              </div>
            </details>
          ))}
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
                <button {...dockAction({ kind: 'pass' })}>休整</button>
                {!me.units.u.dead && (
                  <button aria-pressed={plan?.kind === 'build'} disabled={!!noBuild} onClick={build}>
                    建据点{noBuild && '（' + noBuild + '）'}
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
                  onClick={() => (plan?.kind === 'destroy' ? void submit(plan) : choose({ kind: 'destroy' }))}
                >
                  拆据点{!!knownHere.length && ' · ' + knownHere.join('、')}
                </button>
                <button
                  disabled={servant.dead || !!servant.electronic || spiritsHere <= 0}
                  title={
                    servant.dead
                      ? '幻身已退场，不能吸收残灵'
                      : servant.electronic
                        ? '电子体无法吸收残灵'
                        : spiritsHere <= 0
                          ? '当前地点没有残灵（仅从者在此阵亡或地图开局配置时出现）'
                          : '吸完后残灵消失'
                  }
                  {...dockAction({ kind: 'absorb' })}
                >
                  {spiritsHere > 0 ? `吸收残灵 ${me.absorb ?? 0}/${absorbNeed}（×${spiritsHere}）` : '吸收残灵（无残灵）'}
                </button>
                <button
                  disabled={!a?.loc || a.loc !== me.loc || a.carried}
                  {...dockAction({ kind: 'akasha', op: 'channel' })}
                >
                  输魔（阿克夏）
                </button>
                {(a?.mine || (a?.loc === me.loc && !a?.carried)) && (
                  <button onClick={() => choose({ kind: 'akasha', op: a.mine ? 'place' : 'carry' })}>
                    {a.mine ? '放置' : '携带'}
                  </button>
                )}
                <span className="spacer" />
                <small>{label}</small>
                <button
                  disabled={!plan || (plan.kind === 'move' && !plan.to)}
                  className="primary"
                  onClick={() => submit(plan)}
                >
                  确认提交
                </button>
              </>
            ) : me.submitted && v.phase === 'action' ? (
              <>
                <span>已提交 · {zh(me.submitted.desc)}</span>
                <button onClick={() => send({ type: 'unsubmit' })}>撤回</button>
              </>
            ) : (
              <Encounter v={v} g={me} />
            )}
          </div>
        )}
        {active && !me.units.u.dead && (
          <div className="row loc-cards">
            <small>御主地点牌</small>
            {cards.map((c) => (
              <button
                key={c.name}
                className="paper loc-card"
                disabled={cardsBlocked || c.frozen}
                aria-pressed={plan?.kind === 'move' && plan.card === c.card}
                onMouseEnter={() => point(c.to || undefined)}
                onMouseLeave={() => point(undefined)}
                onClick={() => {
                  if (plan?.kind !== 'move' || plan.card !== c.card) choose(c)
                  else if (plan.to) void submit(plan)
                  else choose(undefined)
                }}
              >
                <b>
                  {zh(c.name)}
                  {c.count > 1 ? ' ×' + c.count : ''}
                </b>
                <small>{c.frozen ? '冻结' : c.any ? '去任意地点' : '直接前往'}</small>
              </button>
            ))}
            {!cards.length && <span>手里没有</span>}
            {!!cards.length && cardsBlocked && <span>逃离后还不能用牌</span>}
          </div>
        )}
      </section>
      {tip && createPortal(<AbilityTip ab={tip.ab} style={tip.style} />, document.body)}
    </>
  )
}
