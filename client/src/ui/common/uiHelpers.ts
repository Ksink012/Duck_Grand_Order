import { zh } from './labels'
import type {
  AbilityView,
  BattleView,
  GameView,
  PendingAttackView,
  UnitRole,
  UnitView,
} from '../../protocol/types'
import { useInteractionStore, type Claim } from '../../stores/interaction'
import { classIconUrl as icon } from '../../stage/utils/classIcons'

const phases: Record<string, string> = {
  lobby: '等待开局',
  prep: '准备',
  action: '行动',
  encounter: '遭遇',
  answer: '迎战',
  preparation: '备战',
  battle: '战斗',
  end: '结束',
  over: '终局',
  drafting: '轮抓',
  pick: '轮抓',
  keep: '留牌',
  keeping: '留牌',
  building: '构筑',
  build: '构筑',
  done: '已完成',
  scramble: '等扰动',
  wishes: '职阶志愿',
  leftover: '分配余牌',
}
export const phaseLabel = (phase: string) => phases[phase] ?? '等待中'
const colors: Record<string, string> = {
  r: '红',
  g: '绿',
  b: '蓝',
  rainbow: '彩虹',
  none: '无色',
  black: '黑',
  yellow: '黄',
  yk: '黄黑',
  kw: '黑白',
  yw: '黄白',
  ykw: '黄黑白',
  white: '白',
  unknown: '未知',
}
export const colorLabel = (color?: string | null) =>
  colors[color || 'none'] ??
  color
    ?.split('')
    .map((c) => colors[c])
    .join('') ??
  '无色'
export const colorClass = (color?: string | null) =>
  'strip color-' + (color && ['r', 'g', 'b', 'white', 'black', 'rainbow'].includes(color) ? color : 'none')
export const claimLabel: Record<Claim, string> = {
  reward: '领取击杀奖励', prize: '选地点大奖', absorb: '分配灵基属性',
}
export const classIconUrl = (cls?: string) => icon(cls?.replace(/[\s/]/g, ''))
export const roleName = (role?: string | null) =>
  role === 's' || role === 'servant' ? '从者' : role === 'u' || role === 'usurper' ? '御主' : '双控'
export const roles: UnitRole[] = ['s', 'u']
/** 占了几格/上限；有不占上限的牌就在后面写 +几张 */
export const handText = (u: UnitView) =>
  (u.handSize ?? u.hand?.length ?? u.handCount ?? 0) + '/' + (u.handLimit ?? '—') + (u.handFree ? ' +' + u.handFree : '')
export const kindLabel = (kind: string) =>
  (
    ({
      base: '基础牌',
      style: '战术风格',
      loc: '地点牌',
      burden: '重压',
      ability: '能力牌',
      noble: '宝具',
      skill: '技能',
      class: '职阶技能',
      attack: '攻击',
      key: '秘钥',
      free: '自由能力',
    }) as Record<string, string>
  )[kind] ?? '能力'
export function abilityFlags(ab: AbilityView) {
  const segs = ab.fx && typeof ab.fx === 'object' ? (ab.fx.segs ?? []).filter(Boolean) : []
  const free = !!ab.free || segs.some((s) => s.free) || /\[自由\]/.test(ab.body)
  const swift = !!ab.swift || segs.some((s) => s.swift) || /\[迅捷\]/.test(ab.body)
  const passive =
    ab.passive === true
      ? true
      : segs.length
        ? segs.every((s) => s.passive || s.counter || (s.card && !s.use))
        : /\[被动\]/.test(ab.body) && !free && !swift
  return {
    free,
    swift,
    passive,
    cdLeft: ab.cdLeft ?? 0,
    charge: ab.charge ?? 0,
    off: Array.isArray(ab.off) ? ab.off.length > 0 : !!ab.off,
  }
}
/** 「流血2 中毒1」；状态在引擎里是 { n: 层数 } */
export const statusText = (u: UnitView) =>
  zh(
    [
      u.status,
      ...Object.entries(u.statuses ?? {})
        .filter(([, s]) => (typeof s === 'number' ? s : s?.n))
        .map(([k, s]) => k + (typeof s === 'number' ? s : s.n)),
      ...Object.entries(u.ammo ?? {})
        .filter(([, n]) => n)
        .map(([k, n]) => k + '×' + n),
    ]
      .filter(Boolean)
      .join(' '),
  )
export const findMyGroup = (v: GameView) => v.groups.find((g) => g.id === v.me)
function hostBattle(v: GameView) {
  const live = v.battles.filter((b) => !b.over)
  const group = useInteractionStore.getState().hostGroup
  return live.find((b) => !!group && b.groups.includes(group)) ?? live[0]
}
export function findMyBattle(v: GameView) {
  const me = findMyGroup(v)
  return (
    v.battles.find((b) => b.id === me?.battle) ??
    v.battles.find((b) => !!v.me && b.groups.includes(v.me) && (!b.over || b.post?.[v.me])) ??
    (v.gm ? hostBattle(v) : undefined)
  )
}
export const getDisplayHp = (unit: UnitView, overrides: Record<string, number>) =>
  overrides[unit.ref] ?? unit.hp
// Engine snapshots can use a numeric turn cursor and a response queue.
export const currentGroup = (b: BattleView) =>
  typeof b.cur === 'string' ? b.cur : b.order[b.cur ?? b.turnIdx ?? 0]
export const targetOf = (p?: PendingAttackView | null): string =>
  p?.queue?.[p.idx ?? 0] ?? p?.unit ?? p?.target ?? p?.targets?.[0] ?? ''
export const mine = (v: GameView, ref: string) => !!v.me && ref.split(':')[0] === v.me
export const groupName = (v: GameView, id?: string) =>
  zh(v.groups.find((g) => g.id === id)?.name ?? '未知组')
export function unitName(v: GameView, ref = '') {
  const [gid, k] = ref.split(':')
  return groupName(v, gid) + (k ? '·' + roleName(k) : '')
}
export const toggle = (items: string[], id: string) =>
  items.includes(id) ? items.filter((x) => x !== id) : [...items, id]
export function readableError(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e)
  return /[\u4e00-\u9fff]/.test(msg) ? zh(msg) : '操作失败，请检查连接后重试'
}
