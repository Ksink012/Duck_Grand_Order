import type { GameView, PendingAttackView, RoomView } from '../protocol/types'
import { currentGroup, findMyBattle, findMyGroup, mine, roles, targetOf } from '../ui/common/uiHelpers'
import { audioManager } from './AudioManager'

const storageKey = 'dgoTurnNotifyV1'
type Permission = NotificationPermission | 'unsupported'
/** items：在等的是哪几件；只剩下已经提醒过的就不再响 */
type Action = { key: string; title: string; body: string; items?: string[] }
let sessionSetting: boolean | undefined
let lastKey: string | undefined
let lastItems: string[] = []
let originalTitle: string | undefined
let listening = false

export function isTurnNotifyEnabled(): boolean {
  if (sessionSetting !== undefined) return sessionSetting
  try {
    return window.localStorage.getItem(storageKey) === 'true'
  } catch {
    return false
  }
}

export function getNotificationPermission(): Permission {
  return typeof window !== 'undefined' && 'Notification' in window
    ? window.Notification?.permission ?? 'unsupported'
    : 'unsupported'
}

function restoreTitle() {
  if (originalTitle === undefined) return
  document.title = originalTitle
  originalTitle = undefined
}

export async function setTurnNotifyEnabled(next: boolean): Promise<{ enabled: boolean; permission: Permission }> {
  try {
    window.localStorage.setItem(storageKey, String(next))
    sessionSetting = undefined
  } catch {
    sessionSetting = next
  }
  if (!next) {
    lastKey = undefined
    restoreTitle()
  }
  let permission = getNotificationPermission()
  if (next && permission === 'default') {
    try {
      permission = await window.Notification.requestPermission()
    } catch {
      permission = getNotificationPermission()
    }
  }
  return { enabled: isTurnNotifyEnabled(), permission }
}

function gameAction(v: GameView): Action | null {
  const me = findMyGroup(v)
  if (!me || v.phase === 'over') return null
  // Revisions and event counters can advance while the same decision is open.
  function action(kind: string, title: string, body: string, ...identity: unknown[]): Action {
    return { key: JSON.stringify([v.id, v.me, v.round, v.step, kind, ...identity]), title, body }
  }
  function response(kind: string, id: string, p: PendingAttackView) {
    const death = p.type === 'death'
    return action(kind, death ? '濒死抉择' : kind === 'strike' ? '场外攻击' : '应对攻击',
      death ? '请决定是否使用秘钥。' : '请选择如何应对这次攻击。',
      id, p.type, p.id ?? p.n ?? p.resume?.n, p.idx, targetOf(p))
  }
  const ask = v.asks?.find(a => mine(v, a.unit))
  if (ask) return action('ask', '等待选择', ask.name || '请完成当前选择。', ask.id, ask.unit)
  const strike = v.strikes?.find(s => !s.over && s.pending && mine(v, targetOf(s.pending)))
  if (strike?.pending) return response('strike', strike.id, strike.pending)
  if (v.askHold) return null
  const discard = roles.find(role => role !== v.mate?.role && (me.pendingDiscard?.[role] ?? 0) > 0)
  if (discard) return action('discard', '弃牌', '请将手牌弃至上限。', discard)

  const b = findMyBattle(v)
  if (b && !b.over) {
    const win = b.chain?.window
    if (win?.priorityGroup === me.id)
      return action('chain', '连锁响应', '请选择发动能力或放弃响应。', b.id, win.id)
    if (b.pending && mine(v, targetOf(b.pending))) return response('battle', b.id, b.pending)
    if (!b.pending && !win && !b.chain?.frames.length && currentGroup(b) === me.id)
      return action('turn', '战斗回合', '请出牌、使用能力或结束回合。', b.id, b.round, b.cur ?? b.turnIdx)
  }
  const post = b?.post?.[me.id]
  if (b?.over && post) {
    if (post.retreat === null) return action('retreat', '战后撤退', '请选择撤退地点。', b.id)
    if (post.replaced === null) return action('replace', '战后结算', '请决定是否替换能力。', b.id)
  }
  if (me.alive === false) return null
  if (v.phase === 'action' && !me.submitted && !me.engaged && me.ap !== 0)
    return action('action', '行动阶段', '请提交本步行动。')
  if (v.phase === 'encounter' && me.encounter && !me.encounter.decided)
    return action('encounter', '遭遇', '请选择宣战对象或放弃宣战。')
  if (v.phase === 'answer') {
    const status = v.pursuit?.status
    if (status === 'await' || status === 'declare')
      return action('pursuit', '追击', status === 'await' ? '请选择追击地点。' : '请决定是否宣战。', status)
    if (v.decls?.some(d => d.to === me.id && (!d.status || d.status === 'await')))
      return action('answer', '迎战', '请回应对方的宣战。')
  }
  if (v.phase === 'preparation' && !me.ready) return action('ready', '备战', '请完成备战并确认。')
  return null
}

