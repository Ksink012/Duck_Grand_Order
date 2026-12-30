import { useMemo } from 'react'
import { getEngines } from '../../runtime/engineBridge'
import { zh } from '../common/labels'
import { colorLabel, toggle } from '../common/uiHelpers'
import { AttrRows, ProfileFields } from './BuildStep'
import { RuleText } from './DraftCard'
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

export function Reading({ name, body }: { name: string; body: string }) {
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
export const slotSummary = (u: UsurperDraft) =>
  (Object.entries(slotsOf(u)) as [Slot, number][]).filter(([, n]) => n).map(([k, n]) => [slotNames[k], n] as const)
export const styleName = (u: UsurperDraft) => {
  const style = styleOf(u)
  return style === 'none' ? '无' : style === 'rainbow' ? '万色' : colorLabel(style)
}

/** 按槽位逐条写能力 */
function AbilitySlots({ u, onChange }: { u: UsurperDraft; onChange: (u: UsurperDraft) => void }) {
  const abilities = abilitiesOf(u)
  return (
    <section className="build-block">
      <h3>能力<small>{slotSummary(u).map(([name, n]) => name + ' ' + n).join(' · ') || '这个范型没有槽位'}</small></h3>
      {!!abilities.length && (
        <p className="build-hint">
          第一行写【名字】和标签，第二行写效果。标签写 [被动] 或 [CD2]&lt;2MP&gt;，战斗里随时能用的加 [自由]。可以不填。
        </p>
      )}
      {abilities.map((a) => (
        <label key={a.key} className="ability-slot">
          <b>{slotNames[a.slot]} {+a.key.slice(a.slot.length) + 1}</b>
          <textarea
            rows={3}
            placeholder={'【' + a.name + '】[CD2]<2MP>\n回复5HP，抽1张牌'}
            value={u.abil[a.key] ?? ''}
            onChange={(e) => onChange({ ...u, abil: { ...u.abil, [a.key]: e.target.value } })}
          />
          <Reading name={a.name} body={a.body} />
        </label>
      ))}
    </section>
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
  function roll() {
    const pool = R.artificial.map((_: string, i: number) => i + 1)
    const artRoll: number[] = []
    while (artRoll.length < 4) artRoll.push(...pool.splice(Math.floor(Math.random() * pool.length), 1))
    set({ artRoll: artRoll.sort((a, b) => a - b), artPick: [] })
  }
  const slotChoice = (label: string, key: 'lose' | 'any', keys: Slot[]) => (
    <div className="class-choice" role="group" aria-label={label}>
      <span>{label}</span>
      {keys.map((k) => (
        <button type="button" key={k} aria-pressed={(u.choice[key] ?? 'martial') === k}
          onClick={() => set({ choice: { ...u.choice, [key]: k } })}>
          {slotNames[k]}
        </button>
      ))}
    </div>
  )
  return (
    <div className="usurper build-main">
      <section className="build-block">
        <h3>范型</h3>
        <div className="arch-grid" role="group" aria-label="范型">
          {R.archetypes.map((a: { name: string }) => (
            <button type="button" key={a.name} aria-pressed={u.arch === a.name} onClick={() => set({ arch: a.name })}>
              {a.name}
            </button>
          ))}
        </div>
        <div className="arch-detail" aria-live="polite">
          <p><RuleText text={arch.text} /></p>
          <small>{arch.desc}</small>
        </div>
        {u.arch === '人造物' && (
          <div className="art-picks">
            <div className="row">
              <button type="button" onClick={roll}>{u.artRoll.length ? '重新随机四项' : '随机四项'}</button>
              <small>选两项组合，遇到的组会看到</small>
            </div>
            {u.artRoll.map((n) => {
              const on = u.artPick.includes(n)
              return (
                <button type="button" key={n} aria-pressed={on} disabled={!on && u.artPick.length >= 2}
                  onClick={() => set({ artPick: toggle(u.artPick.map(String), String(n)).map(Number) })}>
                  {zh(R.artificial[n - 1])}
                </button>
              )
            })}
          </div>
        )}
        {need.lose && slotChoice('失去哪个槽位', 'lose', ['martial', 'spell'])}
        {need.any && slotChoice('+3 给哪个槽位', 'any', ['martial', 'spell', 'item'])}
      </section>

      <section className="build-block">
        <h3>战术风格</h3>
        <div className="class-choice" role="group" aria-label="战术风格">
          {['r', 'g', 'b'].map((c) => (
            <button type="button" key={c} className={'tone-' + c} disabled={style === 'none' || style === 'rainbow'}
              aria-pressed={style === 'rainbow' || style === c} onClick={() => set({ style: c })}>
              {colorLabel(c)}
            </button>
          ))}
          {style === 'none' && <span>这个范型没有战术风格</span>}
          {style === 'rainbow' && <span>这个范型是万色</span>}
        </div>
      </section>

      <section className="build-block">
        <h3>属性{high && <small>已解锁高等级</small>}</h3>
        <AttrRows defs={R.usurperAttrs.attrs} levels={R.usurperAttrs.levels}
          attrs={Object.fromEntries(R.usurperAttrs.attrs.map(({ k, max }: { k: string; max: number }) => [k, Math.min(high ? 6 : max, u.attrs[k] ?? 0)]))}
          topOf={(def) => (high ? 6 : def.max!)}
          onChange={(k, level) => set({ attrs: { ...u.attrs, [k]: level } })} />
      </section>

      <AbilitySlots u={u} onChange={onChange} />

      <section className="build-block">
        <h3>人设资料<small>选填</small></h3>
        <ProfileFields value={u} fields={[['title', '称谓'], ['name', '姓名'], ['gender', '性别'], ['hw', '身高 · 体重'], ['align', '阵营']]}
          texts={[['persona', '人设'], ['story', '背景'], ['wish', '愿望']]}
          onChange={(k, text) => set({ [k]: text })} />
      </section>
    </div>
  )
}
