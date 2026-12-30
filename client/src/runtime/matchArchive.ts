import type { GameView } from '../protocol/types'
import { zh } from '../ui/common/labels'

export interface RoundSnapshot {
  round: number
  phase: string
  step: number
  loc?: string
  servantHp?: number
  servantHpMax?: number
  usurperHp?: number
  usurperHpMax?: number
  kills: number
  spirits: Record<string, number>
  battles: Array<{ loc: string; round: number; over: boolean; why?: string; groups: string[] }>
  logs: string[]
  ts: number
}

export interface ArchivedMatch {
  id: string
  name: string
  mapId: string
  myGroupId: string | null
  myGroupName: string
  myClass: string
  startedAt: number
  updatedAt: number
  finished: boolean
  won: boolean | null
  winnerName?: string
  winnerWhy?: string
  maxRound: number
  kills: number
  snapshots: RoundSnapshot[]
  fullLog: string[]
}

export interface CareerStats {
  totalMatches: number
  finishedMatches: number
  wins: number
  /** Percentage of completed games, from 0 to 100. */
  winRate: number
  totalKills: number
  avgRounds: number
  favoriteClass: string
  byClass: Array<{ cls: string; games: number; wins: number }>
}

const archiveKey = 'dgoMatchArchiveV1'
const limit = 20
const strings = (value: unknown) => Array.isArray(value) && value.every((s) => typeof s === 'string')
// Skip parsing and serializing the entire archive when only unrelated UI state
// changed. Checking the stored value also detects deletions from another tab.
let lastWrite: { raw: string; signature: string } | undefined

function validSnapshot(s: RoundSnapshot) {
  return s && typeof s.phase === 'string' && (s.loc == null || typeof s.loc === 'string')
    && [s.round, s.step, s.kills].every(Number.isFinite)
    && strings(s.logs) && s.spirits && typeof s.spirits === 'object'
    && Object.values(s.spirits).every(Number.isFinite)
    && Array.isArray(s.battles) && s.battles.every((b) =>
      b && typeof b.loc === 'string' && Number.isFinite(b.round) && strings(b.groups)
      && (b.why == null || typeof b.why === 'string'))
}

function validMatch(m: ArchivedMatch) {
  return m && strings([m.id, m.name, m.mapId, m.myGroupName, m.myClass])
    && (m.winnerName == null || typeof m.winnerName === 'string')
    && (m.winnerWhy == null || typeof m.winnerWhy === 'string')
    && [m.updatedAt, m.maxRound, m.kills].every(Number.isFinite)
    && strings(m.fullLog) && Array.isArray(m.snapshots) && m.snapshots.every(validSnapshot)
}

function readStorage() {
  try {
    return localStorage.getItem(archiveKey)
  } catch {
    return null
  }
}

function parseArchive(raw: string | null): ArchivedMatch[] {
  try {
    const data = JSON.parse(raw ?? '[]')
    return Array.isArray(data) ? data.filter(validMatch).slice(0, limit) : []
  } catch {
    return []
  }
}

export function listArchivedMatches(): ArchivedMatch[] {
  return parseArchive(readStorage())
}

export function getArchivedMatch(id: string): ArchivedMatch | null {
  return listArchivedMatches().find((m) => m.id === id) ?? null
}

function save(matches: ArchivedMatch[], signature?: string) {
  // setItem is atomic. Keep the last good archive if even the newest game won't fit.
  for (let count = Math.min(matches.length, limit); count > 0; count--) {
    try {
      const raw = JSON.stringify(matches.slice(0, count))
      localStorage.setItem(archiveKey, raw)
      lastWrite = signature ? { raw, signature } : undefined
      return
    } catch (error) {
      if ((error as Error)?.name !== 'QuotaExceededError') return
    }
  }
}

export function deleteArchivedMatch(id: string): void {
  const matches = listArchivedMatches().filter((m) => m.id !== id)
  if (matches.length) save(matches)
  else clearArchivedMatches()
}

export function clearArchivedMatches(): void {
  lastWrite = undefined
  try {
    localStorage.removeItem(archiveKey)
  } catch {
    // Browsers with storage disabled should still allow play.
  }
}

function outcome(v: GameView) {
  // Current engine sends a group id, older views include a name and reason.
  const winner: GameView['winner'] | string = v.winner
  const detail = typeof winner === 'string' ? undefined : winner
  const id = typeof winner === 'string' ? winner : detail?.group ?? detail?.groupId ?? detail?.id
  const group = v.groups?.find((g) => g.id === id)
    ?? v.groups?.find((g) => g.name === (detail?.name || id))
  const finished = v.phase === 'over' || !!winner
  return {
    finished,
    won: finished && v.me ? (group?.id ?? id) === v.me : null,
    winnerName: detail?.name || group?.name || id,
    winnerWhy: detail?.why,
  }
}

// Player views carry a rolling window of 300 entries. Keep identical consecutive
// messages, and append only the part of the new window that wasn't seen before.
function overlap(previous: string[], incoming: string[]) {
  for (let n = Math.min(previous.length, incoming.length); n > 0; n--) {
    const start = previous.length - n
    if (previous[start] !== incoming[0]) continue
    let i = 1
    while (i < n && previous[start + i] === incoming[i]) i++
    if (i === n) return n
  }
  return 0
}

