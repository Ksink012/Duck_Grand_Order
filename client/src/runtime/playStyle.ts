import { useAuthoritativeStore as auth } from '../stores/authoritative'
import { request } from './accountApi'
import { getEngines, type DraftState, type GameState } from './engineBridge'
import { remoteSession } from './RemoteSession'

export interface StyleChart {
  /** 算了几局 */
  n: number
  /** 做过的选择够不够多，不够就不画 */
  ok: boolean
  title: string
  /** 最突出的那一项，均衡型是空的 */
  top: string
  axes: { k: string; name: string; hint: string; v: number }[]
}
export interface PlayStyle { battle: StyleChart; draft: StyleChart }
export type PlayerStyle = PlayStyle & { name: string }

// 单人局在浏览器里打，计数要自己交给账号；没交成的留在本机，下次一起交
const KEY = 'dgoStyleQueueV1'
type Rows = Record<string, unknown>
type Queue = { name: string; b: Rows; d: Rows }

function load(name: string): Queue {
  try {
    const q = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Queue | null
    if (q?.name === name && q.b && q.d) return q
  } catch { /* 存坏了就重新攒 */ }
  return { name, b: {}, d: {} }
}
function save(q: Queue) {
  try { localStorage.setItem(KEY, JSON.stringify(q)) } catch { /* 存储满了，只影响断网时的补交 */ }
}

/** 把攒着的计数交上去，拿回最新的两张图 */
export async function fetchMyStyle(): Promise<PlayStyle> {
  const name = auth.getState().account?.name ?? ''
  const sent = load(name)
  const style = await request<PlayStyle>('account/style', {
    session: remoteSession['session'], b: Object.entries(sent.b), d: Object.entries(sent.d),
  })
  const left = load(name) // 等回信的时候又打了几步的，留着下次交
  for (const kind of ['b', 'd'] as const)
    for (const id in sent[kind]) if (JSON.stringify(left[kind][id]) === JSON.stringify(sent[kind][id])) delete left[kind][id]
  save(left)
  return style
}

const noted = new Set<string>()
function note(kind: 'b' | 'd', id: string, mark: string, row: () => unknown) {
  const name = auth.getState().account?.name
  if (!name || noted.has(name + mark)) return
  noted.add(name + mark)
  const got = row()
  if (!got) return
  const q = load(name)
  q[kind][id] = got
  save(q)
  void fetchMyStyle().catch(() => {})
}

/** 本地对局：每过一回合、打完、离开时各记一次，同一局后面的会盖掉前面的 */
export function noteLocalGame(game: GameState, leaving = false) {
  const { id, round, phase } = game as GameState & { round: number }
  const mark = [id, round, phase === 'over', leaving && Date.now()].join()
  note('b', id, mark, () => getEngines().Style.battleRow(game, 'g0'))
}

/** 本地轮抓：抓完最后一手记一次 */
export function noteLocalDraft(draft: DraftState) {
  const cap = (draft as DraftState & { draftCapture?: { id: string; picks: unknown[] } }).draftCapture
  if (cap && draft.phase !== 'drafting') note('d', cap.id, cap.id, () => getEngines().Style.draftRow(draft.cards, cap.picks, 1))
}

export function listStyles(key: string) {
  return request<{ people: PlayerStyle[]; rest: number }>('account/styles', { key })
}
