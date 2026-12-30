import { useEffect, useState, type ReactNode } from 'react'
import type { RoomView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { colorLabel } from '../common/uiHelpers'
import { zh } from '../common/labels'
import { CellBar } from './CellBar'
import { ClassDetail, PicksPanel, StepHead } from './DraftParts'
import { roomAct } from './draftTools'
import { NameReel } from './NameReel'
import { balancedTactic, isTactic, TacticSlider } from './TacticSlider'

export type ServantBuild = Record<string, any>
type AttrDef = { k: string; n: string; d: string; v: number[]; max?: number }

/** 属性：每升一级花 1 点，格子里写的是这一级的实际数值 */
export function AttrRows({ defs, levels, attrs, disabled, topOf, onChange }: {
  defs: AttrDef[]
  levels: string[]
  attrs: Record<string, number>
  disabled?: boolean
  /** 这一项现在最多能升到第几级 */
  topOf: (def: AttrDef, level: number) => number
  onChange: (key: string, level: number) => void
}) {
  return (
    <div className="attr-rows">
      {defs.map((def) => {
        const level = attrs[def.k] ?? 0
        return (
          <div key={def.k}>
            <b>{def.n}</b>
            <strong>{levels[level]}</strong>
            <CellBar label={def.n} cells={levels} min={1} max={topOf(def, level) + 1} value={level + 1} disabled={disabled}
              valueText={`${levels[level]}，${zh(def.d)} ${def.v[level]}`} onChange={(n) => onChange(def.k, n - 1)} />
            <span>{zh(def.d)}<b>{def.v[level]}</b></span>
          </div>
        )
      })}
    </div>
  )
}

export const profileFields = [['gender', '性别'], ['hw', '身高 · 体重'], ['origin', '地域 · 出处'], ['relic', '圣遗物'], ['align', '阵营']] as const
export const profileTexts = [['persona', '人设'], ['story', '背景'], ['wish', '愿望'], ['notes', '备注']] as const
export function ProfileFields({ value, fields, texts, onChange }: {
  value: Record<string, any>
  fields: readonly (readonly [string, string])[]
  texts: readonly (readonly [string, string])[]
  onChange: (key: string, text: string) => void
}) {
  return (
    <div className="profile-fields">
      {fields.map(([k, n]) => (
        <label key={k}>{n}<input value={value[k] ?? ''} maxLength={80} onChange={(e) => onChange(k, e.target.value)} /></label>
      ))}
      {texts.map(([k, n]) => (
        <label key={k} className="wide">{n}<textarea rows={k === 'story' ? 4 : 2} maxLength={4000} value={value[k] ?? ''} onChange={(e) => onChange(k, e.target.value)} /></label>
      ))}
    </div>
  )
}

/** 转盘旁边：选中的是谁、出自哪里、手上有 TA 的哪些能力 */
function NameCard({ name, cards }: { name?: string; cards: { id: string; name: string; type?: string; hr?: boolean }[] }) {
  if (!name) return null
  const [, main, from] = name.match(/^(.+?)[（(](.+)[）)]$/) ?? [, name, '']
  return (
    <div className="name-card">
      <strong>{main}</strong>
      {from && <p>出自 {from}</p>}
      <ul aria-label="TA 的能力">
        {cards.map((c) => (
          <li key={c.id}><em>{c.type === 'noble' ? '宝具' : '技能'}</em><span>{c.hr && '★ '}{zh(c.name).replace(/^【|】$/g, '')}</span></li>
        ))}
      </ul>
    </div>
  )
}

interface Props {
  d: RoomView
  seat: number
  build: ServantBuild
  setBuild: (b: ServantBuild) => void
  locked: boolean
  tools: ReactNode
  /** 提交成功后去下一步 */
  onSubmitted: (build: ServantBuild) => void
  onNext: () => void
  nextLabel: string
}
export function BuildStep({ d, seat, build, setBuild, locked, tools, onSubmitted, onNext, nextLabel }: Props) {
  const { E, R } = getEngines()
  const s = d.seats![seat]
  const kept: string[] = s.kept ?? d.kept ?? []
  const names = [...new Set(kept.map((id) => d.cards?.[id]?.character as string).filter(Boolean))]
  const { attrs: defs, levels } = R.servantAttrs as { attrs: AttrDef[]; levels: string[] }
  const [busy, setBusy] = useState(false)
  // 没动过的属性也写成 E，导出的卡面才不会缺一格
  const attrs: Record<string, number> = Object.fromEntries(defs.map(({ k }) => [k, build.attrs?.[k] ?? 0]))
  const points: number = E.servantPoints(build)
  const used = defs.reduce((n, { k }) => n + (attrs[k] ?? 0), 0)
  const submitted = !!s.build?.submitted
  const frozen = submitted || locked
  const set = (more: ServantBuild) => setBuild({ ...build, ...more })
  const tactic = isTactic(build.tactic) ? build.tactic : balancedTactic
  const errors: string[] = frozen ? [] : E.validateBuild(d as any, seat, { ...build, tactic })
  const wish = build.clsWish
  const value = (i: number) => defs[i].v[attrs[defs[i].k] ?? 0]

  // 人设随时可改，提交后也能改；停笔一会儿再存
  const [profile, setProfile] = useState<Record<string, string> | null>(null)
  useEffect(() => {
    if (!profile || !submitted) return
    const timer = setTimeout(() => void roomAct({ type: 'profile', profile }), 700)
    return () => clearTimeout(timer)
  }, [profile, submitted])

  function fill() {
    const values = Object.fromEntries(defs.map(({ k }, i) => [k, Math.floor(points / defs.length) + Number(i < points % defs.length)]))
    set({
      attrs: values, tactic, trueName: names.includes(build.trueName) ? build.trueName : names[0],
      berserkColor: build.berserkColor || 'r', casterOpt: build.casterOpt || '2',
    })
  }
  async function submit(on: boolean) {
    setBusy(true)
    const next = { ...build, attrs, tactic }
    const ok = await roomAct({ type: 'build', build: next, submit: on })
    setBusy(false)
    if (ok && on) onSubmitted(next)
  }
  return (
    <>
      <StepHead title="从者建卡" note={submitted ? '已提交' : undefined}>{tools}</StepHead>
      <div className="dr-split build-split">
        <div className="build-main">
          <ClassDetail id={build.cls} badge={wish ? `第 ${wish} 志愿` : '随机分配'}>
            {build.cls === 'Berserker' && (
              <div className="class-choice" role="group" aria-label="狂化颜色">
                <span>狂化颜色</span>
                {['r', 'g', 'b'].map((c) => (
                  <button type="button" key={c} className={'tone-' + c} disabled={frozen} aria-pressed={build.berserkColor === c}
                    onClick={() => set({ berserkColor: c })}>{colorLabel(c)}</button>
                ))}
              </div>
            )}
            {build.cls === 'Caster' && (
              <div className="class-choice" role="group" aria-label="阵地作成">
                <span>阵地作成</span>
                {['1', '2'].map((k) => (
                  <button type="button" key={k} disabled={frozen} aria-pressed={build.casterOpt === k}
                    onClick={() => set({ casterOpt: k })}>{k === '1' ? '选项 ①' : '选项 ②'}</button>
                ))}
              </div>
            )}
          </ClassDetail>

          <section className="build-block">
            <h3>真名</h3>
            <div className="name-pick">
              <NameReel names={names} value={build.trueName} disabled={frozen} onChange={(trueName) => set({ trueName })} />
              <NameCard name={build.trueName} cards={kept.map((id) => d.cards?.[id]).filter((c) => c && c.character === build.trueName)} />
            </div>
          </section>

          <section className="build-block">
            <h3>属性<small>每升一级花 1 点{build.cls === 'Saber' && '，Saber 多 2 点'}</small>
              <output data-ok={used === points}>{used === points ? '点数已用完' : <>还剩 <b>{points - used}</b> 点</>}</output>
            </h3>
            <AttrRows defs={defs} levels={levels} attrs={attrs} disabled={frozen}
              topOf={(_, level) => Math.min(levels.length - 1, level + points - used)}
              onChange={(k, level) => set({ attrs: { ...attrs, [k]: level } })} />
          </section>

          <section className="build-block">
            <h3>战术牌</h3>
            <TacticSlider value={tactic} disabled={frozen} onChange={(t) => set({ tactic: t })} />
          </section>

          <details className="build-block">
            <summary>人设资料<small>选填，提交后也能改</small></summary>
            <ProfileFields value={build} fields={d.flow ? profileFields.filter(([k]) => k !== 'relic') : profileFields} texts={profileTexts}
              onChange={(k, text) => {
                set({ [k]: text })
                setProfile({ ...profile, [k]: text })
              }} />
          </details>
        </div>
        <aside className="dr-side">
          <div className="build-submit">
            {submitted ? (
              <>
                <button type="button" className="primary dr-action" onClick={onNext}>{nextLabel}</button>
                {!locked && <button type="button" disabled={busy} onClick={() => submit(false)}>修改从者</button>}
              </>
            ) : (
              <>
                <button type="button" className="primary dr-action" disabled={busy || locked || !!errors.length} onClick={() => submit(true)}>
                  提交从者
                </button>
                <button type="button" disabled={locked} onClick={fill}>自动填好</button>
              </>
            )}
            <ul>{errors.map((x) => <li key={x}>{zh(x)}</li>)}</ul>
          </div>
          <dl className="build-stats">
            {defs.map((def, i) => <div key={def.k}><dt>{zh(def.d)}</dt><dd>{value(i)}</dd></div>)}
          </dl>
          <PicksPanel d={d} ids={kept} title="保留的能力" />
        </aside>
      </div>
    </>
  )
}
