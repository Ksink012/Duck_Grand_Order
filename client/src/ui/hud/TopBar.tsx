import { useState } from 'react'
import { createPortal } from 'react-dom'
import { zh } from '../common/labels'
import type { ChainMode, GameView } from '../../protocol/types'
import { audioManager } from '../../runtime/AudioManager'
import { director } from '../../director/Director'
import { setChainMode, leaveToLobby } from '../../runtime/sessionController'
import { isTurnNotifyEnabled, setTurnNotifyEnabled } from '../../runtime/turnNotifier'
import { getMaps } from '../../runtime/engineBridge'
import { useInteractionStore as ui } from '../../stores/interaction'
import { usePresentationStore } from '../../stores/presentation'
import { currentGroup, findMyBattle, findMyGroup, groupName, phaseLabel, roleName, targetOf } from '../common/uiHelpers'
import { useShortcut } from '../common/useShortcut'
import { FeedbackButton } from '../common/FeedbackButton'
import { run } from '../common/Controls'
import { LogDrawer } from '../modals/LogDrawer'
import { useAuthoritativeStore } from '../../stores/authoritative'

export const isDebugMode = () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug')
export const chainLabels: Record<ChainMode, string> = { auto: '自动', strict: '严格', off: '关闭' }

function turnLabel(v: GameView, battle: ReturnType<typeof findMyBattle>) {
  const cue = (id: string, verb: string) => id === v.me ? '我方' + verb : verb + ' · ' + groupName(v, id)
  if (v.phase === 'battle' && battle && !battle.over) {
    const priority = battle.chain?.window?.priorityGroup
    if (priority) return cue(priority, '响应')
    const target = targetOf(battle.pending)
    if (target) return cue(target.split(':')[0], '应对')
    if (battle.chain?.resolving || battle.chain?.frames.length) return '连锁结算'
    const turn = currentGroup(battle)
    if (turn) return cue(turn, '行动')
  }
  const me = findMyGroup(v)
  if (v.phase === 'action' && me?.alive) {
    if (me.submitted) return '已提交'
    if (!me.engaged && me.ap) return '我方行动'
  }
  return ['answer', 'encounter', 'over'].includes(v.phase) ? phaseLabel(v.phase) : ''
}