export function recordMatchSnapshot(v: GameView): void {
  if (!v?.id || v.phase === 'lobby') return
  const me = v.groups?.find((g) => g.id === v.me)
  const servant = me?.units?.s
  const usurper = me?.units?.u
  const round = v.round ?? 0
  const kills = me?.kills ?? 0
  const info = {
    id: v.id, name: v.name || v.id, mapId: v.mapId ?? '',
    myGroupId: v.me ?? null, myGroupName: me?.name || '',
    myClass: servant?.cls || me?.cls || '',
    ...outcome(v),
  }
  const state = {
    round, phase: v.phase, step: v.step ?? 0, loc: me?.loc ?? me?.here ?? undefined,
    servantHp: servant?.hp, servantHpMax: servant?.hpMax ?? servant?.maxHp,
    usurperHp: usurper?.hp, usurperHpMax: usurper?.hpMax ?? usurper?.maxHp,
    kills, spirits: v.spirits ?? {},
    battles: (v.battles ?? []).map((b) => ({
      loc: b.loc, round: b.round, over: b.over, why: b.why, groups: b.groups ?? [],
    })),
  }
  const entries = (v.log ?? []).filter((l) => typeof l?.text === 'string')
  const incoming = entries.map((l) => l.text)
  const raw = readStorage()
  const signature = JSON.stringify([info, state, incoming])
  if (lastWrite?.raw === raw && lastWrite.signature === signature) return

  const matches = parseArchive(raw)
  const previous = matches.find((m) => m.id === v.id && m.myGroupId === info.myGroupId)
  const snapshots = previous?.snapshots ?? []
  const now = Date.now()
  const fullLog = previous?.fullLog ?? []
  const seen = overlap(fullLog, incoming)
  const logs = snapshots.find((s) => s.round === round)?.logs ?? []
  let logRound = round
  for (const [i, entry] of entries.entries()) {
    const header = entry.text.match(/^[—\s]*第\s*(\d+)\s*回合/)
    logRound = entry.r ?? entry.round ?? (header ? Number(header[1]) : logRound)
    if (i < seen) continue
    fullLog.push(entry.text)
    if (logRound === round) logs.push(entry.text)
    else snapshots.find((s) => s.round === logRound)?.logs.push(entry.text)
  }
  const snapshot: RoundSnapshot = { ...state, logs, ts: now }
  const match: ArchivedMatch = {
    ...info, startedAt: previous?.startedAt ?? now, updatedAt: now, maxRound: round, kills,
    snapshots: [...snapshots.filter((s) => s.round < round), snapshot], fullLog,
  }
  save([match, ...matches.filter((m) => m.id !== v.id)], signature)
}

export function computeCareerStats(matches = listArchivedMatches()): CareerStats {
  const classes = new Map<string, CareerStats['byClass'][number]>()
  let finishedMatches = 0, wins = 0, totalKills = 0, rounds = 0
  for (const m of matches) {
    const won = m.finished && m.won === true
    if (m.finished) finishedMatches++
    if (won) wins++
    totalKills += m.kills
    rounds += m.maxRound
    if (!m.myClass) continue
    const row = classes.get(m.myClass) ?? { cls: m.myClass, games: 0, wins: 0 }
    row.games++
    if (won) row.wins++
    classes.set(row.cls, row)
  }
  const byClass = [...classes.values()].sort((a, b) => b.games - a.games)
  return {
    totalMatches: matches.length, finishedMatches, wins, totalKills, byClass,
    winRate: finishedMatches ? wins * 100 / finishedMatches : 0,
    avgRounds: matches.length ? rounds / matches.length : 0,
    favoriteClass: byClass[0]?.cls ?? '',
  }
}

export function exportLogText(v: GameView): string {
  const { winnerName, winnerWhy } = outcome(v)
  return [
    `${v.name || v.id} · 战报`, `${v.mapId ?? ''} · 第${v.round}回合`,
    ...(winnerName ? [`胜者 ${winnerName} ${zh(winnerWhy)}`] : []),
    '', ...(v.log ?? []).map((l) => zh(l.text)),
  ].join('\n')
}

export function exportReplayMarkdown(match: ArchivedMatch): string {
  const lines = [
    `# ${match.name} · 对局回放`, '',
    `${match.mapId} · ${match.myGroupName} · ${zh(match.myClass)} · ${match.maxRound} 回合 · ${match.kills} 击杀`, '',
    match.finished ? `胜者 ${match.winnerName || '无'} ${zh(match.winnerWhy)}` : '进行中',
  ]
  for (const s of match.snapshots) {
    lines.push('', `## 第${s.round}回合 · ${s.loc || '地点未知'}`, '',
      `从者 ${s.servantHp ?? '—'}/${s.servantHpMax ?? '—'} · 御主 ${s.usurperHp ?? '—'}/${s.usurperHpMax ?? '—'} · 击杀 ${s.kills}`, '',
      '灵基 ' + (Object.entries(s.spirits).map(([loc, n]) => `${loc} × ${n}`).join('、') || '无'), '')
    for (const b of s.battles) {
      lines.push(`- ${b.loc} 第${b.round}战斗轮 · ${b.over ? '结束' : '进行中'} ${zh(b.why)}`)
    }
    lines.push('', ...s.logs.map((line) => '- ' + zh(line)))
  }
  return lines.join('\n')
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
