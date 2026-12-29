import { Component, useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { createPortal } from 'react-dom'
import type { GameView, SoloGameOptions, StageAPI } from './protocol/types'
import { StageCanvas } from './stage/StageCanvas'
import { director } from './director/Director'
import { useAuthoritativeStore as auth } from './stores/authoritative'
import { usePresentationStore as presentation } from './stores/presentation'
import { useInteractionStore as ui } from './stores/interaction'
import { localSession } from './runtime/LocalSession'
import { leaveToLobby } from './runtime/sessionController'
import { recordMatchSnapshot } from './runtime/matchArchive'
import { syncTurnNotification } from './runtime/turnNotifier'
import { findMyBattle, findMyGroup, mine, roles, targetOf, readableError } from './ui/common/uiHelpers'
import { run, ToastHost } from './ui/common/Controls'
import { zh } from './ui/common/labels'
import { LobbyScreen } from './ui/lobby/LobbyScreen'
import { DraftScreen } from './ui/draft/DraftScreen'
import { TopBar, isDebugMode } from './ui/hud/TopBar'
import { MapOverlay } from './ui/map/MapOverlay'
import { LandingPicker } from './ui/map/LandingPicker'
import { BattleOverlay } from './ui/battle/BattleOverlay'
import { ChainStack } from './ui/chain/ChainStack'
import { OverlayFx } from './ui/fx/OverlayFx'
import { AskModal } from './ui/modals/AskModal'
import { StrikeModal } from './ui/modals/StrikeModal'
import { DeathModal } from './ui/modals/DeathModal'
import { DiscardDownModal } from './ui/modals/DiscardDownModal'
import { PostBattleModal } from './ui/modals/PostBattleModal'
import { AbilityUseModal } from './ui/modals/AbilityUseModal'
import { PileModal } from './ui/modals/PileModal'
import { KeyModal } from './ui/modals/KeyModal'
import { LogDrawer } from './ui/modals/LogDrawer'
import { GmDrawer } from './ui/modals/GmDrawer'
import { StageLabModal } from './ui/modals/StageLabModal'
import { ClaimBar, ClaimModal, claimsOf } from './ui/modals/ClaimModals'
import { UnitDrawer } from './ui/modals/UnitDrawer'
import { TrueNameModal } from './ui/modals/TrueNameModal'
import { ShortcutHelpModal } from './ui/modals/ShortcutHelpModal'
import { ReplayModal } from './ui/modals/ReplayModal'

class ErrorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  retry = () => {
    ui.setState(ui.getInitialState(), true)
    this.setState({ failed: false })
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <section className="recovery panel stack" role="alert">
        <h2>界面出现异常</h2>
        <p>可尝试重新载入当前对局，或返回大厅。</p>
        <div className="row">
          <button className="primary" onClick={this.retry}>
            重试恢复
          </button>
          <button onClick={leaveToLobby}>返回大厅</button>
        </div>
      </section>
    )
  }
}

