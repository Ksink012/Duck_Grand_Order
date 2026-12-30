import { useState } from 'react'
import type { AbilityView, GameView, GroupView, UnitRole } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { useInteractionStore as ui, type Claim } from '../../stores/interaction'
import { findMyGroup, kindLabel, roleName, roles, toggle } from '../common/uiHelpers'
import { zh } from '../common/labels'
import { Modal, RoleSwitch, send } from '../common/Controls'

type Reward = { victim: string; r: number; extra?: boolean }
const rewards = (g: GroupView): Reward[] => g.reward ?? []

/** 等着领的东西：击杀奖励、战斗外击杀的地点大奖、灵基吸收后的属性 */
export function claimsOf(v: GameView): Array<{ kind: Claim; text: string }> {
  const g = findMyGroup(v)
  if (!g?.alive || v.phase === 'over') return []
  const list = rewards(g)
  return [
    ...(list.length
      ? [
          {
            kind: 'reward' as const,
            text: '领取击杀奖励 · ' + zh(list[0].victim) + (list.length > 1 ? ' 等 ' + list.length + ' 份' : ''),
          },
        ]
      : []),
    ...(g.prizeOffer ? [{ kind: 'prize' as const, text: '选地点大奖 · ' + g.prizeOffer.loc }] : []),
    ...(g.absorbPick ? [{ kind: 'absorb' as const, text: '灵基吸收完成 · 分配属性' }] : []),
  ]
}
/** blocked：有必须先处理的窗口。它开着时按钮被压在下面点不到，就不显示；收起后点按钮会把它叫回来 */
export function ClaimBar({ v, blocked }: { v: GameView; blocked: boolean }) {
  const list = claimsOf(v)
  const peeking = ui((s) => s.peekBoard)
  if (!list.length || (blocked && !peeking)) return null
  return (
    <div className="claims">
      {list.map(({ kind, text }) => (
        <button key={kind} className="primary" onClick={() => {
          ui.getState().setClaim(kind)
          ui.getState().setPeekBoard(false)
        }}>
          {text}
        </button>
      ))}
    </div>
  )
}

