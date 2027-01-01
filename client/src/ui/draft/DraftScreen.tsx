import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RoomView, SoloGameOptions } from '../../protocol/types'
import { saveMyCard } from '../../runtime/accountApi'
import { localSession } from '../../runtime/LocalSession'
import { remoteSession } from '../../runtime/RemoteSession'
import { leaveToLobby } from '../../runtime/sessionController'
import { isTurnNotifyEnabled, setTurnNotifyEnabled } from '../../runtime/turnNotifier'
import { useAuthoritativeStore as auth } from '../../stores/authoritative'
import { run } from '../common/Controls'
import { FeedbackButton } from '../common/FeedbackButton'
import { zh } from '../common/labels'
import { ClassRoll, classDraftOf } from './ClassRoll'
import { BuildStep, type ServantBuild } from './BuildStep'
import { CardExportModal } from './CardExportModal'
import { RelicReveal } from './RelicReveal'
import { MeowRules, ScrambleReveal, ScrambleStep } from './Scramble'
import { PoolModal, RateBurst, SeatRing, StepHead } from './DraftParts'
import { classDef, openPoolOf, roomAct, useRemembered } from './draftTools'
import { HostBoard } from './HostBoard'
import { KeepStep } from './KeepStep'
import { PickStep } from './PickStep'
import { masterName, useMasters } from './masters'
import { MasterScreen, ServantTeam } from './MasterFlow'
import { TeamStep } from './TeamStep'
import { blankUsurper, toEngine } from './usurper'
import { WatchBar } from './WatchBar'
import { WishesStep } from './WishesStep'

type OnLanding = (opts: SoloGameOptions, begin: (opts: SoloGameOptions) => unknown) => void
interface Props {
  d: RoomView
  opts: SoloGameOptions
  onLanding: OnLanding
}
const phaseStep: Record<string, number> = { lobby: -1, leftover: 0, drafting: 0, scramble: 0, wishes: 1, keeping: 2 }

/** 「我的卡」存的从者卡：职阶技能也展开写进去 */
function servantCard(d: RoomView, seat: number, b: ServantBuild) {
  const choice: Record<string, string> = { 狂化: b.berserkColor, 阵地作成: b.casterOpt }
  const kept: string[] = d.seats?.[seat].kept ?? []
  return {
    trueName: b.trueName, cls: b.cls, attrs: b.attrs, tactic: b.tactic,
    abilities: [
      ...(classDef(b.cls)?.abilities ?? []).map((a) => ({ name: a.name, body: a.text, type: 'class', opt: choice[a.name] ?? '' })),
      ...kept.map((id) => d.cards?.[id]).filter(Boolean)
        .map(({ name, body, fx, type, hr, character }) => ({ name, body, fx: fx ?? '', type, hr, character })),
    ],
  }
}

/** 播过的动画、看过的说明都记在这里 */
const seenStore = 'dgoClassRollSeen'
function seenList(): string[] {
  try { return JSON.parse(localStorage.getItem(seenStore) ?? '[]') } catch { return [] /* 坏了就当没看过 */ }
}
/** 播过没有；问过就记成播过 */
function rollSeen(key: string) {
  const list = seenList()
  if (list.includes(key)) return true
  try { localStorage.setItem(seenStore, JSON.stringify([...list, key].slice(-30))) } catch { /* 存不上就下次再播 */ }
  return false
}

