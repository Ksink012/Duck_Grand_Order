import { create } from 'zustand'
import { syncMasters } from '../../runtime/accountApi'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { blankUsurper, loadUsurper, saveUsurper, type UsurperDraft } from './usurper'

/** 御主卡和轮抓无关，单独存一叠，进了房间再挑一张绑上去 */
export interface MasterCard { id: string; u: UsurperDraft }
/** 本机的一叠卡；没登录时一叠，每个账号各一叠，同一台电脑换账号不会混 */
interface Stack {
  list: MasterCard[]
  active: string
  /** 改过、删过，但还没存进账号的卡 */
  dirty: string[]
  gone: string[]
}
export type SyncState = 'idle' | 'saving' | 'failed' | 'full'
interface Masters extends Stack {
  /** 这叠卡属于哪个账号，空的就是没登录 */
  owner: string
  sync: SyncState
  select(id: string): void
  add(u?: UsurperDraft): void
  update(id: string, u: UsurperDraft): void
  remove(id: string): void
}
const KEY = 'dgoMasters'
const OWNER = 'dgoMastersOwner'
const stackKey = (owner: string) => (owner ? `${KEY}:${owner}` : KEY)
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
const ids = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : [])
const pickActive = (list: MasterCard[], active: string) => (list.some((c) => c.id === active) ? active : (list[0]?.id ?? ''))
const touched = (u: UsurperDraft) => !!(u.title || u.name || Object.values(u.abil).some((t) => t?.trim()))

function readStack(owner: string): Stack {
  try {
    const saved = JSON.parse(localStorage.getItem(stackKey(owner)) ?? 'null')
    if (Array.isArray(saved?.list)) {
      const list = saved.list.filter((c: MasterCard) => c?.id && c.u).map((c: MasterCard) => ({ id: c.id, u: { ...blankUsurper(), ...c.u } }))
      return { list, active: pickActive(list, String(saved.active ?? '')), dirty: ids(saved.dirty), gone: ids(saved.gone) }
    }
  } catch { /* 坏了就当没有 */ }
  return { list: [], active: '', dirty: [], gone: [] }
}
function boot(): Stack & { owner: string } {
  let owner = ''
  try { owner = localStorage.getItem(OWNER) ?? '' } catch { /* 当没登录 */ }
  const s = readStack(owner)
  // 旧版界面只有一份草稿，选中的那张和它始终是同一份
  const draft = loadUsurper()
  const at = s.list.findIndex((c) => c.id === s.active)
  if (draft && at >= 0) {
    if (JSON.stringify(draft) !== JSON.stringify(s.list[at].u)) s.dirty = [...new Set([...s.dirty, s.active])]
    s.list[at] = { id: s.active, u: draft }
  } else if (draft && !s.list.length) {
    const id = newId()
    Object.assign(s, { list: [{ id, u: draft }], active: id, dirty: [id] })
  }
  return { ...s, owner }
}

let timer: ReturnType<typeof setTimeout> | undefined
let running = false

export const useMasters = create<Masters>((_, get) => {
  function change(next: Partial<Stack>, id?: string) {
    const dirty = id ? [...new Set([...get().dirty, id])] : get().dirty
    put({ dirty, ...next })
    if (id || next.gone) later(1200)
  }
  return {
    ...boot(),
    sync: 'idle',
    select: (id) => change({ active: id }),
    add: (u = blankUsurper()) => {
      const card = { id: newId(), u }
      change({ list: [...get().list, card], active: card.id }, card.id)
    },
    update: (id, u) => change({ list: get().list.map((c) => (c.id === id ? { id, u } : c)) }, id),
    remove: (id) => {
      const list = get().list.filter((c) => c.id !== id)
      change({ list, active: pickActive(list, get().active), dirty: get().dirty.filter((x) => x !== id), gone: [...get().gone, id] })
    },
  }
})

