import type { ChainMode, GameView, MapDef, RoomView, UnitRole } from '../protocol/types'

// The classic scripts expose additional untyped helpers used by the rule and card UIs.
type LegacyModule = Record<string, any>
export interface DraftState {
  id: string
  phase: string
  pickNo: number
  cards: Record<string, { character: string }>
  seats: Array<{ bot: boolean; kept?: string[]; build?: LegacyModule }>
}
export interface GameState {
  id: string
  phase: string
  chainMode: ChainMode
  groups: Array<{ bot: { s: boolean; u: boolean } }>
  solo?: { group: string; roles: UnitRole[] }
}
interface DraftEngine extends LegacyModule {
  newDraft(options: { cards: unknown[]; config: LegacyModule; seatsInit: { name: string; bot: boolean }[] }): DraftState
  start(state: DraftState): void
  act(state: DraftState, seat: number, action: LegacyModule): void
  autoForSeat(state: DraftState, seat: number, source?: string): void
  viewFor(state: DraftState, seat: number, gm: boolean): RoomView
  validateBuild(state: DraftState, seat: number, build: LegacyModule): string[]
  servantPoints(build: LegacyModule): number
}
interface GameSetup {
  groups: LegacyModule[]
  pool: LegacyModule[]
  prizes: LegacyModule[]
}
interface GameEngine extends LegacyModule {
  MAPS: Record<string, MapDef>
  groupsFromDraft(draft: DraftState, usurpers: LegacyModule[] | null, seed: number): GameSetup
  newGame(options: GameSetup & { id: string; name: string; mapId: string }): GameState
  act(game: GameState, who: { gm: true } | { group: string; role: UnitRole }, action: LegacyModule): void
  botAct(game: GameState): LegacyModule | null
  viewFor(game: GameState, group: string, role: UnitRole): GameView
}

interface EngineHost {
  SGParser?: LegacyModule
  SGRules?: LegacyModule
  SGEngine?: DraftEngine
  SGMaps?: { MAPS: Record<string, MapDef> }
  SGScripts?: LegacyModule
  SGAnalyze?: LegacyModule
  SGChain?: LegacyModule
  SGGame?: GameEngine
  SGStyle?: LegacyModule
}

function readGlobals() {
  const host = (typeof window === 'undefined' ? globalThis : window) as EngineHost
  const { SGParser, SGRules, SGEngine, SGMaps, SGScripts, SGAnalyze, SGChain, SGGame, SGStyle } = host
  return { SGParser, SGRules, SGEngine, SGMaps, SGScripts, SGAnalyze, SGChain, SGGame, SGStyle }
}

export function getEngines() {
  const globals = readGlobals()
  if (!Object.values(globals).every(Boolean)) throw new Error('游戏引擎尚未加载完成')
  const { SGParser, SGRules, SGEngine, SGMaps, SGScripts, SGAnalyze, SGChain, SGGame, SGStyle } =
    globals as Required<EngineHost>
  return {
    SGParser, SGRules, SGEngine, SGMaps, SGScripts, SGAnalyze, SGChain, SGGame, SGStyle,
    // Match engine/browser.js for callers shared with the classic app.
    Parser: SGParser, R: SGRules, E: SGEngine, Maps: SGMaps, SC: SGScripts,
    AN: SGAnalyze, Chain: SGChain, Gm: SGGame, Style: SGStyle,
  }
}

export function hasEngines(): boolean {
  return Object.values(readGlobals()).every(Boolean)
}

export function getMaps(): Record<string, MapDef> {
  const { SGMaps, SGGame } = readGlobals()
  return SGMaps?.MAPS ?? SGGame?.MAPS ?? {}
}

let seedRequest: Promise<any> | undefined

export function loadSeedLibrary(): Promise<any> {
  return seedRequest ??= fetch('/engine/seed-library.json').then(response => {
    if (!response.ok) throw new Error(`素材库加载失败 (HTTP ${response.status})`)
    return response.json()
  }).catch(error => {
    seedRequest = undefined
    throw error
  })
}