export function DraftScreen({ d, opts, onLanding }: Props) {
  const local = auth((s) => s.mode === 'local')
  const seat: number | null = d.gm ? null : d.watch ? (d.watchSeat ?? null) : (d.seat ?? null)
  const mine = seat !== null && !d.watch
  const pool = openPoolOf(d)
  const dark: { character: string; cardIds: string[] } | null = d.witch?.mine ?? null
  const [modal, setModal] = useState<'pool' | 'dark' | 'packs' | 'export' | null>(null)
  const [notify, setNotify] = useState(isTurnNotifyEnabled)
  const building = ['building', 'done'].includes(d.phase)
  const cardStep = building && mine && !d.config?.draftOnly
  const submitted = seat !== null && !!d.seats?.[seat]?.build?.submitted
  const flow = d.flow
  // 御主走自己的一条线，从一审开始
  const master = !!flow?.me
  const meow = !!d.config?.meow && !master
  const solo = local || !!d.room?.id?.startsWith('S')
  const [page, setPage] = useState<'servant' | 'team'>(submitted ? 'team' : 'servant')
  const steps = master ? ['御主一审', '盲抓信物', '选模组', '对局'] : ['轮抓', ...(meow ? ['扰动'] : []), '职阶志愿', '保留', ...(d.config?.draftOnly ? [] : ['从者建卡', ...(flow ? ['盲抓信物', '模组'] : ['绑定御主']), '对局'])]
  // 观战看的是那一家交到哪了；主持人看的是全场
  const paired = !!flow && (flow.done || !!flow.relics?.some((r) => r.mine))
  const teamAt = paired ? 5 : 4
  const cardAt = cardStep ? (page === 'servant' ? 3 : d.gameStarted && flow ? 6 : teamAt)
    : d.config?.draftOnly ? 3
    : d.gameStarted ? (flow ? 6 : 5)
    : d.gm && flow ? (!flow.built ? 3 : flow.done ? 5 : 4)
    : (seat === null ? (d.seats ?? []).every((s: any) => s.build?.submitted) : submitted) ? 4 : 3
  // 喵式在轮抓后面多一步「扰动」，后面的都往后挪一格
  const extra = meow ? 1 : 0, base = building ? cardAt : (phaseStep[d.phase] ?? 0)
  const at = master ? (d.gameStarted ? 3 : d.partner ? 2 : flow.relics ? 1 : 0) : base > 0 || d.phase === 'scramble' ? base + extra : base
  // 换了新的一抓或下一步，从头看起；主持人在翻别人的牌，不动 TA 的位置
  const scroller = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!d.gm) scroller.current?.scrollTo(0, 0)
  }, [d.gm, d.phase, d.pickNo, page])
  // 职阶分完后自动播一次掷点，之后可以从顶栏重看
  const classDraft = master ? null : classDraftOf(d)
  const rollKey = classDraft && `${d.id}:${classDraft.n}`
  const [rolling, setRolling] = useState(false)
  // 喵式：轮抓开始前弹一次规则，点过「知道了」就不再自动弹
  const ruleKey = `${d.id}:meow`
  const [rules, setRules] = useState(false)
  useEffect(() => {
    if (!meow) setRules(false)
    else if (mine && ['lobby', 'leftover', 'drafting'].includes(d.phase) && !seenList().includes(ruleKey)) setRules(true)
  }, [meow, mine, d.phase, ruleKey])
  const closeRules = useCallback(() => {
    if (mine) rollSeen(ruleKey)
    setRules(false)
  }, [mine, ruleKey])
  // 扰动的那一刻播一次；过了两分钟才打开页面的不补播
  const scrambledAt: number | undefined = master ? undefined : d.scramble?.at
  const [burning, setBurning] = useState(false)
  const closeBurn = useCallback(() => setBurning(false), [])
  // 赶在下一页画出来之前盖住
  useLayoutEffect(() => {
    if (!scrambledAt || (d.serverNow ?? Date.now()) - scrambledAt > 120e3 || rollSeen(`${d.id}:scramble`)) return
    setBurning(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrambledAt, d.id])
  useEffect(() => {
    if (!rollKey || !['keeping', 'building'].includes(d.phase) || rollSeen(rollKey)) return
    setRolling(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rollKey, d.phase])
  const watchers: { name: string }[] = d.gm ? [] : (d.watchers ?? [])

  const closeRoll = useCallback(() => setRolling(false), [])

  function content() {
    if (d.gm) return <HostBoard d={d} />
    if (master) return <MasterScreen d={d} />
    if (d.phase === 'lobby' || d.phase === 'leftover')
      return (
        <StepHead title={d.phase === 'lobby' ? '等主持人开始' : '马上开始'} ring={<SeatRing d={d} seat={seat} />}
          note={d.phase === 'lobby' ? `房间号 ${d.room?.id ?? d.id}` : '主持人在分配余牌'} />
      )
    if (seat === null) return d.watch ? null : <StepHead title="没有座位" note="回大厅重新加入这个房间" />
    if (d.phase === 'drafting') return <PickStep key={seat} d={d} seat={seat} mode={d.watch ? 'watch' : 'play'} onRules={() => setRules(true)} />
    if (d.phase === 'scramble') return <ScrambleStep key={seat} d={d} seat={seat} host={d.watch} />
    if (d.phase === 'wishes') return <WishesStep key={seat} d={d} seat={seat} readOnly={d.watch} />
    if (cardStep) return <CardSteps d={d} seat={seat} opts={opts} onLanding={onLanding} page={page} setPage={setPage} solo={solo}
      exporting={modal === 'export'} setExporting={(on) => setModal(on ? 'export' : null)} />
    return <KeepStep key={seat} d={d} seat={seat} readOnly={d.watch} />
  }
  return (
    <main className="dr">
      <header className="dr-top">
        <button type="button" onClick={leaveToLobby}>返回大厅</button>
        <strong>{zh(d.room?.name) || '单人轮抓'}</strong>
        <ol className="dr-steps" aria-label="进度">
          {steps.map((name, i) => {
            const step = i - extra
            const go = cardStep && !master && (step === 3 || (step === teamAt && submitted))
            const text = <><i>{i + 1}</i>{name}</>
            return (
              <li key={name} data-state={i < at ? 'done' : i === at ? 'on' : 'next'} aria-current={i === at ? 'step' : undefined}>
                {go ? <button type="button" onClick={() => setPage(step === 3 ? 'servant' : 'team')}>{text}</button> : <span>{text}</span>}
              </li>
            )
          })}
        </ol>
        <div className="dr-tools">
          {!!watchers.length && <span title={watchers.map((w) => w.name).join('、')}>{watchers.length} 人在看你</span>}
          {meow && ['lobby', 'leftover', 'scramble'].includes(d.phase) && <button type="button" onClick={() => setRules(true)}>喵式规则</button>}
          {!master && !!pool.length && <button type="button" onClick={() => setModal('pool')}>明池 {pool.length}</button>}
          {!master && dark && <button type="button" onClick={() => setModal('dark')}>我的暗池</button>}
          {!master && !!d.packLog?.length && <button type="button" onClick={() => setModal('packs')}>包记录</button>}
          {classDraft && d.phase !== 'wishes' && <button type="button" onClick={() => setRolling(true)}>职阶掷点</button>}
          {((mine && !local && d.phase === 'drafting') || (flow && !d.watch && !d.gameStarted && (master || d.gm))) && (
            <button type="button" aria-pressed={notify} onClick={async () => setNotify((await setTurnNotifyEnabled(!notify)).enabled)}>
              {master || d.gm ? '轮到我时提醒' : '新一抓提醒'} · {notify ? '开' : '关'}
            </button>
          )}
          {local && !building && <button type="button" onClick={() => roomAct({ type: 'auto' })}>自动选择</button>}
          <FeedbackButton />
        </div>
      </header>
      <div className="dr-scroll" ref={scroller}>
        <div className="dr-inner">
          {d.watch && <WatchBar room={d} />}
          {content()}
        </div>
      </div>
      {mine && !master && d.phase === 'drafting' && <RateBurst d={d} seat={seat} />}
      {flow && <RelicReveal d={d} />}
      {rules && <MeowRules close={closeRules} />}
      {burning && <ScrambleReveal d={d} seat={seat} close={closeBurn} />}
      {rolling && !burning && classDraft && <ClassRoll key={rollKey} event={classDraft} seat={seat} close={closeRoll} />}
      {modal === 'pool' && <PoolModal d={d} title="明池" ids={pool} close={() => setModal(null)} />}
      {modal === 'dark' && dark && <PoolModal d={d} title={'我的暗池 · ' + dark.character} ids={dark.cardIds} close={() => setModal(null)} />}
      <CardExportModal open={modal === 'packs'} onClose={() => setModal(null)} room={d} servantBuild={d.build} initialTab="packlog" />
    </main>
  )
}

interface CardStepsProps extends Props {
  seat: number
  page: 'servant' | 'team'
  setPage: (page: 'servant' | 'team') => void
  solo: boolean
  exporting: boolean
  setExporting: (on: boolean) => void
}
/** 从者在这里建，御主是另外建好的卡，在组队这一步绑上来 */
function CardSteps({ d, seat, opts, onLanding, page, setPage, solo, exporting, setExporting }: CardStepsProps) {
  const local = auth((s) => s.mode === 'local')
  const account = auth((s) => s.account)
  const server: ServantBuild = d.seats?.[seat].build ?? {}
  const submitted = !!server.submitted
  const [stored, setBuild] = useRemembered<ServantBuild>(`${d.id}:${seat}:build`, server)
  // 职阶由服务器分配；交过以后以交的那份为准，只有人设还能改
  const build: ServantBuild = {
    ...stored, ...(submitted ? { attrs: server.attrs, tactic: server.tactic, trueName: server.trueName, berserkColor: server.berserkColor, casterOpt: server.casterOpt } : {}),
    cls: server.cls, clsFixed: server.clsFixed, clsWish: server.clsWish, wishes: server.wishes,
  }
  // 这里只绑现成的卡，建卡在大厅；不选就是默认御主
  const [plain, setPlain] = useState(false)
  const active = useMasters((s) => s.list.find((c) => c.id === s.active)?.u)
  const master = plain ? undefined : active
  const usurper = toEngine(master ?? blankUsurper())
  const [boundCard, setBound] = useRemembered(`${d.id}:${seat}:bound`, '')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<'' | '从者' | '两张卡都'>('')
  const sent = !!d.usurperSent?.includes(seat)

  // 登录了就顺手存进「我的卡」，和旧版一样；存不上不影响这一局
  async function keepCard(b: ServantBuild, usurper?: ReturnType<typeof toEngine>) {
    if (!account) return
    try {
      await saveMyCard({
        key: `${d.room?.id ?? d.id}:${seat}`, src: solo ? '单人轮抓' : '房间 ' + (d.room?.id ?? d.id),
        servant: servantCard(d, seat, b), usurper,
      })
      setSaved(usurper ? '两张卡都' : '从者')
    } catch {
      setSaved('')
    }
  }
  function startSolo() {
    void keepCard(build, master && usurper)
    onLanding({ ...opts, usurper }, (o) => (local ? localSession.startGameFromLocalDraft(o) : remoteSession.createSoloGame({ ...o })))
  }
  async function bind() {
    setBusy(true)
    if (await roomAct({ type: 'setUsurper', usurper })) {
      setBound(JSON.stringify(usurper))
      void keepCard(build, master && usurper)
    }
    setBusy(false)
  }
  const tools = <button type="button" onClick={() => setExporting(true)}>预览 / 导出</button>
  function action() {
    if (d.gameStarted && d.gameSeat)
      return <button type="button" className="primary dr-action" onClick={() => run(() => remoteSession.joinGame(d.game, d.gameSeat.group, 's'))}>进入对战</button>
    if (!submitted)
      return <button type="button" className="primary dr-action" onClick={() => setPage('servant')}>先去交从者</button>
    if (solo)
      return (
        <button type="button" className="primary dr-action" onClick={startSolo}>开始对战 · 选落点</button>
      )
    const same = sent && boundCard === JSON.stringify(usurper)
    const wait = d.game ? '等主持人开战' : '等主持人创建对局'
    return (
      <>
        <button type="button" className="primary dr-action" disabled={busy || same} onClick={bind}>
          {same ? '已绑定' : sent ? '换成这张御主' : '绑定这张御主'}
        </button>
        <p>{sent ? `${zh(d.team?.usurper?.name) || (master && masterName(master)) || '御主'}已就位，${wait}` : '不绑定就用默认御主'}</p>
      </>
    )
  }
  return (
    <>
      {page === 'servant' ? (
        <BuildStep d={d} seat={seat} build={build} setBuild={setBuild} locked={!!d.game} tools={tools}
          nextLabel={d.flow ? '去看御主' : '去绑定御主'} onNext={() => setPage('team')}
          onSubmitted={(b) => {
            void keepCard(b)
            setPage('team')
          }} />
      ) : d.flow && submitted ? <ServantTeam d={d} tools={tools} /> : (
        <TeamStep d={d} seat={seat} build={{ ...build, submitted }} tools={tools} plain={!master} setPlain={setPlain}>
          {action()}{saved && <small>{saved}存进了「我的卡」</small>}
        </TeamStep>
      )}
      <CardExportModal open={exporting} onClose={() => setExporting(false)} room={d} servantBuild={build} usurperBuild={d.flow ? undefined : master} initialTab="card" />
    </>
  )
}
