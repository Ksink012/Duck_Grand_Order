import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { GameView } from '../../protocol/types'
import { audioManager } from '../../runtime/AudioManager'
import { findMyGroup } from '../common/uiHelpers'
import { zh } from '../common/labels'

type Seen = { name: string; action?: string; left?: boolean }
export interface Intel {
  r: number
  s: number
  loc: string
  text?: string
  units?: Seen[]
  entered?: Seen[]
  /** n：同一地点不止一处时才有 */
  strongholds?: { name: string; n?: number }[]
}

/** 一次侦查看到了什么：原本在的、进来的、据点 */
export function IntelBody({ x }: { x: Intel }) {
  if (x.text) return <p>{zh(x.text)}</p>
  return (
    <dl className="intel-body">
      <dt>在场</dt>
      <dd>
        {x.units?.length ? x.units.map((u, i) => (
          <span key={i}><b>{zh(u.name)}</b>{u.action && ' ' + zh(u.action)}{u.left && <em>已离开</em>}</span>
        )) : '没有人'}
      </dd>
      {!!x.entered?.length && <><dt>进入</dt><dd>{x.entered.map((u, i) => <span key={i}><b>{zh(u.name)}</b></span>)}</dd></>}
      <dt>据点</dt>
      <dd>{x.strongholds?.length ? x.strongholds.map((o) => zh(o.name) + ((o.n ?? 1) > 1 ? '×' + o.n : '')).join('、') : '没有'}</dd>
    </dl>
  )
}

const store = 'dgoIntelSeen'
/** 点过「知道了」才算看过：刷新、离开再回来，没看过的还会弹 */
function lastSeen(key: string): number | null {
  try {
    const saved = JSON.parse(localStorage.getItem(store) ?? 'null')
    return saved?.key === key ? saved.n : null
  } catch { return null }
}
function remember(key: string, n: number) {
  try { localStorage.setItem(store, JSON.stringify({ key, n })) } catch { /* 存不上就只在本次有效 */ }
}

/** 每个人行动的快慢不一样，行动点要等所有人都交了才结束：结束时跳出来，侦查过就带上整个行动点里看到的动静 */
export function StepReport({ v }: { v: GameView }) {
  const me = findMyGroup(v)
  const intel: Intel[] = me?.intel ?? []
  const key = v.id + ':' + (v.me ?? '')
  const reduced = useReducedMotion()
  const [seen, setSeen] = useState(() => lastSeen(key))
  const report = seen === null ? [] : intel.slice(seen)
  const [ended, setEnded] = useState<number | null>(null)
  const at = useRef({ round: v.round, step: v.step })

  function read(n: number) {
    remember(key, n)
    setSeen(n)
  }
  // 第一次进这局不翻旧账；换了对局或回到更早的局面就重新对齐
  useEffect(() => {
    if (!me) return
    const from = lastSeen(key)
    if (from === null || from > intel.length) return read(intel.length)
    setSeen(from)
    if (from === intel.length) return
    setEnded(null)
    audioManager.play('scout')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, intel.length])
  useEffect(() => {
    const old = at.current
    at.current = { round: v.round, step: v.step }
    if (!me?.alive || old.round !== v.round || v.step <= old.step || old.step < 1) return
    setEnded(old.step)
    const timer = setTimeout(() => setEnded(null), 2600)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.round, v.step])

  const last = report.at(-1)
  return (
    <AnimatePresence>
      {last ? (
        <motion.section
          key="report" className="step-report" role="alert"
          initial={reduced ? false : { opacity: 0, y: -24, x: '-50%' }}
          animate={{ opacity: 1, y: 0, x: '-50%' }}
          exit={{ opacity: 0, y: -16, x: '-50%' }}
          transition={{ duration: reduced ? 0 : 0.24, ease: 'easeOut' }}
        >
          <header>
            <h2>第 {last.s} 行动点结束</h2>
            <small>第 {last.r} 回合 · 侦查情报</small>
          </header>
          {report.map((x, i) => (
            <article key={i}>
              <h3>{x.loc}</h3>
              <IntelBody x={x} />
            </article>
          ))}
          <button type="button" className="primary" onClick={() => read(intel.length)}>知道了</button>
        </motion.section>
      ) : ended !== null && (
        <motion.p
          key="ended" className="step-ended" role="status"
          initial={reduced ? false : { opacity: 0, y: -14, x: '-50%' }}
          animate={{ opacity: 1, y: 0, x: '-50%' }}
          exit={{ opacity: 0, x: '-50%' }}
          transition={{ duration: reduced ? 0 : 0.2 }}
        >
          第 {ended} 行动点结束
        </motion.p>
      )}
    </AnimatePresence>
  )
}
