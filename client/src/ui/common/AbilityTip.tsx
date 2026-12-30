import type { CSSProperties } from 'react'
import type { AbilityView } from '../../protocol/types'
import { costText } from '../modals/AbilityUseModal'
import { zh } from './labels'
import { RuleText } from './RuleText'
import { abilityFlags } from './uiHelpers'

export function AbilityTip({ ab, style }: { ab: AbilityView; style?: CSSProperties }) {
  const f = abilityFlags(ab)
  const segs = ab.fx && typeof ab.fx === 'object' ? ab.fx.segs : undefined
  const state = f.off
    ? '当前失效'
    : f.cdLeft > 0
      ? '冷却中 · 还剩 ' + f.cdLeft + ' 回合'
      : f.passive
        ? '被动 · 自动生效，不用点'
        : '可主动使用'
  return (
    <aside className="ability-tip panel stack" role="tooltip" style={style}>
      <strong>{zh(ab.name)}</strong>
      <span className="ability-tags">
        {ab.type === 'noble' && <small className="noble">宝具</small>}
        {f.free && <small>自由</small>}
        {f.swift && <small>迅捷</small>}
        {ab.charge != null && <small>充能 {f.charge}</small>}
        <small className={f.off || f.cdLeft > 0 ? 'cooldown' : f.passive ? '' : 'usable'}>{state}</small>
      </span>
      {!f.passive && (
        <small>
          {segs?.length ? segs.map((s) => costText(s?.cost)).join(' / ') : '无消耗'}
          {ab.cd ? ' · 冷却 ' + ab.cd + ' 回合' : ''}
        </small>
      )}
      <p className="rule-text">
        <RuleText text={ab.body} />
      </p>
    </aside>
  )
}
