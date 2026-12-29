import { AnimatePresence, motion } from 'motion/react'
import { usePresentationStore } from '../../stores/presentation'
import { CardFace } from '../battle/CardFace'
import { zh } from '../common/labels'
import { colorClass } from '../common/uiHelpers'
import type { ScreenFlash } from '../../protocol/types'

// Older sequences expose guards and noble resolutions without a separate flash.
function cueFlash(state: ReturnType<typeof usePresentationStore.getState>): ScreenFlash | null {
  const { screenFlash, floatingNumbers, displayView, chainAnimState, isAnimating } = state
  if (screenFlash) return screenFlash
  const guard = floatingNumbers.find((n) => n.kind === 'miss')
  if (guard) return { id: guard.id, tone: 'guard', intensity: 0.58 }
  if (!isAnimating || !displayView?.events?.length) return null
  const latest = displayView.events.at(-1)
  const event =
    chainAnimState.phase === 'resolve' && chainAnimState.activeFrameId
      ? [...displayView.events]
          .reverse()
          .find((e) => e.type === 'CHAIN_RESOLVE' && e.payload.frameId === chainAnimState.activeFrameId)
      : latest?.type === 'ULTIMATE'
        ? latest
        : null
  if (!event) return null
  const p = event.payload
  const source = displayView.groups.find((g) => g.id === p.srcGroup)
  const noble = Object.values(source?.units ?? {}).some((u) =>
    u.abilities?.some((a) => a.type === 'noble' && a.name === p.name),
  )
  if (event.type !== 'ULTIMATE' && !p.ultimate && !['ultimate', 'noble'].includes(p.kind) && !noble)
    return null
  return { id: 'ultimate-' + event.seq, tone: 'ultimate', intensity: 0.85 }
}

export function OverlayFx() {
  const state = usePresentationStore()
  const { floatingNumbers, flyingCard: c, activeBanner: b, speed } = state
  const flash = cueFlash(state)
  return (
    <div className="fx" aria-hidden>
      <AnimatePresence>
        {flash && (
          <motion.div
            key={flash.id}
            className={'screen-flash ' + flash.tone}
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, Math.min(1, flash.intensity), 0] }}
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            transition={{
              duration: (flash.tone === 'ultimate' ? 0.64 : 0.36) / speed,
              times: [0, 0.18, 1],
            }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {floatingNumbers.map((n) => (
          <motion.strong
            className={'float ' + n.kind}
            key={n.id}
            style={{ left: n.x, top: n.y, color: n.kind === 'miss' ? 'var(--gold)' : n.color }}
            initial={{ x: '-50%', y: '-50%', scale: 0.52 }}
            animate={{ y: ['-50%', '-108%', '-98%', '-118%'], scale: [0.52, 1.5, 1, 1] }}
            exit={{ y: '-190%', opacity: [1, 1, 0], transition: { duration: 0.7 / speed } }}
            transition={{ duration: 0.58 / speed, times: [0, 0.22, 0.43, 1] }}
          >
            {n.kind === 'dmg' && /^\d+$/.test(n.text) ? '-' : ''}
            {zh(n.text)}
          </motion.strong>
        ))}
      </AnimatePresence>
      <AnimatePresence>
        {c && (
          <motion.div
            key={c.id}
            className={'flight engraved paper ' + colorClass(c.color) + (c.isResponse ? ' counter' : '')}
            initial={{ x: c.fromX, y: c.fromY, rotateY: -48, rotate: c.isResponse ? 19 : -19, scale: 0.53 }}
            animate={{
              x: c.toX,
              y: [c.fromY, Math.min(c.fromY, c.toY) - 52, c.toY],
              rotateY: 0,
              rotate: c.isResponse ? 5 : -4,
              scale: [0.53, 1.12, 1],
            }}
            exit={{ scale: 0.85, opacity: 0, y: c.toY - 26, transition: { duration: 0.14 / speed } }}
            transition={{ duration: c.durationMs / 1000, ease: 'easeOut' }}
          >
            <CardFace {...c} />
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {b && (
          <motion.div
            key={b.id}
            className={'event ' + b.tone}
            initial={{ clipPath: 'inset(-8px 50%)' }}
            animate={{ clipPath: 'inset(-8px -8px)' }}
            exit={{ clipPath: 'inset(-8px 50%)' }}
            transition={{ duration: 0.21 / speed, ease: 'easeInOut' }}
          >
            <h2>{zh(b.title)}</h2>
            {zh(b.subtitle)}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
