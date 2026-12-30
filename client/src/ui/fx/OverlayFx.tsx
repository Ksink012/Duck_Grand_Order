import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { usePresentationStore } from '../../stores/presentation'
import { CardFace } from '../battle/CardFace'
import { zh } from '../common/labels'
import { colorClass } from '../common/uiHelpers'
import type { CardReveal, ScreenFlash } from '../../protocol/types'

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

/** 展示手牌：先翻开亮牌，再把结果接在右边 */
function Reveal({ r, reduced }: { r: CardReveal; reduced: boolean }) {
  const many = r.shown.length > 4
  return (
    <motion.section
      className="card-reveal"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.2 } }}
      transition={{ duration: 0.16 }}
    >
      <h2>{zh(r.name)}</h2>
      <p>{zh(r.by)} 展示手牌{r.to && <> → {zh(r.to)}</>}</p>
      <div className={'reveal-row' + (many ? ' many' : '')}>
        {r.shown.map((c, i) => (
          <motion.div
            key={c.id}
            className={'reveal-card engraved paper ' + colorClass(c.color)}
            initial={reduced ? false : { rotateY: 90, y: 60, opacity: 0 }}
            animate={{ rotateY: 0, y: 0, opacity: 1 }}
            transition={{ duration: 0.36, delay: 0.1 + i * 0.07, ease: 'easeOut' }}
          >
            <CardFace name={c.name} color={c.color} kind={c.kind} />
          </motion.div>
        ))}
        {!!r.lost?.length && (
          <>
            <svg className="reveal-arrow" viewBox="0 0 40 16" aria-hidden="true"><path d="M0 8h34M27 1l8 7-8 7" /></svg>
            {r.lost.map((c) => (
              <motion.div
                key={c.id}
                className={'reveal-card lost engraved paper ' + colorClass(c.color)}
                initial={reduced ? false : { x: 70, opacity: 0 }}
                animate={{ x: 0, y: reduced ? 0 : [0, 0, 26], rotate: reduced ? 0 : [0, 0, 5], opacity: 1, filter: ['grayscale(0)', 'grayscale(0)', 'grayscale(0.85)'] }}
                transition={{ duration: 0.9, times: [0, 0.5, 1], ease: 'easeOut' }}
              >
                <CardFace name={c.name} color={c.color} kind={c.kind} />
              </motion.div>
            ))}
          </>
        )}
      </div>
      {r.note && (
        <motion.strong
          key={r.note}
          initial={reduced ? false : { scale: 1.35, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 0.24, delay: r.lost?.length ? 0.4 : 0.05 }}
        >
          {zh(r.note)}
        </motion.strong>
      )}
    </motion.section>
  )
}

export function OverlayFx() {
  const state = usePresentationStore()
  const reduced = useReducedMotion()
  const { floatingNumbers, flyingCard: c, activeBanner: b, reveal, speed } = state
  const flash = cueFlash(state)
  return (
    <div className="fx" aria-hidden>
      <AnimatePresence>{reveal && <Reveal key="reveal" r={reveal} reduced={!!reduced} />}</AnimatePresence>
      <AnimatePresence>
        {!reduced && flash && (
          <motion.div
            key={flash.id}
            className={'screen-flash ' + flash.tone}
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, Math.min(1, flash.intensity), 0] }}
            exit={{ opacity: 0, transition: { duration: 0.08 } }}
            transition={{
              duration: (['ultimate', 'truth', 'spirit'].includes(flash.tone) ? 0.64 : 0.36) / speed,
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
            initial={reduced ? false : { y: '0%', scale: 0.74 }}
            animate={reduced ? { y: '-50%', scale: 1 } : {
              y: ['0%', '-38%', '-50%', '-68%'],
              scale: [0.74, 1.26, 1, 1],
            }}
            exit={reduced ? { opacity: 0, transition: { duration: 0 } } : {
              y: '-140%', opacity: [1, 1, 0], transition: { duration: 0.7 / speed },
            }}
            transition={{ duration: 0.48 / speed, times: [0, 0.18, 0.4, 1], ease: 'easeOut' }}
          >
            {n.kind === 'dmg' && /^\d+$/.test(n.text) ? '-' : ''}
            {zh(n.text)}
          </motion.strong>
        ))}
      </AnimatePresence>
      <AnimatePresence>
        {!reduced && c && (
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
        {b?.big ? (
          <motion.h2
            key={b.id}
            className="big-word"
            initial={reduced ? false : { opacity: 0, scale: 1.7, letterSpacing: '0.5em' }}
            animate={{ opacity: 1, scale: 1, letterSpacing: '0.1em' }}
            exit={{ opacity: 0, scale: reduced ? 1 : 1.06, transition: { duration: 0.22 / speed } }}
            transition={{ duration: reduced ? 0 : 0.42 / speed, delay: reduced ? 0 : 0.55 / speed, ease: [0.16, 1, 0.3, 1] }}
          >
            {zh(b.title)}
          </motion.h2>
        ) : b && (
          <motion.div
            key={b.id}
            className={'event brass-corners ' + b.tone + (b.high ? ' high' : '')}
            initial={reduced ? false : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.16 / speed, ease: 'easeOut' }}
          >
            <h2>{zh(b.title)}</h2>
            {b.subtitle && <span>{zh(b.subtitle)}</span>}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