function Game({ v, stage }: { v: GameView; stage: StageAPI | null }) {
  const me = findMyGroup(v),
    b = findMyBattle(v),
    p = b?.pending
  const unlocked = presentation((s) => s.battleRecapUnlocked)
  const ask = v.asks?.find((a) => mine(v, a.unit))
  const strike = v.strikes?.find((s) => !s.over && s.pending && mine(v, targetOf(s.pending)))
  const discard = roles.find((k) => me?.pendingDiscard?.[k])
  const death = p?.type === 'death' && mine(v, targetOf(p))
  const post = b?.post?.[v.me ?? '']
  const recap = b?.over && unlocked && post && (post.retreat === null || post.replaced === null)
  const { selectedAbility: a, pileView, keyModalOpen, stageLabOpen, logOpen, gmDrawerOpen } = ui()
  const { claim, unitPanel, trueNameOpen, shortcutHelpOpen, replayOpen } = ui()
  const ab = a && me?.units[a.unit].abilities?.find((ab) => ab.id === a.abilityId)
  // A field strike can itself be holding an ask. Never mask its response with askHold.
  const required = ask ? (
    <AskModal key={ask.id} v={v} ask={ask} />
  ) : strike?.pending ? (
    <StrikeModal key={strike.id + targetOf(strike.pending) + strike.pending.idx} v={v} p={strike.pending} />
  ) : v.askHold ? (
    <div className="wait panel">等待其他组完成选择</div>
  ) : discard ? (
    <DiscardDownModal key={discard} v={v} role={discard} />
  ) : death ? (
    <DeathModal v={v} p={p} />
  ) : recap ? (
    <PostBattleModal key={b.id} v={v} b={b} />
  ) : null
  const lab = stageLabOpen && (v.gm || isDebugMode()) && stage && !required
  const battle = !!b && (v.phase === 'battle' || (b.over && (v.phase === 'end' || v.phase === 'over')))
  const map = ['prep', 'action', 'encounter', 'answer', 'preparation'].includes(v.phase)
  useEffect(() => {
    if (!stage) return
    stage.setMode(lab || battle ? 'battle' : 'map')
    if (lab || battle) stage.syncBattle(v)
  }, [stage, v, battle, lab])
  return (
    <>
      <TopBar v={v} />
      {!lab && map && (
        <MapOverlay key={[v.round, v.step, v.phase, me?.loc].join('/')} v={v} stage={stage} />
      )}
      {!lab && battle && (
        <>
          <BattleOverlay key={b.id} v={v} b={b} stage={stage} />
          <ChainStack b={b} v={v} blocked={!!required} />
        </>
      )}
      {!lab && v.phase === 'over' && (
        <div className="terminal panel stack">
          <h2>{zh(v.winner?.name) || '对局结束'}</h2>
          {zh(v.winner?.why)}
          <div className="row">
            <button onClick={() => ui.getState().setReplayOpen(true)}>回放与战绩</button>
            <button onClick={leaveToLobby}>返回大厅</button>
          </div>
        </div>
      )}
      {!lab && v.phase === 'end' && !required && (
        <section className="terminal panel stack">
          <h2>第 {v.round} 回合结束</h2>
          <div className="row">
            <button onClick={() => ui.getState().setLogOpen(true)}>查看战报</button>
            <button onClick={leaveToLobby}>返回大厅</button>
          </div>
        </section>
      )}
      {!lab && !battle && !map && v.phase !== 'over' && v.phase !== 'end' && (
        <div className="wait panel">{v.phase === 'battle' ? '等待其他组完成战斗' : '等待开局'}</div>
      )}
      {!!v.gmPendingCount && !v.gm && (
        <div className="wait panel">等待主持人完成手动结算（{v.gmPendingCount} 项）</div>
      )}
      {!lab && <ClaimBar v={v} />}
      {required ??
        (lab ? (
          <StageLabModal stage={stage} v={v} />
        ) : me && a && ab ? (
          <AbilityUseModal key={ab.id} v={v} unit={a.unit} ab={ab} />
        ) : claim && claimsOf(v).some((x) => x.kind === claim) ? (
          <ClaimModal key={claim} v={v} kind={claim} />
        ) : me && pileView ? (
          <PileModal v={v} />
        ) : me && keyModalOpen ? (
          <KeyModal v={v} />
        ) : gmDrawerOpen ? (
          <GmDrawer v={v} />
        ) : replayOpen ? (
          <ReplayModal currentView={v} close={() => ui.getState().setReplayOpen(false)} />
        ) : shortcutHelpOpen ? (
          <ShortcutHelpModal close={() => ui.getState().setShortcutHelpOpen(false)} />
        ) : logOpen ? (
          <LogDrawer v={v} />
        ) : me && trueNameOpen ? (
          <TrueNameModal v={v} />
        ) : me && unitPanel ? (
          <UnitDrawer key={unitPanel} v={v} role={unitPanel} />
        ) : null)}
      <OverlayFx />
    </>
  )
}
export default function App() {
  const [stage, ready] = useState<StageAPI | null>(null)
  const [host, setHost] = useState<HTMLDialogElement | null>(null)
  const [opts, setOpts] = useState<SoloGameOptions>({})
  // 单人开局先选落点，选完才真正开局
  const [landing, setLanding] = useState<{ opts: SoloGameOptions; begin: (o: SoloGameOptions) => unknown } | null>(null)
  const { gameView, roomView, error, setError } = auth()
  const view = presentation((s) => s.displayView)
  const current = gameView && view?.id === gameView.id ? view : gameView
  useEffect(() => {
    if (current) recordMatchSnapshot(current)
  }, [current])
  useEffect(() => {
    syncTurnNotification(current ?? null, roomView ?? null)
  }, [current, roomView])
  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(null), 4500)
    return () => window.clearTimeout(timer)
  }, [error, setError])
  useEffect(() => {
    if (!stage) return
    director.attachStage(stage)
    return () => {
      director.attachStage(null)
    }
  }, [stage])
  useEffect(() => {
    if (gameView) setLanding(null)
    if (stage && !gameView && !landing) {
      stage.setMode('lobby')
      stage.syncBattle(null)
      stage.syncMap(null, null)
    }
  }, [stage, gameView, landing])
  return (
    <ToastHost.Provider value={setHost}>
      <div className="stage">
        <StageCanvas onStageReady={ready} />
      </div>
      {current ? (
        <ErrorBoundary key={current.id}>
          <Game stage={stage} v={current} />
        </ErrorBoundary>
      ) : roomView ? (
        // 选落点时轮抓界面只是藏起来，返回后填过的御主还在
        <div hidden={!!landing}>
          <DraftScreen d={roomView} opts={opts} onLanding={(opts, begin) => setLanding({ opts, begin })} />
        </div>
      ) : landing ? null : (
        <LobbyScreen
          onQuick={(opts) => setLanding({ opts, begin: (o) => localSession.startQuickSolo(o) })}
          onDraft={(o) => {
            setOpts(o)
            void run(() => localSession.startLocalDraft(o))
          }}
        />
      )}
      {!current && landing && (
        <LandingPicker
          stage={stage}
          opts={landing.opts}
          onStart={(start) => void run(() => landing.begin({ ...landing.opts, start }))}
          onBack={() => setLanding(null)}
        />
      )}
      {createPortal(
        <AnimatePresence mode="wait">
          {error && (
            <motion.button
              key={error}
              role="alert"
              className={'toast error' + (current?.phase === 'battle' ? ' in-battle' : '')}
              initial={{ y: 12, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 8, opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setError(null)}
            >
              {readableError(error)} · 知道了
            </motion.button>
          )}
        </AnimatePresence>,
        host ?? document.body,
      )}
    </ToastHost.Provider>
  )
}