const bonuses = {
  none: ['不选额外奖励', ''],
  cd: ['清除冷却', '最多三项能力，各减 3 回合冷却'],
  reshuffle: ['重洗牌堆', '先把弃牌洗回牌堆，再补手牌'],
  heal: ['回满生命', ''],
  attrs: ['从者属性 +2', '御主是非法参战者才能选'],
}
type Bonus = keyof typeof bonuses
function KillReward({ g, close }: { g: GroupView; close: () => void }) {
  const list = rewards(g)
  const { extra, victim } = list[0]
  const alive = roles.filter((k) => !g.units[k].dead)
  const [unit, setUnit] = useState<UnitRole>(alive[0] ?? 's')
  const [bonus, setBonus] = useState<Bonus>('none')
  const [bonusUnit, setBonusUnit] = useState<UnitRole>(alive[0] ?? 's')
  const [cds, setCds] = useState<string[]>([])
  const [attrs, setAttrs] = useState<Record<string, number>>({})
  const cooling = roles.flatMap((k) =>
    (g.units[k].abilities ?? []).filter((a) => (a.cdLeft ?? 0) >= 3).map((ab) => ({ k, ab })),
  )
  const why: Record<Bonus, string> = {
    none: '',
    cd: cooling.length ? '' : '没有冷却还剩 3 回合以上的能力',
    reshuffle: '',
    heal: '',
    attrs:
      g.units.u.arch !== '非法参战者' ? '御主不是非法参战者' : g.units.s.dead ? '从者已退场' : '',
  }
  const spent = Object.values(attrs).reduce((n, x) => n + x, 0)
  const ok = bonus === 'cd' ? cds.length > 0 : bonus === 'attrs' ? spent === 2 : true
  async function claim() {
    const done = await send({ type: 'killReward', unit, bonus, bonusUnit, cds, attrs })
    if (done && list.length < 2) close()
  }
  return (
    <>
      <p>
        击杀了{zh(victim)}的从者。
        {extra ? '能力效果：额外选一项奖励。' : '指定一名角色回满魔力，并把手牌补到上限。'}
        {list.length > 1 && '还有 ' + (list.length - 1) + ' 份奖励要领。'}
      </p>
      {!extra && (
        <div className="row">
          <b>谁来回满魔力、补手牌</b>
          {roles.map((k) => {
            const u = g.units[k]
            return (
              <button key={k} aria-pressed={unit === k} disabled={u.dead} onClick={() => setUnit(k)}>
                {roleName(k)} · 魔力 {u.mp}/{u.mpMax} · 手牌 {u.hand?.length ?? 0}/{u.handLimit}
              </button>
            )
          })}
        </div>
      )}
      <b>额外奖励，选一项</b>
      <div className="ask-options">
        {(Object.keys(bonuses) as Bonus[]).map((k) => (
          <button key={k} aria-pressed={bonus === k} disabled={!!why[k]} onClick={() => setBonus(k)}>
            {bonuses[k][0]}
            {(why[k] || bonuses[k][1]) && <p>{why[k] || bonuses[k][1]}</p>}
          </button>
        ))}
      </div>
      {bonus === 'cd' && (
        <div className="row">
          {cooling.map(({ k, ab }) => (
            <button
              key={ab.id}
              aria-pressed={cds.includes(ab.id)}
              disabled={cds.length >= 3 && !cds.includes(ab.id)}
              onClick={() => setCds(toggle(cds, ab.id))}
            >
              {roleName(k)} · {zh(ab.name)} · 剩 {ab.cdLeft} 回合
            </button>
          ))}
        </div>
      )}
      {(bonus === 'reshuffle' || bonus === 'heal') && (
        <div className="row">
          <b>用在谁身上</b>
          <RoleSwitch role={bonusUnit} onChange={(k) => !g.units[k].dead && setBonusUnit(k)} />
        </div>
      )}
      {bonus === 'attrs' && <AttrPick g={g} value={attrs} onChange={setAttrs} total={2} each={2} />}
      <div className="row">
        <span className="spacer" />
        <button onClick={close}>稍后再领</button>
        <button className="primary" disabled={!ok} onClick={claim}>
          领取
        </button>
      </div>
    </>
  )
}

