import { create } from 'zustand'
import type { UnitRole } from '../protocol/types'

export type Claim = 'reward' | 'prize' | 'absorb'

interface Interaction {
  selectedCardId: string | null
  selectedTargetRef: string | null
  selectedAbility: { unit: UnitRole; abilityId: string; seg?: number } | null
  draggingCardId: string | null
  hoveredCardId: string | null
  hoveredAbility: { name: string; body: string; type?: string; unit?: string; free?: boolean; swift?: boolean; passive?: boolean } | null
  hoveredUnitRef: string | null
  activeModal: string | null
  logOpen: boolean
  pileView: { unit: UnitRole; kind: 'deck' | 'discard' } | null
  stageLabOpen: boolean
  peekBoard: boolean
  keyModalOpen: boolean
  gmDrawerOpen: boolean
  /** 主持台上选中的小组，中间也看它那场战斗 */
  hostGroup: string | null
  /** 正在领的奖励 */
  claim: Claim | null
  /** 打开了哪个角色的状态面板 */
  unitPanel: UnitRole | null
  trueNameOpen: boolean
  foeAbilityOpen: boolean
  shortcutHelpOpen: boolean
  replayOpen: boolean
}

type Actions = {
  [K in keyof Interaction as `set${Capitalize<K>}`]: (value: Interaction[K]) => void
} & { clearSelection(): void }

export const useInteractionStore = create<Interaction & Actions>((set) => ({
  selectedCardId: null,
  selectedTargetRef: null,
  selectedAbility: null,
  draggingCardId: null,
  hoveredCardId: null,
  hoveredAbility: null,
  hoveredUnitRef: null,
  activeModal: null,
  logOpen: false,
  pileView: null,
  stageLabOpen: false,
  peekBoard: false,
  keyModalOpen: false,
  gmDrawerOpen: false,
  hostGroup: null,
  claim: null,
  unitPanel: null,
  trueNameOpen: false,
  foeAbilityOpen: false,
  shortcutHelpOpen: false,
  replayOpen: false,
  setSelectedCardId: (selectedCardId) => set({ selectedCardId }),
  setSelectedTargetRef: (selectedTargetRef) => set({ selectedTargetRef }),
  setSelectedAbility: (selectedAbility) => set({ selectedAbility }),
  setDraggingCardId: (draggingCardId) => set({ draggingCardId }),
  setHoveredCardId: (hoveredCardId) => set({ hoveredCardId }),
  setHoveredAbility: (hoveredAbility) => set({ hoveredAbility }),
  setHoveredUnitRef: (hoveredUnitRef) => set({ hoveredUnitRef }),
  setActiveModal: (activeModal) => set({ activeModal }),
  setLogOpen: (logOpen) => set({ logOpen }),
  setPileView: (pileView) => set({ pileView }),
  setStageLabOpen: (stageLabOpen) => set({ stageLabOpen }),
  setPeekBoard: (peekBoard) => set({ peekBoard }),
  setKeyModalOpen: (keyModalOpen) => set({ keyModalOpen }),
  setGmDrawerOpen: (gmDrawerOpen) => set({ gmDrawerOpen }),
  setHostGroup: (hostGroup) => set({ hostGroup }),
  setClaim: (claim) => set({ claim }),
  setUnitPanel: (unitPanel) => set({ unitPanel }),
  setTrueNameOpen: (trueNameOpen) => set({ trueNameOpen }),
  setFoeAbilityOpen: (foeAbilityOpen) => set({ foeAbilityOpen }),
  setShortcutHelpOpen: (shortcutHelpOpen) => set({ shortcutHelpOpen }),
  setReplayOpen: (replayOpen) => set({ replayOpen }),
  clearSelection: () => set({
    selectedCardId: null, selectedTargetRef: null, selectedAbility: null, draggingCardId: null,
  }),
}))
