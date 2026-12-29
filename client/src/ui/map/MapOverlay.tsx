import { useEffect, useMemo, useRef, useState } from 'react'
import { zh } from '../common/labels'
import type { GameView, GroupView, StageAPI } from '../../protocol/types'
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
import { openAbility } from '../modals/AbilityUseModal'

type Way = { kind: 'move'; mode: 'adj' | 'chain' | 'free'; to: string; via: string }
type Plan =
  | Way
  | { kind: 'scout'; target: string; extra?: string }
  | { kind: 'pass' }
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
function Encounter({ v, g }: { v: GameView; g: GroupView }) {
  const [targets, set] = useState<string[]>(g.encounter?.forced ?? [])
  const [to, destination] = useState('')
  const encounter = g.encounter
  if (v.phase === 'answer' && v.pursuit?.status === 'await')
    return (
      <>
        <b>选择追击地点</b>
        {v.pursueWays?.map(({ to }) => (
          <button key={to} onClick={() => send({ type: 'pursue', to })}>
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
            <select aria-label="撤离地点" onChange={(e) => destination(e.target.value)}>
              {f.dests.map((id: string) => (
                <option key={id}>{id}</option>
              ))}
            </select>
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
      <div>
        <h3>备战简报 · {battle?.loc ?? g.loc}</h3>
        <small>
          {battle ? '参战组 · ' + battle.groups.map((id) => groupName(v, id)).join('、') : '本组未参战'}
        </small>
      </div>
      <div className="brief-units">
        {roles.map((k) => {
          const u = g.units[k]
          return (
            <div key={k}>
              <b>
                {roleName(k)} · {zh(u.name)}
              </b>
              {u.dead ? (
                '已退场'
              ) : (
                <span>
                  生命 {u.hp}/{u.hpMax ?? u.maxHp}　魔力 {u.mp}/{u.mpMax ?? u.maxMp}　手牌{' '}
                  {u.hand?.length ?? u.handCount ?? 0}
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
export function MapOverlay({ v, stage }: { v: GameView; stage: StageAPI | null }) {
  const me = findMyGroup(v)
  const preparing = v.phase === 'preparation'
  const [plan, choose] = useState<Plan>()
  const submitting = useRef(false)
  const dock = useRef<HTMLElement>(null)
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
  const active = !!me && v.phase === 'action' && me.alive && !me.engaged && !!me.ap && !me.submitted
  async function submit(p?: Plan) {
    if (!p || submitting.current) return
    submitting.current = true
    const action = p.kind === 'move' ? { kind: p.kind, mode: p.mode, to: p.to } : p
    try {
      await send({ type: 'submit', action })
    } finally {
      submitting.current = false
    }
  }
  function dockAction(next: Exclude<Plan, { kind: 'scout' }>) {
    const selected =
      next.kind === 'move'
        ? plan?.kind === 'move' && plan.mode === next.mode && plan.to === next.to
        : next.kind === 'akasha'
          ? plan?.kind === 'akasha' && plan.op === next.op
          : plan?.kind === 'pass'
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
  useEffect(() => {
    function dismiss(e: PointerEvent) {
      dock.current?.querySelectorAll<HTMLDetailsElement>('.map-skills[open]').forEach((menu) => {
        if (!menu.contains(e.target as Node)) menu.open = false
      })
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [])
  useEffect(() => {
    if (!stage) return
    stage.syncMap(getEngines().Gm!.mapFor(v), v, {
      move: active ? ways.map((x) => x.to) : [],
      scout: active && plan?.kind === 'scout' ? scout.main : [],
      current: me?.loc,
      akasha: v.akasha?.loc,
    })
  }, [stage, v, ways, active, me, scout, plan?.kind])
  useEffect(() => {
    if (!stage || !active) return
    return stage.onNodeClick((node) => {
      const way = ways.find((x) => x.to === node)
      const canScout = scout.main.includes(node)
      if (
        (plan?.kind === 'move' &&
          plan.to === node &&
          ways.some((x) => x.to === node && x.mode === plan.mode)) ||
        (plan?.kind === 'scout' && plan.target === node && canScout)
      ) {
        void submit(plan)
        return
      }
      choose(canScout && (!way || plan?.kind === 'scout') ? { kind: 'scout', target: node } : way)
    })
  }, [stage, active, ways, scout, plan])
  if (!me) return null
  const a = v.akasha
  const label =
    plan?.kind === 'move'
      ? plan.via + '至' + plan.to
      : plan?.kind === 'scout'
        ? '侦查' + plan.target
        : plan?.kind === 'pass'
          ? '休整 · 放弃本次行动'
          : plan?.kind === 'akasha'
            ? { channel: '输魔', carry: '携带', place: '放置' }[plan.op]
            : '选择地点或行动'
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
            </p>
          ))
        ) : (
          <p>暂无情报</p>
        )}
      </details>
      <section className="map-dock panel" ref={dock}>
        {!preparing && (
          <small className="map-hint">
            滚轮缩放 · 拖动平移 · 双击地点直达 · Space 聚焦己方 · Enter 确认
          </small>
        )}
        {active && (plan?.kind === 'move' || plan?.kind === 'scout') && (
          <div className="plan-chip" role="status">
            <strong>{label}</strong>再次点击该地点或按下方确认
          </div>
        )}
        <div className="row">
          {preparing ? (
            <Briefing v={v} g={me} />
          ) : (
            <>
              <h3>{me.loc}</h3>
              <span>行动点 {me.ap ?? 0}</span>
              <div className="pips">
                {Array.from({ length: me.maxAp ?? me.apMax ?? me.ap ?? 0 }, (_, i) => (
                  <i key={i} className={i < (me.ap ?? 0) ? 'lit' : ''} />
                ))}
              </div>
              {a?.loc && (
                <small>
                  阿克夏 · {a.loc} {a.progress}/{a.need}
                </small>
              )}
              <span className="spacer" />
            </>
          )}
          {roles.map((k) => (
            <details className="map-skills" key={k}>
              <summary>{k === 's' ? '幻身' : '篡者'}能力</summary>
              <div className="panel stack">
                {!me.units[k].abilities?.length && <small>暂无能力</small>}
                {me.units[k].abilities?.map((ab) => (
                  <button
                    key={ab.id}
                    disabled={abilityFlags(ab).off || abilityFlags(ab).passive || !!ab.cdLeft}
                    title={zh(ab.body)}
                    onClick={(e) => {
                      e.currentTarget.closest('details')?.removeAttribute('open')
                      openAbility(v, k, ab)
                    }}
                  >
                    {zh(ab.name)}
                  </button>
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
        {!preparing && (
          <div className="row plan">
            {active ? (
              <>
                {ways.map((w) => (
                  <button key={w.mode + w.to} {...dockAction(w)}>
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
                    <select
                      aria-label="侦查目标"
                      value={plan.target}
                      onChange={(e) => choose({ ...plan, target: e.target.value })}
                    >
                      {scout.main.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                    {!!scout.extra.length && (
                      <select
                        aria-label="额外侦查"
                        value={plan.extra ?? ''}
                        onChange={(e) => choose({ ...plan, extra: e.target.value })}
                      >
                        <option value="">不额外侦查</option>
                        {scout.extra.map((x) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                    )}
                  </>
                )}
                <button {...dockAction({ kind: 'pass' })}>休整</button>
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
                <button disabled={!plan} className="primary" onClick={() => submit(plan)}>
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
      </section>
    </>
  )
}
