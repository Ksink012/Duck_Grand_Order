import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion, useReducedMotion } from 'motion/react'
import type { RoomView } from '../../protocol/types'
import { audioManager } from '../../runtime/AudioManager'
import { zh } from '../common/labels'
import { classIconUrl } from '../common/uiHelpers'

interface Fight { k: number; cls: string; win: number; rolls: { seat: number; name: string; r: number }[] }
export interface ClassDraftEvent {
  n: number
  rounds: Fight[]
  result: { seat: number; name: string; cls: string; wish: number }[]
}
export const classDraftOf = (d: RoomView): ClassDraftEvent | undefined =>
  (d.events ?? []).filter((e: { type: string }) => e.type === 'classDraft').at(-1)

/** 职阶分配：抢同一个职阶的人逐场掷 1～100，点数大的拿走；最后亮出自己的职阶 */
export function ClassRoll({ event, seat, close }: { event: ClassDraftEvent; seat: number | null; close: () => void }) {
  const fights = event.rounds.filter((r) => r.rolls.length > 1)
  const mine = event.result.find((x) => x.seat === seat)
  const reduced = !!useReducedMotion()
  const [at, setAt] = useState(0)
  // 掷的过程里是乱跳的数；null 是定下来了
  const [roll, setRoll] = useState<{ at: number; nums: number[] | null }>({ at: -1, nums: [] })
  const nums = roll.at === at ? roll.nums : []
  const fight = fights[at]
  const next = () => (at < fights.length - (mine ? 0 : 1) ? setAt(at + 1) : close())

  useEffect(() => {
    if (!fight) {
      if (!mine) return close()
      audioManager.play('trueNameOk')
      const done = setTimeout(close, 3000)
      return () => clearTimeout(done)
    }
    let ticks = reduced ? 99 : 0
    let hold: ReturnType<typeof setTimeout>
    const tick = setInterval(() => {
      if (ticks++ < 17) {
        audioManager.play('diceTick')
        setRoll({ at, nums: fight.rolls.map(() => 1 + Math.floor(Math.random() * 100)) })
        return
      }
      clearInterval(tick)
      setRoll({ at, nums: null })
      audioManager.play('diceLock')
      hold = setTimeout(next, 1900)
    }, 75)
    return () => {
      clearInterval(tick)
      clearTimeout(hold)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [close])

  return createPortal(
    <div className="class-roll" role="dialog" aria-label="职阶掷点" onClick={next}>
      {fight ? (
        <motion.section key={at} initial={reduced ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22 }}>
          <img alt="" src={classIconUrl(fight.cls)} />
          <p>第 {fight.k} 志愿</p>
          <h2>{fight.cls}</h2>
          <ol>
            {fight.rolls.map((x, i) => (
              <motion.li key={x.seat} data-me={x.seat === seat} data-win={!nums && x.seat === fight.win} data-lost={!nums && x.seat !== fight.win}
                animate={!nums && x.seat === fight.win && !reduced ? { scale: [1, 1.22, 1.1] } : { scale: 1 }} transition={{ duration: 0.4 }}>
                <strong>{nums ? nums[i] || '–' : x.r}</strong>
                <span>{zh(x.name)}</span>
              </motion.li>
            ))}
          </ol>
        </motion.section>
      ) : mine && (
        <motion.section key="mine" className="mine" initial={reduced ? false : { opacity: 0, scale: 0.3, rotate: -14, filter: 'blur(8px)' }}
          animate={{ opacity: 1, scale: 1, rotate: 0, filter: 'blur(0px)' }} transition={{ type: 'spring', stiffness: 170, damping: 17 }}>
          <img alt="" src={classIconUrl(mine.cls)} />
          <h2>{mine.cls}</h2>
          <p>{mine.wish ? `第 ${mine.wish} 志愿` : '志愿都没中，随机分配'}</p>
        </motion.section>
      )}
      <button type="button" onClick={(e) => { e.stopPropagation(); close() }}>跳过</button>
    </div>,
    document.body,
  )
}