/** 改动先落在本机，归属、这叠卡、旧版草稿三份一起写，刷新后才对得上 */
function put(next: Partial<Masters>) {
  useMasters.setState(next)
  const { owner, list, active, dirty, gone } = useMasters.getState()
  try {
    localStorage.setItem(OWNER, owner)
    localStorage.setItem(stackKey(owner), JSON.stringify({ list, active, dirty, gone }))
  } catch { /* 存不了就只在这次打开时有效 */ }
  saveUsurper(list.find((c) => c.id === active)?.u ?? null)
}
function later(ms: number) {
  clearTimeout(timer)
  timer = setTimeout(() => void syncNow(), ms)
}
const signedInAs = () => useAuthoritativeStore.getState().account?.name ?? ''

/** 把没存的改动交给账号，再取回账号里最新的一叠 */
export async function syncNow(): Promise<void> {
  const { owner, list, dirty, gone } = useMasters.getState()
  if (!owner || owner !== signedInAs()) return
  if (running) return later(400)
  clearTimeout(timer)
  running = true
  if (dirty.length || gone.length) useMasters.setState({ sync: 'saving' })
  const sent = new Map(list.filter((c) => dirty.includes(c.id)).map((c) => [c.id, c.u]))
  try {
    const { cards, left } = await syncMasters([...sent].map(([id, u]) => ({ id, u })), gone)
    const now = useMasters.getState()
    if (now.owner !== owner) return
    // 等回信时又改过的、账号放不下的，仍以本机为准
    const mine = new Map(now.list.map((c) => [c.id, c]))
    const keep = now.dirty.filter((id) => mine.has(id) && (left.includes(id) || mine.get(id)!.u !== sent.get(id)))
    const stillGone = now.gone.filter((id) => !gone.includes(id))
    const merged = cards.filter((c) => !stillGone.includes(c.id))
      .map((c) => (keep.includes(c.id) ? mine.get(c.id)! : { id: c.id, u: { ...blankUsurper(), ...c.u } }))
    const next = [...merged, ...now.list.filter((c) => keep.includes(c.id) && !merged.some((m) => m.id === c.id))]
    put({ list: next, active: pickActive(next, now.active), dirty: keep, gone: stillGone, sync: left.length ? 'full' : 'idle' })
    if (stillGone.length || keep.some((id) => !left.includes(id))) later(1200)
  } catch {
    const now = useMasters.getState()
    if (now.owner !== owner) return
    const pending = now.dirty.length + now.gone.length > 0
    useMasters.setState({ sync: pending ? 'failed' : 'idle' })
    if (pending) later(15000)
  } finally {
    running = false
  }
}

function adopt(name: string) {
  const { owner, list, active, dirty, gone } = useMasters.getState()
  if (name !== owner) {
    const next = readStack(name)
    if (!owner) {
      // 登录前建的卡归到这个账号，空白的不带
      const bring = list.filter((c) => touched(c.u) && !next.list.some((x) => x.id === c.id))
      next.list = [...next.list, ...bring]
      next.dirty = [...next.dirty, ...bring.map((c) => c.id)]
      next.active = pickActive(next.list, bring.some((c) => c.id === active) ? active : next.active)
    }
    put({ ...next, owner: name, sync: 'idle' })
    // 已经并进账号，或账号里都存好了，本机就不留另一份
    if (!owner || !(dirty.length + gone.length)) try { localStorage.removeItem(stackKey(owner)) } catch { /* 留着也无妨 */ }
  }
  if (name) void syncNow()
}
useAuthoritativeStore.subscribe((s, prev) => { if (s.account !== prev.account) adopt(s.account?.name ?? '') })
if (signedInAs()) adopt(signedInAs())
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => void syncNow())
  window.addEventListener('online', () => void syncNow())
}

export const masterName = (u: UsurperDraft) => [u.title, u.name].filter(Boolean).join(' · ') || '未命名御主'
