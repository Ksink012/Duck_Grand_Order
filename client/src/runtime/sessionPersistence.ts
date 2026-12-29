import type { UnitRole } from '../protocol/types'
import type { DraftState, GameState } from './engineBridge'

const STORAGE_KEY = 'dgoActiveSessionV1'
const LOBBY_TAB_KEY = 'dgoLobbyTabV1'
const EXPLICIT_LOBBY_KEY = 'dgoExplicitLobbyV1'

export type SavedLocalGame = {
  mode: 'local'
  kind: 'game'
  role: UnitRole
  mapId: string
  accountName?: string | null
  gameState: GameState
}

export type SavedLocalDraft = {
  mode: 'local'
  kind: 'draft'
  mapId: string
  accountName?: string | null
  draftState: DraftState
}

export type SavedRemoteConnection = {
  channel: 'room' | 'game'
  id: string
  token?: string
  key?: string
  role?: UnitRole
  seat?: number
}

export type SavedRemoteSession = {
  mode: 'remote'
  accountName?: string | null
  connection: SavedRemoteConnection
}

export type SavedSession = SavedLocalGame | SavedLocalDraft | SavedRemoteSession

function writeRaw(payload: SavedSession): boolean {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(payload))
    globalThis.localStorage?.removeItem(EXPLICIT_LOBBY_KEY)
    return true
  } catch {
    return false
  }
}

export function saveLocalGame(gameState: GameState, role: UnitRole, mapId: string, accountName?: string | null) {
  const raw = gameState as GameState & { history?: unknown[] }
  const compact = {
    ...raw,
    history: Array.isArray(raw.history) ? raw.history.slice(-3) : [],
  } as GameState
  if (!writeRaw({ mode: 'local', kind: 'game', role, mapId, accountName: accountName ?? null, gameState: compact })) {
    writeRaw({
      mode: 'local',
      kind: 'game',
      role,
      mapId,
      accountName: accountName ?? null,
      gameState: { ...raw, history: [] } as GameState,
    })
  }
}

export function saveLocalDraft(draftState: DraftState, mapId: string, accountName?: string | null) {
  writeRaw({ mode: 'local', kind: 'draft', mapId, accountName: accountName ?? null, draftState })
}

export function saveRemoteConnection(connection: SavedRemoteConnection, accountName?: string | null) {
  writeRaw({ mode: 'remote', accountName: accountName ?? null, connection })
}

export function loadSavedSession(): SavedSession | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as SavedSession | null
    if (!parsed || (parsed.mode !== 'local' && parsed.mode !== 'remote')) return null
    return parsed
  } catch {
    return null
  }
}

export function clearSavedSession(explicitLobby = false) {
  try {
    globalThis.localStorage?.removeItem(STORAGE_KEY)
    if (explicitLobby) globalThis.localStorage?.setItem(EXPLICIT_LOBBY_KEY, '1')
  } catch {
    /* ignore storage errors */
  }
}

export function isExplicitLobby(): boolean {
  try {
    return globalThis.localStorage?.getItem(EXPLICIT_LOBBY_KEY) === '1'
  } catch {
    return false
  }
}

export function clearExplicitLobby() {
  try {
    globalThis.localStorage?.removeItem(EXPLICIT_LOBBY_KEY)
  } catch {
    /* ignore storage errors */
  }
}

export function saveLobbyTab(tab: 'solo' | 'online') {
  try {
    globalThis.localStorage?.setItem(LOBBY_TAB_KEY, tab)
  } catch {
    /* ignore storage errors */
  }
}

export function loadLobbyTab(): 'solo' | 'online' {
  try {
    return globalThis.localStorage?.getItem(LOBBY_TAB_KEY) === 'online' ? 'online' : 'solo'
  } catch {
    return 'solo'
  }
}
