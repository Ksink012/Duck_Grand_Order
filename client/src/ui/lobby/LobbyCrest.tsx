import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { StageAPI } from '../../protocol/types'

const seen = 'dgoIntroSeen'
const still = () => !!matchMedia?.('(prefers-reduced-motion: reduce)').matches
function firstVisit() {
  try {
    if (sessionStorage.getItem(seen)) return false
    sessionStorage.setItem(seen, '1')
  } catch { /* 存不上就每次都播 */ }
  return !still()
}

/** 开场：蓝光划开，标题和星盘在屏幕正中亮相，然后退到左边、星盘变暗。每次打开网页播一次 */
export function useIntro(stage: StageAPI | null) {
  const [run, setRun] = useState(() => (firstVisit() ? 1 : 0))
  const [playing, setPlaying] = useState(run > 0)
  useEffect(() => {
    if (!run || !stage) return
    setPlaying(true)
    stage.playLobbyIntro()
    const timer = setTimeout(() => setPlaying(false), 4300)
    return () => clearTimeout(timer)
  }, [run, stage])
  useEffect(() => {
    if (!playing || !stage) return
    const skip = () => {
      stage.skipLobbyIntro()
      setPlaying(false)
    }
    addEventListener('keydown', skip)
    addEventListener('pointerdown', skip)
    return () => {
      removeEventListener('keydown', skip)
      removeEventListener('pointerdown', skip)
    }
  }, [playing, stage])
  return { playing, run, replay: () => { if (!still()) setRun((n) => n + 1) } }
}

export function LobbyCrest({ stage, intro, children }: {
  stage: StageAPI | null
  intro: ReturnType<typeof useIntro>
  children?: ReactNode
}) {
  const logo = useRef<HTMLHeadingElement>(null)
  // 星盘的圆心对准标题中间的徽记；开场时标题先放在屏幕正中
  useLayoutEffect(() => {
    const el = logo.current!
    const place = () => {
      const x = el.offsetWidth / 2, y = el.offsetHeight * 0.456
      let left = 0, top = 0
      for (let p: HTMLElement | null = el; p; p = p.offsetParent as HTMLElement | null) {
        left += p.offsetLeft - (p === el ? 0 : p.scrollLeft)
        top += p.offsetTop - (p === el ? 0 : p.scrollTop)
      }
      el.style.setProperty('--dx', innerWidth / 2 - left - x + 'px')
      el.style.setProperty('--dy', innerHeight / 2 - top - y + 'px')
      stage?.setLobbyFocus(left + x, top + y)
    }
    place()
    const watch = new ResizeObserver(place)
    watch.observe(el)
    watch.observe(document.documentElement)
    return () => watch.disconnect()
  }, [stage, intro.run])
  return (
    <section className="lobby-crest">
      <h1 className="lobby-logo" ref={logo} key={intro.run}>
        <button type="button" aria-label="时缝之战 圣杯杀，重播开场动画" onClick={intro.replay}>
          <img src="/assets/brand/logo.webp" alt="" width={1711} height={727} />
          <i className="logo-flare" aria-hidden />
        </button>
      </h1>
      {children}
    </section>
  )
}
