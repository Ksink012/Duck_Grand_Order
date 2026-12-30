import type { LibraryData } from '../protocol/types'

export type LibraryCard = LibraryData['cards'][string]

export const witchPack = '074-魔女杯·完整91池'
// 这两包已经并进完整 91 池，再列一次会重复
const mergedPacks = ['072-魔女杯·明池', '073-魔女杯·暗池']
/** 单人轮抓每人先拿到的张数 */
const SOLO_HAND = 16

export const packOf = (c: LibraryCard) => c.pack || '魔法少女'
export const packList = (cards: LibraryCard[]) =>
  [...new Set(cards.map(packOf))].filter((p) => !mergedPacks.includes(p)).sort()

/** 随机抽卡包，抽到 enough 说够了为止 */
export function drawPacks(all: string[], enough: (picked: string[]) => boolean) {
  const left = [...all], out: string[] = []
  while (left.length && !enough(out)) out.push(...left.splice(Math.floor(Math.random() * left.length), 1))
  return out.sort()
}

/** 单人轮抓的池子：系统按人数随机抽够用的卡包，只从这几包里发牌 */
export function drawSoloPool(library: LibraryCard[], seats: number) {
  // 地点大奖跟着卡包走，但不进轮抓
  const count = (packs: string[]) => library.filter((c) => !c.location && packs.includes(packOf(c))).length
  // 魔女杯一包顶四包，抽到会占掉大半个池子
  const packs = drawPacks(packList(library).filter((p) => p !== witchPack), (picked) => count(picked) >= seats * SOLO_HAND)
  return {
    cards: library.filter((c) => packs.includes(packOf(c))),
    packSize: Math.min(SOLO_HAND, Math.floor(count(packs) / seats)),
  }
}
