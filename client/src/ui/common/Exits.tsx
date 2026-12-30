import type { BattlePostView, BattleView, GameView } from '../../protocol/types'
import { groupName } from './uiHelpers'

/** 打完往哪走。没有 retreat 这一项，是对方的能力不让人知道去向 */
export const exitText = (post?: BattlePostView) =>
  !post ? ''
    : post.retreat === undefined ? '去向不明'
      : post.retreat === null ? '还没决定'
        : post.retreat ? '撤往 ' + post.retreat : '留在原地'

/** 打完之后才退场的组 */
export const goneAfter = (v: GameView, id?: string) => v.groups.find((g) => g.id === id)?.alive === false

/** 同一场里还有组没选去向 */
export const deciding = (b: BattleView) =>
  b.groups.some((id) => b.post?.[id] && b.post[id].retreat === null)

/** 每一组打完往哪走，谁选好了就写上 */
export function Exits({ v, b }: { v: GameView; b: BattleView }) {
  return (
    <ul className="exits" aria-label="各组撤离方向">
      {b.groups.filter((id) => b.post?.[id]).map((id) => (
        <li key={id}>
          <b>{id === v.me ? '我方' : groupName(v, id)}</b>
          <span data-wait={b.post[id].retreat === null}>{goneAfter(v, id) ? '已退场' : exitText(b.post[id])}</span>
        </li>
      ))}
    </ul>
  )
}
