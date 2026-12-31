import type { ChainMode, SessionAPI, SoloGameOptions, UnitRole } from '../protocol/types'
import { director } from '../director/Director'
import { useAuthoritativeStore as authority } from '../stores/authoritative'
import { usePresentationStore } from '../stores/presentation'
import { audioManager } from './AudioManager'
import { drawSoloPool, type LibraryCard } from './cardPacks'
import { getEngines, getMaps, hasEngines, loadSeedLibrary, type DraftState, type GameState } from './engineBridge'
import { noteLocalDraft, noteLocalGame } from './playStyle'
import { clearSavedSession, saveLocalDraft, saveLocalGame, type SavedLocalDraft, type SavedLocalGame } from './sessionPersistence'

type Action = Record<string, any>
type DraftOptions = Pick<SoloGameOptions, 'playerCount' | 'mapId'>

function report(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? error.message : error
  authority.getState().setError(String(message))
}

function fillBuilds(draft: DraftState) {
  const { E } = getEngines()
  draft.seats.forEach((seat, index) => {
    const build = seat.build ?? {}
    if (!seat.kept?.length || !build.clsFixed) throw new Error('请先完成职阶分配和保留')
    if (build.submitted && !E.validateBuild(draft, index, build).length) return

    // The engine's botBuild can allocate fewer than six blue cards. Preserve
    // the assigned class and use a balanced legal fallback for incomplete seats.
    const attrs: Record<string, number> = { str: 0, end: 0, agi: 0, mag: 0, luk: 0 }
    const keys = Object.keys(attrs)
    for (let i = 0; i < E.servantPoints(build); i++) attrs[keys[i % keys.length]]++
    const completed = {
      ...build, attrs, tactic: { r: 8, g: 8, b: 8 },
      trueName: draft.cards[seat.kept[0]].character,
      berserkColor: build.berserkColor || 'r', casterOpt: build.casterOpt || '2', submitted: true,
    }
    const errors = E.validateBuild(draft, index, completed)
    if (errors.length) throw new Error(errors.join('；'))
    seat.build = completed
  })
  if (draft.phase === 'building') E.act(draft, 0, { type: 'noop' })
}

export class LocalSession implements SessionAPI {
  readonly mode = 'local'
  private gameState: GameState | null = null
  private draftState: DraftState | null = null
  private role: UnitRole = 's'
  private mapId = 'chains'
  private generation = 0
  private botRun = 0
  private timer?: ReturnType<typeof setTimeout>

  startQuickSolo(opts: SoloGameOptions = {}) { return this.startDraft(opts, true) }
  startLocalDraft(opts: DraftOptions = {}) { return this.startDraft(opts, false) }

  private async startDraft(opts: SoloGameOptions, quick: boolean) {
    this.disconnect()
    const generation = this.generation
    const store = authority.getState()
    store.resetSession()
    store.setSession({ mode: this.mode })
    director.reset()
    store.setBusy(true)
    try {
      const { E, R } = getEngines()
      const library = await loadSeedLibrary()
      if (generation !== this.generation) return
      const seats = opts.playerCount ?? 4
      if (!Number.isInteger(seats) || seats < 2 || seats > R.classes.length) throw new Error('参战组数无效')
      const { cards, packSize } = drawSoloPool(Object.values<LibraryCard>(library.cards), seats)
      this.mapId = opts.mapId ?? 'chains'
      const draft = E.newDraft({
        cards, config: { seats, packSize, leftover: 'discard', rateWindow: false, manualRounds: false },
        seatsInit: Array.from({ length: seats }, (_, i) => ({
          name: i === 0 ? '玩家' : 'AI ' + i, bot: i !== 0,
        })),
      })
      E.start(draft)
      this.draftState = draft
      if (quick) {
        // autoForSeat drives the human seat. The engine advances the other seats.
        for (let i = 0; i < 100 && !['building', 'done'].includes(draft.phase); i++) {
          E.autoForSeat(draft, 0, 'bot')
        }
        this.beginGame(opts)
      } else {
        this.syncRoom()
        audioManager.play('draftNewPack')
      }
    } catch (error) {
      if (generation === this.generation) report(error)
    } finally {
      if (generation === this.generation) store.setBusy(false)
    }
  }

  private syncRoom() {
    const draft = this.draftState
    if (!draft) return
    const view = getEngines().E.viewFor(draft, 0, false)
    const hand = view.packs?.[view.holder?.[0]]
    authority.getState().setSession({
      mode: this.mode, roomId: draft.id,
      roomView: { ...view, seat: 0, hand, kept: view.seats?.[0].kept, build: view.seats?.[0].build },
    })
    saveLocalDraft(draft, this.mapId, authority.getState().account?.name ?? null)
    noteLocalDraft(draft)
  }

  roomAct(action: Action) { return this.localDraftAct(action) }

  async localDraftAct(action: Action) {
    const draft = this.draftState
    authority.getState().setError(null)
    try {
      if (!draft || this.gameState) throw new Error('当前没有进行中的轮抓')
      const { E } = getEngines()
      const pick = draft.pickNo
      if (action.type === 'auto') E.autoForSeat(draft, 0, 'bot')
      else E.act(draft, 0, action)
      this.syncRoom()
      if (action.type === 'pick') audioManager.play('draftPick')
      if (pick !== draft.pickNo) audioManager.play('draftNewPack')
    } catch (error) {
      // DraftScreen waits for a successful build submission before starting.
      report(error)
      throw error
    }
  }

