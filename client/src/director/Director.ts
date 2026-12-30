import type { GameView, StageAPI, UnitView } from '../protocol/types'
import { useAuthoritativeStore } from '../stores/authoritative'
import { usePresentationStore as presentation } from '../stores/presentation'
import { EventQueue, type QueuedEvent } from './EventQueue'
import { isAnimated, playSequence, timeScale } from './sequences'

function postBattle(view: GameView | null) {
  return !!view?.battles.some(b => b.over || Object.keys(b.post ?? {}).length > 0)
}

function visibleUnits(view: GameView) {
  // The engine omits units for unseen opponents.
  const units = new Map<string, UnitView>()
  for (const group of view.groups) {
    if (group.units) for (const unit of Object.values(group.units)) {
      if (unit) units.set(unit.ref, unit)
    }
  }
  return units
}

function holdVitals(previous: GameView, next: GameView, batch: QueuedEvent[]) {
  const ui = presentation.getState()
  const hp = { ...ui.unitHpOverride }
  const mp = { ...ui.unitMpOverride }
  const before = visibleUnits(previous)
  for (const { event } of batch) {
    if (event.type !== 'DAMAGE_DEALT') continue
    const { target, before: initial } = event.payload
    const value = initial ?? before.get(target)?.hp
    if (typeof value === 'number') hp[target] ??= value
  }
  // MP has no dedicated engine event. Bind each visible delta to its actor's first
  // cue in this snapshot, or the first impact if the source is private.
  for (const [ref, unit] of visibleUnits(next)) {
    const old = before.get(ref)?.mp
    if (old == null || unit.mp == null || old === unit.mp) continue
    const cue = batch.find(({ event: { payload: p } }) =>
      [p.srcUnit, p.from, p.unit, p.target].includes(ref))
      ?? batch.find(({ event }) => event.type === 'DAMAGE_DEALT') ?? batch[0]
    if (!cue) continue
    mp[ref] ??= old
    cue.mp[ref] = unit.mp
  }
  return { unitHpOverride: hp, unitMpOverride: mp }
}

export class Director {
  private stage: StageAPI | null = null
  private latest: GameView | null = null
  private queue = new EventQueue()
  private timer?: ReturnType<typeof setTimeout>
  private current?: QueuedEvent
  private waiters = new Set<() => void>()
  private endings = 0
  private pendingDefeats = new Set<string>()

  // syncBattle calls setDead immediately. Delay that flag until the defeat
  // clip, otherwise the stage starts it before the preceding hit.
  private display(view: GameView) {
    if (!this.pendingDefeats.size && !this.endings) return view
    const groups = view.groups.map(group => {
      if (!group.units) return group
      const { s, u } = group.units
      const hold = (unit: UnitView) => unit?.dead && this.pendingDefeats.has(unit.ref)
        ? { ...unit, dead: false } : unit
      return { ...group, units: { s: hold(s), u: hold(u) } }
    })
    const settling = this.endings > 0 && view.phase === 'over'
    return {
      ...view, groups, winner: settling ? null : view.winner,
      phase: settling ? 'battle' as const : view.phase,
    }
  }

  attachStage(stage: StageAPI | null) { this.stage = stage }
  isBusy() { return !!this.current || this.queue.length > 0 }

  whenIdle(): Promise<void> {
    if (!this.isBusy()) return Promise.resolve()
    return new Promise(resolve => this.waiters.add(resolve))
  }

  ingest(nextView: GameView) {
    const previous = this.latest
    if (!previous || previous.id !== nextView.id || previous.me !== nextView.me) {
      this.snap(nextView)
      return
    }
    const fresh = this.queue.collect(nextView.events, nextView.eventSeq)
    const roundStart = fresh.map(event => event.type).lastIndexOf('ROUND_START')
    const jumped = previous.round !== nextView.round || previous.phase !== nextView.phase || roundStart >= 0
    if (jumped) {
      // Drop obsolete cues without waking whenIdle waiters ahead of the new batch.
      this.cancelPlayback(nextView)
      presentation.setState({
        activeBanner: null, screenFlash: null, lastHitUnit: null, flyingCard: null, reveal: null, floatingNumbers: [],
        unitHpOverride: {}, unitMpOverride: {}, chainAnimState: { phase: null, activeFrameId: null },
      })
    }
    const batch: QueuedEvent[] = fresh.slice(Math.max(0, roundStart)).filter(isAnimated).map(event => ({ event, mp: {} }))
    if (fresh.length - Math.max(0, roundStart) + this.queue.length + Number(!!this.current) > 15) {
      this.snap(nextView)
      return
    }
    // SSE can echo the REST action while its hit is still in flight. Preserve the
    // existing queue on such a refresh, including when it contains a new ask.
    if (!batch.length && !this.isBusy()) {
      this.snap(nextView, postBattle(nextView) || presentation.getState().battleRecapUnlocked)
      return
    }

    this.latest = nextView
    for (const { event } of batch) {
      if (event.type === 'BATTLE_END') this.endings++
      if (event.type === 'UNIT_DEFEATED') this.pendingDefeats.add(event.payload.unit)
    }
    const locked = this.endings > 0 || batch.some(x => x.event.type === 'BATTLE_START')
    this.queue.push(batch)
    presentation.setState({
      displayView: this.display(nextView), isAnimating: true,
      ...holdVitals(previous, nextView, batch),
      ...(locked ? { battleRecapUnlocked: false } : {}),
    })
    if (!this.current) this.advance()
  }

