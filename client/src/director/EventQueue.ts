import type { BattleEvent } from '../protocol/types'

export interface QueuedEvent {
  event: BattleEvent
  mp: Record<string, number>
}

// eventSeq also counts private events belonging to other players. Never wait for gaps.
export class EventQueue {
  private lastSeq = 0
  private pending: QueuedEvent[] = []

  collect(events: BattleEvent[], eventSeq: number) {
    const fresh: BattleEvent[] = []
    for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
      if (event.seq > this.lastSeq) {
        fresh.push(event)
        this.lastSeq = event.seq
      }
    }
    this.lastSeq = Math.max(this.lastSeq, eventSeq)
    return fresh
  }

  get length() { return this.pending.length }
  push(batch: QueuedEvent[]) { this.pending.push(...batch) }
  shift() { return this.pending.shift() }
  reset(seq = 0) {
    this.lastSeq = seq
    this.pending = []
  }
}
