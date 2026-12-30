import '../../styles/host.css'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import type { GameView, GroupView, UnitView } from '../../protocol/types'
import { useInteractionStore as ui } from '../../stores/interaction'
import { send } from '../common/Controls'
import { zh } from '../common/labels'
import { classIconUrl, groupName } from '../common/uiHelpers'
import { FlowButtons, GroupTools, MatchTools, Todos, useHostDispatch } from './HostTools'
import { statusOf, waitsOf, type Wait } from './waits'

function Life({ u, label }: { u: UnitView; label: string }) {
  const max = u.hpMax ?? u.maxHp ?? 1
  const ratio = Math.max(0, Math.min(1, (u.hp ?? 0) / Math.max(1, max)))
  return (
    <span className="host-life" data-dead={u.dead || undefined}>
      <span>{label}</span>
      <i><i style={{ transform: `scaleX(${ratio})` }} /></i>
      <span>{u.dead ? '阵亡' : `${u.hp}/${max}`}</span>
      <span className="mana">{u.dead ? '' : `魔 ${u.mp ?? 0}`}</span>
    </span>
  )
}

function GroupRow({ v, g, wait, on, select }: {
  v: GameView; g: GroupView; wait?: Wait; on: boolean; select: () => void
}) {
  const players: { name: string }[] = v.players?.[g.id] ?? []
  // 一个人控两个角色时名字会来两遍
  const who = [...new Set(players.map((p) => p.name))].join('、') || '电脑'
  const status = wait ? '等待' : statusOf(v, g)
  return (
    <button className="host-group" aria-pressed={on} data-wait={!!wait || undefined} data-out={!g.alive || undefined}
      title={wait ? '正在等：' + wait.what : g.submitted?.desc ? '已提交：' + zh(g.submitted.desc) : undefined} onClick={select}>
      <span className="host-group-head">
        {g.units.s.cls && <img alt="" src={classIconUrl(g.units.s.cls)} />}
        <b>{zh(g.name)}</b>
        <span className="who">{who}</span>
        {status && <em>{status}</em>}
      </span>
      <Life u={g.units.s} label="从者" />
      <Life u={g.units.u} label="御主" />
      <span className="host-group-foot">
        <span>{g.loc ?? '未落点'}</span>
        <span>行动点 {g.ap ?? 0}/{g.apMax ?? g.maxAp ?? 4}</span>
      </span>
    </button>
  )
}

export function HostDesk({ v }: { v: GameView }) {
  const [tab, setTab] = useState<'group' | 'match'>('group')
  const panel = useRef<HTMLElement>(null)
  const { busy, perform } = useHostDispatch(send)
  const picked = ui((s) => s.hostGroup)
  const waits = waitsOf(v)
  const group = v.groups.find((g) => g.id === picked) ?? v.groups[0]
  useLayoutEffect(() => {
    document.documentElement.dataset.host = ''
    return () => { delete document.documentElement.dataset.host }
  }, [])
  const select = (id: string) => {
    ui.getState().setHostGroup(id)
    setTab('group')
  }
  const responding = v.battles.some((b) => !b.over && b.pending?.type === 'respond') ||
    v.strikes?.some((s) => !s.over && s.pending?.type === 'respond')
  const props = { v, dispatch: perform }
  return (
    <>
      <section className="host-head" aria-label="主持台">
        <p role="status">
          {waits.length ? waits.map((w, i) => (
            <Fragment key={w.what}>
              {i > 0 && <i>，</i>}
              {w.groups.length ? <>{i === 0 && '正在等 '}{w.groups.map((id) => (
                <button key={id} onClick={() => select(id)}>{groupName(v, id)}</button>
              ))}{w.what}</> : <>{i === 0 && '等你'}{w.what}</>}
            </Fragment>
          )) : v.phase === 'over' ? '对局已结束' : '没有人需要操作'}
        </p>
        <fieldset disabled={busy}>
          {(!!v.asks?.length || responding) && <button className="primary" onClick={() => {
            panel.current?.scrollTo(0, 0)
            panel.current?.querySelector<HTMLElement>('.host-todo button')?.focus()
          }}>替他选</button>}
          <FlowButtons {...props} />
        </fieldset>
      </section>
      <nav className="host-roster" aria-label="所有小组">
        {v.groups.map((g) => (
          <GroupRow key={g.id} v={v} g={g} on={g.id === group?.id} select={() => select(g.id)}
            wait={waits.find((w) => w.groups.includes(g.id))} />
        ))}
      </nav>
      <aside className="host-panel" ref={panel} aria-label="主持工具">
        <fieldset disabled={busy}>
          <Todos {...props} />
          <div className="segments host-tabs">
            <button aria-pressed={tab === 'group'} onClick={() => setTab('group')}>{zh(group?.name) || '小组'}</button>
            <button aria-pressed={tab === 'match'} onClick={() => setTab('match')}>整场对局</button>
          </div>
          {tab === 'group' && group
            ? <GroupTools key={group.id} group={group.id} {...props} /> : <MatchTools {...props} />}
        </fieldset>
      </aside>
    </>
  )
}
