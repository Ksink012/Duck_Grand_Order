import type { BattleView, CardView, GameView, UnitView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { zh } from '../common/labels'
import { abilityFlags, colorClass, colorLabel } from '../common/uiHelpers'

interface AttackPreviewProps {
  v: GameView
  b: BattleView
  u: UnitView
  card?: CardView | null
  target?: UnitView | null
  styleMode?: boolean
  ammo: string[]
  bleed: boolean
  declaredColor: string
}

export function AttackPreview({
  v, b, u, card, target, styleMode = false, ammo, bleed, declaredColor,
}: AttackPreviewProps) {
  const { Gm } = getEngines()
  const source = styleMode ? null : card
  const ability = source?.abilityId && u.abilities?.find((a) => a.id === source.abilityId)
  const atk = (ability && abilityFlags(ability).off ? null : source?.cfx?.atk) ?? {}
  const shot = !styleMode && ammo.includes('燧发枪子弹')
  const color = styleMode ? u.style : ammo.includes('缎带弹') ? 'r' : source?.color
  const declared = color === 'rainbow' ? declaredColor : color
  const seal = source?.name === '封印之仪'

  // 与 resolveAttack 一致，增伤上限取倍率前的伤害基准。
  const base = (u.dmg ?? 0) + (atk.base ?? 0)
  const damage = base * (seal ? 2 : atk.mul || 1)
  const rawBonus = (u.bonus ?? 0) + (atk.bonus ?? 0) + (shot ? 1 : 0)
  const bonus = base > 0 ? Math.min(rawBonus, base * 2) : rawBonus
  const mp = styleMode ? 0 : Math.max(0, 1 + (seal ? 2 : atk.mp ?? 0) - (shot ? 1 : 0))
  const difficulty = Math.max(1, 1 + (atk.diff ?? 0) + (declared === 'black' ? 1 : 0))

  // 对手的公开视图可能没有能力列表，flag 只接受完整的单位。
  const loss = atk.type === 'loss' || (u.abilities && Gm.flag(u, 'allLoss')) ||
    (target?.abilities && Gm.flag(target, 'allLoss'))
  const group = target && v.groups.find((g) =>
    b.groups.includes(g.id) && (g.units?.s?.ref === target.ref || g.units?.u?.ref === target.ref))
  const guarded = group && group.units.u?.ref === target?.ref && group.units.s && !group.units.s.dead
  const status = guarded ? '护卫中' : target?.ac != null ? '已知护甲 ' + target.ac : '无护甲信息'

  const name = styleMode ? '战术风格' : zh(source?.name)
  const targetLabel = target ? `${group ? zh(group.name) + '·' : ''}${zh(target.name)}` : '暂无可攻击目标'
  return (
    <div className="attack-preview" role="group" aria-label="攻击预览">
      <b className="attack-name" title={name}>{name}</b>
      <span className={'badge ' + colorClass(declared)}>
        {color === 'rainbow' && '万色→'}{colorLabel(declared)}
      </span>
      <span title="基础伤害 + 增伤 → 预计命中，未计入响应和减伤">
        {damage} {bonus < 0 ? '−' : '+'} {Math.abs(bonus)}{bonus < rawBonus && '（封顶）'} →{' '}
        <b>{damage + bonus}{loss ? ' 体力流失' : ' 伤害'}</b>
      </span>
      <span>
        {shot && '燧发枪 -1 MP · '}{bleed && mp > 0 ? `用生命付魔力 ${mp * 3} HP` : `${mp} MP`}
      </span>
      <span>难度 {difficulty}</span>
      <span className="attack-target">{targetLabel}</span>
      {target && <span>{status}</span>}
    </div>
  )
}
