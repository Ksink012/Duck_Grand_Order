import type { MapDef } from '../protocol/types'
import { getMaps } from './engineBridge'

const storageKey = 'dgoCustomMapsV1'

export interface CustomMapRecord extends MapDef {
  bgDataUrl?: string
  updatedAt: number
  custom: true
}

function checkDraft(map: Partial<MapDef>) {
  const errors: string[] = []
  const warnings: string[] = []
  const nodes = Array.isArray(map.nodes) ? map.nodes : []
  const edges = Array.isArray(map.edges) ? map.edges : []
  const ids = new Set<string>()
  const outgoing = new Set<string>()
  if (nodes.length < 2) errors.push('地图至少需要两个地点。')
  for (const node of nodes) {
    const id = typeof node?.id === 'string' ? node.id : ''
    if (!id.trim()) errors.push('地点 ID 不能为空。')
    else if (ids.has(id)) errors.push('地点 ID 重复：' + id)
    else ids.add(id)
  }
  edges.forEach((edge, i) => {
    const label = '第 ' + (i + 1) + ' 条连线'
    if (!edge || !ids.has(edge.a) || !ids.has(edge.b)) errors.push(label + '的端点不存在。')
    else if (edge.a === edge.b) errors.push(label + '不能连接同一地点。')
    else if (edge.type === 'two') {
      outgoing.add(edge.a)
      outgoing.add(edge.b)
    } else if (edge.type === 'one' || edge.type === 'fall') outgoing.add(edge.a)
    else if (edge.type !== 'block') errors.push(label + '的类型无效。')
  })
  for (const id of ids) {
    if (!outgoing.has(id)) warnings.push('「' + id + '」没有可通行的出路。')
  }
  return { errors, warnings }
}

export function validateMapDraft(map: Partial<MapDef>): string[] {
  const { errors, warnings } = checkDraft(map)
  return [...errors, ...warnings]
}

function isCustom(map: MapDef | undefined): map is CustomMapRecord {
  return !!map && 'custom' in map && map.custom === true && map.id.startsWith('custom_')
}

export function listCustomMaps(): CustomMapRecord[] {
  try {
    const records = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]')
    if (!Array.isArray(records)) return []
    return records.filter(m => typeof m?.id === 'string' && isCustom(m) &&
      Array.isArray(m.nodes) && Array.isArray(m.edges) && Array.isArray(m.chains) &&
      !checkDraft(m).errors.length)
  } catch {
    return []
  }
}

function persist(records: CustomMapRecord[]) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(records))
  } catch {
    throw new Error('无法写入本地存储，请检查浏览器权限或缩小底图后重试。')
  }
}

export function saveCustomMap(map: CustomMapRecord): CustomMapRecord[] {
  const { errors } = checkDraft(map)
  if (errors.length) throw new Error(errors[0])
  const maps = getMaps()
  const records = listCustomMaps()
  const raw = map.id.trim()
  const base = 'custom_' + (raw.replace(/^custom_/, '') || Date.now().toString(36))
  // An explicit saved ID edits that record. A template ID always creates a copy.
  const taken = new Set([...Object.keys(maps), ...records.map(m => m.id)])
  if (raw === base && (!maps[raw] || isCustom(maps[raw]))) taken.delete(raw)
  let id = base
  for (let i = 2; taken.has(id); i++) id = base + '_' + i
  const saved: CustomMapRecord = { ...map, id, custom: true, updatedAt: Date.now() }
  const next = [saved, ...records.filter(m => m.id !== id)]
  persist(next)
  maps[saved.id] = saved
  return next
}

export function deleteCustomMap(id: string): CustomMapRecord[] {
  const records = listCustomMaps()
  if (!id.startsWith('custom_')) return records
  const next = records.filter(m => m.id !== id)
  if (next.length !== records.length) persist(next)
  const maps = getMaps()
  if (isCustom(maps[id])) delete maps[id]
  return next
}

export function loadCustomMapsIntoEngine(): void {
  const maps = getMaps()
  for (const map of listCustomMaps()) {
    if (!maps[map.id] || isCustom(maps[map.id])) maps[map.id] = map
  }
}
