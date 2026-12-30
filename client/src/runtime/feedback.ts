import { useAuthoritativeStore as auth } from '../stores/authoritative'
import { request } from './accountApi'
import { getMaps } from './engineBridge'
import { remoteSession } from './RemoteSession'
import { loadSavedSession } from './sessionPersistence'

export interface FeedbackItem {
  id: string
  at: number
  done: boolean
  text: string
  name: string
  /** 名字来自登录的账号，不是自己填的 */
  account: boolean
  where: Partial<Record<'page' | 'mode' | 'game' | 'room' | 'map' | 'round' | 'phase' | 'role' | 'version' | 'screen' | 'browser', string>>
  errors: string[]
  hasImage: boolean
  hasSave: boolean
}

/** 服务器收的截图上限（data URL 的长度） */
const IMAGE_LIMIT = 600e3
const errors: string[] = []
export function noteError(message: unknown) {
  if (!message) return
  errors.push(new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' ' + String(message).slice(0, 220))
  if (errors.length > 8) errors.shift()
}

/** 记下最近的报错，发反馈时一起带上 */
export function watchErrors() {
  window.addEventListener('error', (e) => noteError(e.message))
  window.addEventListener('unhandledrejection', (e) => noteError(e.reason instanceof Error ? e.reason.message : e.reason))
  auth.subscribe((s, before) => { if (s.error !== before.error) noteError(s.error) })
}

function whereAmI() {
  const { gameView: g, roomView: r, mode } = auth.getState()
  const seen = g ?? r
  return {
    page: g ? '对局' : r ? '轮抓' : '大厅',
    mode: seen ? (mode === 'local' ? '本地单人' : '服务器') : undefined,
    game: g?.id, room: r?.room?.id ?? r?.id,
    map: g ? getMaps()[g.mapId]?.name ?? g.mapId : undefined,
    round: g?.round ?? r?.pickNo, phase: seen?.phase, role: g?.gm ? 'gm' : g?.role,
    version: document.querySelector<HTMLScriptElement>('script[src*="app-assets"]')?.src.split('/').pop(),
    screen: innerWidth + '×' + innerHeight, browser: navigator.userAgent, errors,
  }
}

async function gzip(text: string) {
  const bytes = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
  let raw = ''
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(raw)
}

/** 单人对局只存在这台电脑上，把存档附上才能复现；联机的由服务器自己留一份 */
async function localSave() {
  const saved = loadSavedSession()
  if (saved?.mode !== 'local' || (!auth.getState().gameView && !auth.getState().roomView)) return undefined
  try { return await gzip(JSON.stringify(saved)) } catch { return undefined }
}

/** 截图缩到服务器收得下的大小 */
export async function shrinkImage(file: Blob) {
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('这个文件不是图片') })
  const canvas = document.createElement('canvas')
  for (let side = 1600; side >= 600; side *= 0.75) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    // 有的浏览器不会存 webp，会悄悄给 png
    const webp = canvas.toDataURL('image/webp', 0.82)
    const url = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.82)
    if (url.length <= IMAGE_LIMIT) return url
  }
  throw new Error('截图太大，裁小一点再试')
}

export async function sendFeedback(draft: { text: string; name: string; image: string }) {
  await request('feedback', { ...draft, where: whereAmI(), save: await localSave(), session: remoteSession['session'] })
}

export const listFeedback = async (key: string) => (await request<{ items: FeedbackItem[] }>('feedback/list', { key })).items
export const openFeedback = (key: string, id: string) => request<{ image: string; save: string }>('feedback/open', { key, id })
export const markFeedback = (key: string, id: string, done: boolean) => request('feedback/done', { key, id, done })
export const deleteFeedback = (key: string, id: string) => request('feedback/delete', { key, id })