function AttrPick({
  g,
  value,
  onChange,
  total,
  each,
}: {
  g: GroupView
  value: Record<string, number>
  onChange: (v: Record<string, number>) => void
  total: number
  each: number
}) {
  const { attrs, levels } = getEngines().R.servantAttrs
  const spent = Object.values(value).reduce((n, x) => n + x, 0)
  return (
    <div className="stack">
      <small>
        已选 {spent}/{total}
      </small>
      <div className="ask-options">
        {attrs.map(({ k, n, d }: { k: string; n: string; d: string }) => {
          const now = g.units.s.attrs?.[k] ?? 0
          const add = value[k] ?? 0
          const top = levels.length - 1
          return (
            <div key={k} className="attr-pick">
              <span>
                <b>{n}</b> <small>{d}</small>
              </span>
              <span>
                {levels[now]}
                {add > 0 && ' → ' + levels[Math.min(top, now + add)]}
                {now >= top && '（到顶）'}
              </span>
              <span className="step">
                <button
                  aria-label={n + '减'}
                  disabled={!add}
                  onClick={() => onChange({ ...value, [k]: add - 1 })}
                >
                  −
                </button>
                <button
                  aria-label={n + '加'}
                  disabled={spent >= total || add >= each || now + add >= top}
                  onClick={() => onChange({ ...value, [k]: add + 1 })}
                >
                  ＋
                </button>
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
function AbsorbPick({ g, close }: { g: GroupView; close: () => void }) {
  const { n, free } = g.absorbPick as { n: number; free?: boolean }
  const [attrs, set] = useState<Record<string, number>>({})
  const S = getEngines().R.servantAttrs
  const room: number[] = S.attrs
    .map(({ k }: { k: string }) => S.levels.length - 1 - (g.units.s.attrs?.[k] ?? 0))
    .filter((x: number) => x > 0)
  const total = Math.min(n, free ? room.reduce((a, b) => a + b, 0) : room.length)
  const spent = Object.values(attrs).reduce((a, b) => a + b, 0)
  const picked = Object.fromEntries(Object.entries(attrs).filter(([, x]) => x > 0))
  return (
    <>
      <p>
        {free ? '【兽之权能】：' + total + ' 级属性提升可以任意分配' : '选 ' + total + ' 项不同的属性，各升 1 级'}
        ，永久生效。
      </p>
      <AttrPick g={g} value={attrs} onChange={set} total={total} each={free ? total : 1} />
      <div className="row">
        <span className="spacer" />
        <button onClick={close}>稍后再选</button>
        <button
          className="primary"
          disabled={spent !== total}
          onClick={async () => (await send({ type: 'absorbPick', attrs: picked })) && close()}
        >
          确定
        </button>
      </div>
    </>
  )
}
function PrizePick({ v, g, close }: { v: GameView; g: GroupView; close: () => void }) {
  const offers = g.prizeOffer!.offer.map((pid) => v.offers[pid]).filter(Boolean)
  const old = (g.units.s.abilities ?? []).filter((a) => a.type !== 'class')
  const [pick, setPick] = useState(offers[0]?.pid ?? '')
  const [replace, setReplace] = useState(old[0]?.id ?? '')
  const [sure, setSure] = useState(false)
  const out: AbilityView | undefined = old.find((a) => a.id === replace)
  const go = async (fields: object) =>
    (await send({ type: 'prizeReplace', ...fields })) && close()
  return (
    <>
      <p>你在{g.prizeOffer!.loc}完成了战斗外击杀，可以换上这里的一项地点大奖，不占替换次数。</p>
      <div className="cards">
        {offers.map((o) => (
          <button key={o.pid} className="paper" aria-pressed={pick === o.pid} onClick={() => setPick(o.pid)}>
            <small>{kindLabel(o.type ?? '')}</small>
            <strong>{zh(o.name)}</strong>
            {zh(o.body)}
          </button>
        ))}
        {!offers.length && '这里的大奖已经被拿走了'}
      </div>
      <div className="replace-grid" role="group" aria-label="选择要被替换的旧能力">
        {old.map((a) => (
          <button type="button" className="choice-btn" key={a.id}
            aria-pressed={replace === a.id} onClick={() => setReplace(a.id)}>
            <small>{a.type === 'noble' ? '宝具' : '技能'}</small> {zh(a.name)}
          </button>
        ))}
      </div>
      {out && <p>{zh(out.body)}</p>}
      <div className="row">
        <button onClick={() => (sure ? void go({}) : setSure(true))}>
          {sure ? '再点一次，放弃大奖' : '放弃'}
        </button>
        <span className="spacer" />
        <button onClick={close}>稍后再选</button>
        <button className="primary" disabled={!pick || !replace} onClick={() => void go({ pick, replace })}>
          换上
        </button>
      </div>
    </>
  )
}
export function ClaimModal({ v, kind }: { v: GameView; kind: Claim }) {
  const g = findMyGroup(v)!
  const close = () => ui.getState().setClaim(null)
  return (
    <Modal title={{ reward: '击杀奖励', prize: '地点大奖', absorb: '灵基吸收' }[kind]} close={close}>
      {kind === 'reward' ? (
        <KillReward key={rewards(g).length} g={g} close={close} />
      ) : kind === 'prize' ? (
        <PrizePick v={v} g={g} close={close} />
      ) : (
        <AbsorbPick g={g} close={close} />
      )}
    </Modal>
  )
}