  private advance() {
    const item = this.current = this.queue.shift()
    if (!item || !this.latest) {
      this.snap(this.latest, presentation.getState().battleRecapUnlocked || postBattle(this.latest))
      return
    }
    const scale = timeScale(this.latest)
    if (item.event.type === 'DAMAGE_DEALT') {
      // Stage actors signal contact at 3/8 of the hit clip. Keep a deadline
      // for headless playback, detached actors and paused render loops.
      const durationMs = 400 * scale
      let fired = false
      const onImpact = () => {
        if (fired || this.current !== item) return
        fired = true
        clearTimeout(this.timer)
        this.impact(item, scale)
      }
      this.timer = setTimeout(onImpact, durationMs * 0.45)
      try {
        this.stage?.playActorClip(item.event.payload.target, 'hit', { durationMs, onImpact })
      } catch (error) { console.warn('Hit clip unavailable', error) }
    } else {
      this.impact(item, scale)
    }
  }

  private impact(item: QueuedEvent, scale: number) {
    if (this.current !== item || !this.latest) return
    const { event, mp } = item
    const { target, after } = event.payload
    const reveal = event.type === 'UNIT_DEFEATED' && this.pendingDefeats.delete(event.payload.unit)
    const displayView = reveal ? this.display(this.latest) : undefined
    presentation.setState(ui => ({
      ...(displayView && { displayView }),
      unitMpOverride: { ...ui.unitMpOverride, ...mp },
      unitHpOverride: event.type === 'DAMAGE_DEALT' && typeof after === 'number'
        ? { ...ui.unitHpOverride, [target]: after } : ui.unitHpOverride,
    }))
    if (this.current !== item) return
    let duration = 0
    try {
      duration = playSequence(event, this.stage, this.latest, scale)
    } catch (error) {
      // A stage being disposed must never strand local bots or lock a recap.
      console.warn('Stage cue failed', event.type, error)
    }
    if (this.current !== item) return
    this.timer = setTimeout(() => {
      if (this.current !== item) return
      const unlock = event.type === 'BATTLE_END' && --this.endings === 0
      presentation.setState({
        activeBanner: null, screenFlash: null, flyingCard: null, reveal: null, floatingNumbers: [],
        ...(unlock && this.latest ? { battleRecapUnlocked: true, displayView: this.display(this.latest) } : {}),
      })
      if (this.current === item) this.advance()
    }, duration)
  }

  private cancelPlayback(view: GameView | null) {
    clearTimeout(this.timer)
    this.timer = undefined
    this.current = undefined
    this.endings = 0
    this.pendingDefeats.clear()
    this.queue.reset(view ? Math.max(view.eventSeq, ...view.events.map(e => e.seq)) : 0)
  }

  private snap(view: GameView | null, unlocked = postBattle(view)) {
    this.cancelPlayback(view)
    this.latest = view
    const waiting = this.waiters
    this.waiters = new Set()
    presentation.setState({
      displayView: view, battleRecapUnlocked: unlocked, isAnimating: false,
      unitHpOverride: {}, unitMpOverride: {}, activeBanner: null, flyingCard: null, reveal: null,
      screenFlash: null, floatingNumbers: [], chainAnimState: { phase: null, activeFrameId: null },
    })
    waiting.forEach(resolve => resolve())
  }

  skip() {
    this.snap(useAuthoritativeStore.getState().gameView, true)
    this.stage?.cameraRestore()
  }

  reset() { this.snap(null) }
}

export const director = new Director()
