import { create } from 'zustand'
import type {
  ActiveBanner, ActorRendererMode, BattleSpeed, CardReveal, ChainAnimState, FloatingNumber, FlyingCardAnim, GameView, ScreenFlash,
} from '../protocol/types'

interface Presentation {
  displayView: GameView | null
  unitHpOverride: Record<string, number>
  unitMpOverride: Record<string, number>
  floatingNumbers: FloatingNumber[]
  activeBanner: ActiveBanner | null
  flyingCard: FlyingCardAnim | null
  reveal: CardReveal | null
  chainAnimState: ChainAnimState
  screenFlash: ScreenFlash | null
  lastHitUnit: { ref: string; ts: number } | null
  battleRecapUnlocked: boolean
  speed: BattleSpeed
  isAnimating: boolean
  actorMode: ActorRendererMode
  sfxEnabled: boolean
  sfxVolume: number

  setDisplayView(view: GameView | null): void
  setUnitHpOverride(ref: string, value: number): void
  setUnitMpOverride(ref: string, value: number): void
  clearOverrides(): void
  pushFloatingNumber(value: FloatingNumber): void
  removeFloatingNumber(id: string): void
  setActiveBanner(value: ActiveBanner | null): void
  setFlyingCard(value: FlyingCardAnim | null): void
  setChainAnimState(value: ChainAnimState): void
  setScreenFlash(value: ScreenFlash | null): void
  triggerUnitHit(ref: string): void
  setBattleRecapUnlocked(value: boolean): void
  setSpeed(value: BattleSpeed): void
  setIsAnimating(value: boolean): void
  setActorMode(value: ActorRendererMode): void
  setSfxEnabled(value: boolean): void
  setSfxVolume(value: number): void
  resetPresentation(): void
}

const transient = () => ({
  displayView: null, unitHpOverride: {}, unitMpOverride: {}, floatingNumbers: [],
  activeBanner: null, flyingCard: null, reveal: null, chainAnimState: { activeFrameId: null, phase: null },
  screenFlash: null, lastHitUnit: null, battleRecapUnlocked: false, isAnimating: false,
})

export const usePresentationStore = create<Presentation>((set) => ({
  ...transient(),
  speed: 1, actorMode: 'portrait', sfxEnabled: true, sfxVolume: 0.65,
  setDisplayView: (displayView) => set({ displayView }),
  setUnitHpOverride: (ref, value) => set(s => ({ unitHpOverride: { ...s.unitHpOverride, [ref]: value } })),
  setUnitMpOverride: (ref, value) => set(s => ({ unitMpOverride: { ...s.unitMpOverride, [ref]: value } })),
  clearOverrides: () => set({ unitHpOverride: {}, unitMpOverride: {} }),
  pushFloatingNumber: (value) => set(s => ({ floatingNumbers: [...s.floatingNumbers, value] })),
  removeFloatingNumber: (id) => set(s => ({ floatingNumbers: s.floatingNumbers.filter(n => n.id !== id) })),
  setActiveBanner: (activeBanner) => set({ activeBanner }),
  setFlyingCard: (flyingCard) => set({ flyingCard }),
  setChainAnimState: (chainAnimState) => set({ chainAnimState }),
  setScreenFlash: (screenFlash) => set({ screenFlash }),
  triggerUnitHit: (ref) => set({ lastHitUnit: { ref, ts: Date.now() } }),
  setBattleRecapUnlocked: (battleRecapUnlocked) => set({ battleRecapUnlocked }),
  setSpeed: (speed) => set({ speed }),
  setIsAnimating: (isAnimating) => set({ isAnimating }),
  setActorMode: (actorMode) => set({ actorMode }),
  setSfxEnabled: (sfxEnabled) => set({ sfxEnabled }),
  setSfxVolume: (sfxVolume) => {
    if (!Number.isNaN(sfxVolume)) set({ sfxVolume: Math.min(1, Math.max(0, sfxVolume)) })
  },
  resetPresentation: () => set(transient()),
}))