export function describePendingAction(v: GameView | null, room?: RoomView | null): Action | null {
  if (v) return gameAction(v)
  if (room?.flow && !room.watch) {
    const f = room.flow
    const act = (kind: string, title: string, body: string, ...rest: unknown[]) => ({ key: JSON.stringify(['flow', room.id, kind, ...rest]), title, body })
    if (room.gm) {
      const wait = f.relics ? Object.entries(f.finals ?? {}).filter(([, x]) => x.st === 'write').map(([seat, x]) => seat + x.ask) : f.masters.filter((m) => m.st === 'sent').map((m) => m.id ?? m.name)
      return wait.length && (!f.relics || f.done) ? { ...act(f.relics ? 'write' : 'review', f.relics ? '写模组' : '御主一审', `有 ${wait.length} 位御主在等你。`), items: wait } : null
    }
    if (f.turn?.mine) return act('relic', '盲抓信物', '轮到你抓了。')
    if (f.me?.st === 'back' && !f.relics) return act('back', '一审退回', 'GM 退回了你的御主卡。', f.me.note)
    if (f.final?.st === 'pick' && (room.partner || !room.team?.partner)) return act('pick', '选模组', 'GM 把模组发来了。', f.final.modules.map((m) => m.id))
    if (f.me) return null
  }
  if (room?.phase !== 'drafting' || room.watch || room.gm) return null
  // LocalSession exposes the active seat and its selection instead of me/picked.
  const seat = 'me' in room ? room.me : room.seat
  if (seat == null) return null
  const player = room.seats?.[seat]
  if (room.picked ?? player?.selection ?? player?.picked) return null
  return {
    key: JSON.stringify(['draft', room.id ?? room.room?.id, seat, room.round, room.pack, room.pickNo ?? room.pick]),
    title: '轮抓选牌',
    body: '请从当前卡包中选择一张牌。',
  }
}

export function syncTurnNotification(v: GameView | null, room?: RoomView | null): void {
  const info = isTurnNotifyEnabled() ? describePendingAction(v, room) : null
  if (!info) {
    lastKey = undefined
    restoreTitle()
    return
  }
  const news = info.items?.some((x) => !lastItems.includes(x))
  const same = info.key === lastKey
  lastItems = info.items ?? []
  if (same && !news) return
  lastKey = info.key
  try {
    const sounds = audioManager.list()
    const cue = ['turn', 'phase', 'click'].find(name => sounds.includes(name))
    if (cue) audioManager.play(cue)
  } catch { /* Audio may be unavailable until a user gesture. */ }
  if (typeof document === 'undefined' || !document.hidden) return
  if (!listening) {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) restoreTitle() })
    window.addEventListener('focus', restoreTitle)
    listening = true
  }
  originalTitle ??= document.title
  document.title = '【轮到你】' + info.title + ' · 时缝之战'
  if (getNotificationPermission() === 'granted') {
    try {
      const options = { body: info.body, tag: 'dgo-turn', renotify: true }
      const notification = new window.Notification(info.title, options)
      notification.onclick = () => window.focus()
    } catch { /* Some mobile browsers only support service worker notifications. */ }
  }
}
