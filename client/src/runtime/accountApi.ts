import type { ChainMode, FlowModule, LibraryData, MyCardSummary, UnitRole } from '../protocol/types'
import { useAuthoritativeStore } from '../stores/authoritative'
import { loadSeedLibrary } from './engineBridge'
import type { UsurperDraft } from '../ui/draft/usurper'
import { remoteSession } from './RemoteSession'

const sessionKey = 'dgoAccountSession'

function stored(storage: 'localStorage' | 'sessionStorage', key: string): string {
  try { return globalThis[storage]?.getItem(key) || '' }
  catch { return '' }
}

function accountSession() {
  return stored('localStorage', sessionKey) || stored('sessionStorage', sessionKey)
}

export function getGmKey(): string {
  return useAuthoritativeStore.getState().gmKey
}

export interface SaveCardPayload {
  key?: string
  name?: string
  src?: string
  servant?: Record<string, any>
  usurper?: Record<string, any>
}

export interface MasterPayload { id: string; u: UsurperDraft }

export interface QuickGamePayload {
  mine: string
  foes: string[]
  mapId: string
  mode: 'su' | 's' | 'u'
  chainMode: ChainMode
}

interface QuickTicket {
  id: string
  token: string
  group: string
  roles: UnitRole[]
}

interface Endpoints {
  'account/password': [{ old: string; password: string }, { session: string }]
  'account/cards': [Record<string, never>, { cards: MyCardSummary[] }]
  'account/cards/save': [SaveCardPayload, { card: MyCardSummary }]
  'account/cards/rename': [{ id: string; name: string }, { card: MyCardSummary }]
  'account/cards/delete': [{ id: string }, { ok: true }]
  'account/modules': [{ save: FlowModule[]; remove: string[] }, { modules: FlowModule[] }]
  'account/masters': [{ save: MasterPayload[]; remove: string[] }, { cards: MasterPayload[]; left: string[] }]
  'quick/game': [QuickGamePayload, QuickTicket]
  'library/pack': [Record<string, unknown> & { key: string }, { library: LibraryData }]
  'library/pack/delete': [{ pack: string; key: string }, { library: LibraryData }]
}

export async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const result: unknown = await response.json()
  if (result && typeof result === 'object' && 'error' in result && result.error)
    throw new Error(String(result.error))
  if (!response.ok || !result || typeof result !== 'object')
    throw new Error('服务器请求失败（' + response.status + '）')
  return result as T
}

async function post<K extends keyof Endpoints>(path: K, body: Endpoints[K][0]): Promise<Endpoints[K][1]> {
  if (path.startsWith('library/')) return request(path, body)
  const session = accountSession()
  if (!session) throw new Error('请先登录账号')
  return request(path, { ...body, session })
}

export async function changePassword(oldPw: string, newPw: string): Promise<string> {
  const previous = accountSession()
  const { session } = await post('account/password', { old: oldPw, password: newPw })
  if (!session || typeof session !== 'string') throw new Error('没有收到新登录凭证，请重新登录')
  if (previous !== accountSession()) return session // 请求期间已退出或换号
  // RemoteSession 只在初始化时读存储。同步其缓存，避免下次 fetchMe 清掉新凭证。
  if (remoteSession['session'] === previous) remoteSession.renewSession(session)
  try {
    localStorage.setItem(sessionKey, session)
  } catch {
    try { sessionStorage.setItem(sessionKey, session) } catch { /* 当前页面仍可使用内存凭证 */ }
    return session
  }
  try { sessionStorage.removeItem(sessionKey) } catch { /* 本地凭证优先 */ }
  return session
}

export async function listMyCards(): Promise<MyCardSummary[]> {
  const { cards } = await post('account/cards', {})
  if (!Array.isArray(cards)) throw new Error('存卡列表格式不正确')
  return cards
}

export async function saveMyCard(payload: SaveCardPayload): Promise<MyCardSummary> {
  return (await post('account/cards/save', payload)).card
}

export async function renameMyCard(id: string, name: string): Promise<MyCardSummary> {
  return (await post('account/cards/rename', { id, name })).card
}

export async function deleteMyCard(id: string): Promise<void> {
  await post('account/cards/delete', { id })
}

/** 用这个页面登录着的账号；同一浏览器的另一页可能已换了号，不能读共用的存储 */
export async function syncMasters(save: MasterPayload[], remove: string[]) {
  const result = await request<Endpoints['account/masters'][1]>('account/masters', { save, remove, session: remoteSession['session'] })
  if (!Array.isArray(result.cards) || !Array.isArray(result.left)) throw new Error('御主卡格式不正确')
  return result
}

/** GM 账号存着的模组；带上 save 就存，带上 remove 就删，回来的是最新的一叠 */
export async function syncModules(save: FlowModule[] = [], remove: string[] = []) {
  const { modules } = await request<Endpoints['account/modules'][1]>('account/modules', { save, remove, session: remoteSession['session'] })
  if (!Array.isArray(modules)) throw new Error('模组格式不正确')
  return modules
}

export async function startQuickGame(payload: QuickGamePayload): Promise<QuickTicket> {
  if (!payload.mine || !payload.foes.length || payload.foes.length > 6)
    throw new Error('请选择一张己方成卡和一至六张对手成卡')
  const ticket = await post('quick/game', payload)
  if (!ticket.id || !ticket.token || !['s', 'u'].includes(ticket.roles?.[0]))
    throw new Error('未收到完整的对局凭证，请刷新账号对局列表')
  return ticket
}

// 保留 LibraryData 的直接访问方式，同时提供不含来源字段的原始 data。
export type LibraryResult = LibraryData & { data: LibraryData; source: 'server' | 'seed' }

function libraryData(value: unknown): LibraryData {
  if (!value || typeof value !== 'object' || !('packs' in value) || !Array.isArray(value.packs)
    || !('cards' in value) || !value.cards || typeof value.cards !== 'object' || Array.isArray(value.cards))
    throw new Error('素材库格式不正确')
  return value as LibraryData
}

export async function fetchLibrary(gmKey = getGmKey()): Promise<LibraryResult> {
  if (gmKey) {
    try {
      const data = libraryData(await request('library?key=' + encodeURIComponent(gmKey)))
      return { ...data, data, source: 'server' }
    } catch { /* 服务器不可用或没有权限时，仍可查阅内置卡片。 */ }
  }
  const data = libraryData(await loadSeedLibrary())
  return { ...data, data, source: 'seed' }
}

export async function saveLibraryPack(payload: Record<string, any>, gmKey: string): Promise<LibraryData> {
  return libraryData((await post('library/pack', { ...payload, key: gmKey })).library)
}

export async function deleteLibraryPack(pack: string, gmKey: string): Promise<LibraryData> {
  return libraryData((await post('library/pack/delete', { pack, key: gmKey })).library)
}
