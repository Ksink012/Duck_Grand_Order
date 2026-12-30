import type { ReactNode } from 'react'
import type { RoomView } from '../../protocol/types'
import { classIconUrl } from '../common/uiHelpers'
import { StepHead } from './DraftParts'
import { MasterPicker } from './MasterFlow'
import { useMasters } from './masters'
import { MasterSummary } from './MasterStudio'
import type { ServantBuild } from './BuildStep'

interface Props {
  d: RoomView
  seat: number
  build: ServantBuild
  tools: ReactNode
  /** 用默认御主，不绑自己的卡 */
  plain: boolean
  setPlain: (on: boolean) => void
  /** 右边的主按钮 */
  children: ReactNode
}
/** 单人局和旧房间：从者建好以后，自己绑一张现成的御主 */
export function TeamStep({ d, seat, build, tools, plain, setPlain, children }: Props) {
  const chosen = useMasters((s) => s.list.find((c) => c.id === s.active)?.u)
  return (
    <>
      <StepHead title="绑定御主">{tools}</StepHead>
      <div className="dr-split build-split">
        <div className="build-main"><MasterPicker plain={plain} setPlain={setPlain} disabled={!!d.gameStarted} /></div>
        <aside className="dr-side">
          <div className="build-submit">{children}</div>
          <section className="team-pair">
            <article>
              <img alt="" src={classIconUrl(build.cls)} />
              <div>
                <span>从者</span>
                <b>{build.trueName || '真名未定'}</b>
                <span>{build.cls} · {(d.seats?.[seat].kept ?? []).length} 项能力</span>
              </div>
            </article>
          </section>
          {!plain && chosen && <MasterSummary u={chosen} />}
        </aside>
      </div>
    </>
  )
}