export function TopBar({ v }: { v: GameView }) {
  const mode = useAuthoritativeStore((s) => s.mode)
  const { speed, setSpeed, isAnimating, sfxEnabled, sfxVolume } = usePresentationStore()
  const { setStageLabOpen, setLogOpen, setGmDrawerOpen, setReplayOpen, setShortcutHelpOpen } = ui.getState()
  const logOpen = ui((s) => s.logOpen)
  const trueNameOpen = ui((s) => s.trueNameOpen)
  const replayOpen = ui((s) => s.replayOpen)
  const shortcutHelpOpen = ui((s) => s.shortcutHelpOpen)
  const [logAboveDialog, setLogAboveDialog] = useState(false)
  const [notifyOn, setNotifyOn] = useState(() => isTurnNotifyEnabled())
  const phase = ['answer', 'encounter'].includes(v.phase) ? 'action' : v.phase === 'over' ? 'end' : v.phase
  const chain =
    typeof v.openChain === 'number' ? getMaps()[v.mapId]?.chains[v.openChain]?.name : v.openChain
  const me = findMyGroup(v)
  const playerName = zh(me?.name ?? '主持人')
  const battle = findMyBattle(v)
  const deskOpen = ui((s) => s.gmDrawerOpen)
  // 主持台自己会写在等谁
  const turn = v.gm && deskOpen ? '' : turnLabel(v, battle)
  const hasChainPriority = !!battle?.chain?.window
  const inBattle = !!battle && (v.phase === 'battle' || (battle.over && ['end', 'over'].includes(v.phase)))
  useShortcut((e) => {
    if (e.key.toLowerCase() === 'l') {
      e.preventDefault()
      // The main modal slot is occupied during a required choice. Keep that choice mounted.
      if (logAboveDialog) setLogAboveDialog(false)
      else if (!logOpen && document.querySelector('dialog[open]')) setLogAboveDialog(true)
      else setLogOpen(!logOpen)
    } else if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
      e.preventDefault()
      setShortcutHelpOpen(!shortcutHelpOpen)
    } else if (e.code === 'Space' && inBattle && isAnimating && !hasChainPriority && !document.activeElement?.closest('button')) {
      e.preventDefault()
      director.skip()
    }
  }, true)
  // 两个账号一组时各写各的角色，一个人操控两边才叫双控
  const paired = !!me && new Set(v.players?.[me.id]?.map((p) => p.name)).size > 1
  return (
    <header className={inBattle ? 'top' : 'top map-top'}>
      {logAboveDialog &&
        createPortal(<LogDrawer v={v} close={() => setLogAboveDialog(false)} />, document.body)}
      <div className="row player">
        <button onClick={leaveToLobby}>返回大厅</button>
        <b title={playerName}>{playerName}</b>
        {me && (
          <span className="badge">{me.bot && !me.bot.u && !me.bot.s && !paired ? '双控' : roleName(v.role)}</span>
        )}
      </div>
      <div className="row track" role="group" aria-label="回合与阶段">
        <b className="round-plate">第 {v.round} 回合</b>
        {['prep', 'action', 'preparation', 'battle', 'end'].map((k) => (
          <span className={k === phase ? 'phase-step current' : 'phase-step'} aria-current={k === phase ? 'step' : undefined} key={k}>
            {phaseLabel(k)}{k === 'action' && k === phase && v.step > 0 && ` ${v.step}/${v.maxSteps}`}
          </span>
        ))}
        <strong className="turn-state" role="status" title={turn}>{turn}</strong>
        {chain && <span className="badge" title={chain}>锁链 · {chain}</span>}
      </div>
      <div className="row tools">
        <div className="row" role="group" aria-label="连锁与动画">
          {mode === 'local' && (
            <div className="choice-group segments" role="group" aria-label="连锁">
              <span>连锁</span>
              {(Object.keys(chainLabels) as ChainMode[]).map((k) => (
                <button type="button" key={k} className="choice-btn"
                  aria-pressed={v.chainMode === k} onClick={() => run(() => setChainMode(k))}>
                  {chainLabels[k]}
                </button>
              ))}
            </div>
          )}
          <button aria-label={`动画速度 ${speed} 倍`} onClick={() => setSpeed(speed === 1 ? 2 : 1)}>{speed}×</button>
          <button disabled={!isAnimating} onClick={() => director.skip()}>
            跳过动画
          </button>
        </div>
        <div className="row" role="group" aria-label="音效与提醒">
          <button aria-pressed={sfxEnabled} onClick={() => audioManager.setEnabled(!sfxEnabled)}>
            音效{sfxEnabled ? '开' : '关'}
          </button>
          <input
            type="range"
            min="0"
            max="1"
            step=".01"
            value={sfxVolume}
            aria-label="音量"
            onChange={(e) => audioManager.setVolume(+e.target.value)}
          />
          <button
            aria-pressed={notifyOn}
            title="轮到你行动时播放提示音并在后台发送浏览器通知"
            onClick={() => void setTurnNotifyEnabled(!notifyOn).then((r) => setNotifyOn(r.enabled))}
          >
            提醒{notifyOn ? '开' : '关'}
          </button>
        </div>
        <div className="row" role="group" aria-label="对局工具">
          <button aria-pressed={replayOpen} onClick={() => setReplayOpen(!replayOpen)}>
            回放
          </button>
          <button aria-pressed={shortcutHelpOpen} onClick={() => setShortcutHelpOpen(!shortcutHelpOpen)}>
            快捷键
          </button>
          {(v.gm || isDebugMode()) && <button onClick={() => setStageLabOpen(true)}>舞台演练</button>}
          {v.gm && <button aria-pressed={deskOpen} onClick={() => setGmDrawerOpen(!deskOpen)}>主持台</button>}
          {me && (
            <button aria-pressed={trueNameOpen} onClick={() => ui.getState().setTrueNameOpen(!trueNameOpen)}>
              真名
            </button>
          )}
          <button aria-pressed={logOpen} onClick={() => setLogOpen(!logOpen)}>
            战报
          </button>
        </div>
      </div>
      <FeedbackButton />
    </header>
  )
}
