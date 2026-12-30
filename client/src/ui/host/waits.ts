import type { GameView, GroupView } from '../../protocol/types'
import { zh } from '../common/labels'
import { currentGroup, targetOf } from '../common/uiHelpers'

/** 现在卡在谁身上。groups 为空表示要主持人自己动手 */
export interface Wait { groups: string[]; what: string }

const groupOf = (ref: string) => ref.split(':')[0]

export function waitsOf(v: GameView): Wait[] {
  const waits: Wait[] = []
  const add = (group: string | undefined, what: string) => {
    if (!group) return
    const same = waits.find((w) => w.what === what && w.groups.length)
    if (!same) waits.push({ groups: [group], what })
    else if (!same.groups.includes(group)) same.groups.push(group)
  }
  const host = (what: string) => waits.push({ groups: [], what })
  if (v.phase === 'over') return waits
  if (v.phase === 'lobby') host('开始对战')
  if (v.gmPending?.length) host('结算 ' + v.gmPending.length + ' 项效果')
  for (const ask of v.asks ?? []) add(groupOf(ask.unit), '选择「' + zh(ask.name) + '」')
  for (const s of v.strikes ?? [])
    if (!s.over && s.pending) add(groupOf(targetOf(s.pending)), s.pending.type === 'death' ? '处理倒下' : '响应攻击')
  // 上面几样没处理完，后面的流程不会动
  if (waits.length) return waits
  const alive = v.groups.filter((g) => g.alive)
  if (v.phase === 'prep')
    for (const g of alive) if (Object.values(g.pendingDiscard ?? {}).some(Boolean)) add(g.id, '弃牌')
  if (v.phase === 'action')
    for (const g of alive) if (!g.submitted && !g.engaged && (g.ap ?? 0) > 0) add(g.id, '提交行动')
  if (v.phase === 'encounter')
    for (const g of alive) if (g.encounter && !g.encounter.decided) add(g.id, '决定是否宣战')
  if (v.phase === 'answer') {
    for (const d of v.decls ?? []) if (d.status === 'await') add(d.to, '决定应战或逃离')
    for (const p of v.pursuits ?? []) if (p.status !== 'done') add(p.from, '决定是否追击')
  }
  if (v.phase === 'preparation') for (const g of alive) if (!g.ready) add(g.id, '备战')
  if (v.phase === 'battle')
    for (const b of v.battles) {
      if (b.over) {
        for (const [id, post] of Object.entries(b.post ?? {})) {
          if (post.retreat === null) add(id, '选择撤离地点')
          else if (post.replaced === null) add(id, '选择战利品')
        }
      } else if (b.chain?.window) add(b.chain.window.priorityGroup, '响应连锁')
      else if (b.pending) add(groupOf(targetOf(b.pending)), b.pending.type === 'death' ? '处理倒下' : '响应攻击')
      else add(currentGroup(b), '在战斗中行动')
    }
  if (v.phase === 'end') host('进入下一回合')
  return waits
}

export function statusOf(v: GameView, g: GroupView) {
  if (!g.alive) return '退场'
  if (v.battles.some((b) => !b.over && b.groups.includes(g.id))) return '交战中'
  if (v.phase === 'action') return g.submitted ? '已提交' : g.engaged ? '交战中' : (g.ap ?? 0) > 0 ? '' : '行动点用完'
  if (v.phase === 'preparation' && g.ready) return '已就绪'
  return ''
}