  async startGameFromLocalDraft(opts: SoloGameOptions = {}) {
    authority.getState().setError(null)
    try { this.beginGame(opts) } catch (error) { report(error) }
  }

  private beginGame(opts: SoloGameOptions) {
    const draft = this.draftState
    if (!draft || !['building', 'done'].includes(draft.phase)) throw new Error('请先完成轮抓')
    fillBuilds(draft)
    const { Gm } = getEngines()
    const usurpers = draft.seats.map((_, i) =>
      i === 0 && opts.usurper
        ? structuredClone(opts.usurper)
        : {
            name: '御主',
            attrs: { str: 1, end: 1, mag: 1, act: 2 },
            style: ['r', 'g', 'b'][i % 3],
          },
    )
    const { groups, pool, prizes } = Gm.groupsFromDraft(draft, usurpers, Math.floor(Math.random() * 1e6))
    const count = Math.min(groups.length, Math.max(2, opts.playerCount ?? groups.length))
    for (const other of groups.splice(count)) {
      pool.push(...other.servant.abilities.filter((a: { type: string }) => a.type !== 'class'))
    }
    const mapId = opts.mapId ?? this.mapId
    const game = Gm.newGame({
      id: 'local-' + Date.now().toString(36), name: '单人对战',
      mapId: Object.hasOwn(getMaps(), mapId) ? mapId : 'chains', groups, pool, prizes,
    })
    const mode = opts.mode ?? 'su'
    game.chainMode = opts.chainMode ?? 'auto'
    game.groups.forEach((group, i) => {
      group.bot = { s: i !== 0 || !mode.includes('s'), u: i !== 0 || !mode.includes('u') }
    })
    game.solo = { group: 'g0', roles: mode === 'su' ? ['s', 'u'] : [mode] }
    Gm.placeStarts(game, opts.start)
    Gm.act(game, { gm: true }, { type: 'start' })
    this.gameState = game
    this.role = mode === 'u' ? 'u' : 's'
    authority.getState().setSession({
      mode: this.mode, role: this.role, gameId: game.id, roomId: null, roomView: null, token: null,
    })
    this.syncView()
    this.scheduleBots()
  }

  private syncView() {
    if (!this.gameState) return
    // viewFor shares card and log objects with the mutable engine.
    const view = structuredClone(getEngines().Gm.viewFor(this.gameState, 'g0', this.role))
    authority.getState().setGameView(view)
    director.ingest(view)
    saveLocalGame(this.gameState, this.role, this.mapId, authority.getState().account?.name ?? null)
    noteLocalGame(this.gameState)
  }

  restore(saved: SavedLocalGame | SavedLocalDraft): boolean {
    if (!hasEngines()) return false
    try {
      this.disconnect()
      director.reset()
      if (saved.kind === 'game' && saved.gameState?.id) {
        this.gameState = saved.gameState
        this.role = saved.role === 'u' ? 'u' : 's'
        this.mapId = saved.mapId || (saved.gameState as GameState & { mapId?: string }).mapId || 'chains'
        authority.getState().setSession({
          mode: this.mode, role: this.role, gameId: this.gameState.id, roomId: null, roomView: null, token: null,
        })
        this.syncView()
        this.scheduleBots()
        return true
      }
      if (saved.kind === 'draft' && saved.draftState?.id) {
        this.draftState = saved.draftState
        this.mapId = saved.mapId || 'chains'
        this.syncRoom()
        return true
      }
    } catch {
      clearSavedSession()
    }
    return false
  }

  async act(action: Action) {
    authority.getState().setError(null)
    try {
      if (!this.gameState) throw new Error('当前没有进行中的对局')
      getEngines().Gm.act(this.gameState, { group: 'g0', role: this.role }, action)
      this.syncView()
      this.scheduleBots()
    } catch (error) { report(error) }
  }

  setChainMode(mode: ChainMode) { return this.act({ type: 'setChainMode', mode }) }

  scheduleBots() {
    clearTimeout(this.timer)
    const run = ++this.botRun
    const game = this.gameState
    if (!game) return
    let remaining = 512
    const schedule = () => {
      if (run !== this.botRun || game.phase === 'over') return
      if (director.isBusy()) {
        void director.whenIdle().then(schedule)
        return
      }
      const delay = (180 + Math.random() * 140) / usePresentationStore.getState().speed
      this.timer = setTimeout(() => {
        if (run !== this.botRun) return
        if (director.isBusy()) return schedule()
        try {
          if (--remaining < 0) throw new Error('AI 连续操作过多，已暂停')
          if (!getEngines().Gm.botAct(game)) {
            if (game.phase === 'end') {
              getEngines().Gm.act(game, { gm: true }, { type: 'advance' })
              this.syncView()
              schedule()
            }
            return
          }
          this.syncView()
          schedule()
        } catch (error) { report(error) }
      }, delay)
    }
    schedule()
  }

  disconnect() {
    this.generation++
    this.botRun++
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.gameState) noteLocalGame(this.gameState, true)
    this.gameState = null
    this.draftState = null
  }
}

export const localSession = new LocalSession()
