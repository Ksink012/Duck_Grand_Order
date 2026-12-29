import { useMemo } from 'react'
import { getEngines } from '../../runtime/engineBridge'
import { zh } from '../common/labels'
import { colorLabel, toggle } from '../common/uiHelpers'
import {
  abilitiesOf,
  highAttrs,
  needs,
  readAbility,
  slotNames,
  slotsOf,
  styleOf,
  type Slot,
  type UsurperDraft,
} from './usurper'

function Reading({ name, body }: { name: string; body: string }) {
  const read = useMemo(() => readAbility(name, body), [name, body])
  if (!body) return null
  if (read.scripted) return <small className="reading">引擎有这项能力的完整脚本，会自动结算</small>
  return (
    <small className="reading">
      {read.rules.map((r, i) => (
        <span key={i}>
          引擎读成：[{r.head}] {zh(r.effects.join('；')) || '没有能自动结算的效果'}
          {!!r.unread.length && <em>读不懂，要手动结算：{r.unread.join('；')}</em>}
        </span>
      ))}
    </small>
  )
}
export function UsurperBuilder({ u, onChange }: { u: UsurperDraft; onChange: (u: UsurperDraft) => void }) {
  const { R } = getEngines()
  const set = (more: Partial<UsurperDraft>) => onChange({ ...u, ...more })
  const arch: { name: string; text: string; desc: string } =
    R.archetypes.find((a: { name: string }) => a.name === u.arch) ?? R.archetypes[0]
  const high = highAttrs(u)
  const style = styleOf(u)
  const need = needs(u)
  const slots = slotsOf(u)
  const abilities = abilitiesOf(u)
  function roll() {
    const pool = R.artificial.map((_: string, i: number) => i + 1)
    const artRoll: number[] = []
    while (artRoll.length < 4) artRoll.push(...pool.splice(Math.floor(Math.random() * pool.length), 1))
    set({ artRoll: artRoll.sort((a, b) => a - b), artPick: [] })
  }
  return (
    <div className="stack usurper">
      <div className="row">
        <label>
          称谓{' '}
          <input value={u.title} maxLength={40} onChange={(e) => set({ title: e.target.value })} />
        </label>
        <label>
          姓名 <input value={u.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} />
        </label>
      </div>
      <h3>范型</h3>
      <div className="archs">
        {R.archetypes.map((a: { name: string }) => (
          <button key={a.name} aria-pressed={u.arch === a.name} onClick={() => set({ arch: a.name })}>
            {a.name}
          </button>
        ))}
      </div>
      <p>{zh(arch.text)}</p>
      <small>{arch.desc}</small>
      {u.arch === '人造物' && (
        <>
          <div className="row">
            <button onClick={roll}>{u.artRoll.length ? '重新随机四项' : '随机四项'}</button>
            <small>选其中两项组合，遇到的组会看到</small>
          </div>
          <div className="ask-options">
            {u.artRoll.map((n) => {
              const on = u.artPick.includes(n)
              return (
                <button
                  key={n}
                  aria-pressed={on}
                  disabled={!on && u.artPick.length >= 2}
                  onClick={() => set({ artPick: toggle(u.artPick.map(String), String(n)).map(Number) })}
                >
                  {zh(R.artificial[n - 1])}
                </button>
              )
            })}
          </div>
        </>
      )}
      <div className="row">
        {need.lose && (
          <div className="choice-group" role="group" aria-label="失去哪个槽位">
            <span>失去哪个槽位</span>
            {(['martial', 'spell'] as const).map((key) => (
              <button type="button" key={key} className="choice-btn"
                aria-pressed={(u.choice.lose ?? 'martial') === key} onClick={() => set({ choice: { ...u.choice, lose: key } })}>
                {slotNames[key]}
              </button>
            ))}
          </div>
        )}
        {need.any && (
          <div className="choice-group" role="group" aria-label="+3 给哪个槽位">
            <span>+3 给哪个槽位</span>
            {(['martial', 'spell', 'item'] as const).map((key) => (
              <button type="button" key={key} className="choice-btn"
                aria-pressed={(u.choice.any ?? 'martial') === key} onClick={() => set({ choice: { ...u.choice, any: key } })}>
                {slotNames[key]}
              </button>
            ))}
          </div>
        )}
        <div className="row">
          战术风格{' '}
          {style === 'none' ? (
            <b>这个范型没有</b>
          ) : style === 'rainbow' ? (
            <b>万色</b>
          ) : (
            <div className="choice-group" role="group" aria-label="战术风格">
              {['r', 'g', 'b'].map((c) => (
                <button type="button" key={c} className={"choice-btn color-chip color-" + c}
                  aria-pressed={u.style === c} onClick={() => set({ style: c })}>
                  {colorLabel(c)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <h3>属性{high && ' · 已解锁高等级'}</h3>
      <div className="row">
        {R.usurperAttrs.attrs.map(
          ({ k, n, d, v, max }: { k: string; n: string; d: string; v: number[]; max: number }) => {
            const top = high ? 6 : max
            return (
              <div className="choice-group" role="group" aria-label={n} key={k}>
                <span>{n}</span>
                {v.slice(0, top + 1).map((x, i) => (
                  <button type="button" key={i} className="choice-btn"
                    aria-pressed={Math.min(top, u.attrs[k] ?? 0) === i} onClick={() => set({ attrs: { ...u.attrs, [k]: i } })}>
                    {R.usurperAttrs.levels[i]} · {zh(d)} {x}
                  </button>
                ))}
              </div>
            )
          },
        )}
      </div>
      <h3>
        能力 ·{' '}
        {(Object.keys(slots) as Slot[])
          .filter((k) => slots[k])
          .map((k) => slotNames[k] + ' ' + slots[k])
          .join('、') || '没有槽位'}
      </h3>
      <small>
        第一行写【名字】和标签，第二行写效果。标签写 [被动]，或者 [CD2]&lt;2MP&gt;；战斗里随时能用的再加
        [自由]。不填也可以。
      </small>
      {abilities.map((a) => (
        <label key={a.key} className="stack slot">
          <b>
            {slotNames[a.slot]} {+a.key.slice(a.slot.length) + 1}
          </b>
          <textarea
            rows={3}
            placeholder={'【' + a.name + '】[CD2]<2MP>\n回复5HP，抽1张牌'}
            value={u.abil[a.key] ?? ''}
            onChange={(e) => set({ abil: { ...u.abil, [a.key]: e.target.value } })}
          />
          <Reading name={a.name} body={a.body} />
        </label>
      ))}
    </div>
  )
}
