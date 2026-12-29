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
import { findMyBattle, findMyGroup, phaseLabel, roleName } from '../common/uiHelpers'
import { useShortcut } from '../common/useShortcut'
import { run } from '../common/Controls'
import { LogDrawer } from '../modals/LogDrawer'
export const chainLabels: Record<ChainMode, string> = { auto: '自动', strict: '严格', off: '关闭' }
export function TopBar({ v }: { v: GameView }) {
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
  const playerName = zh(me?.name ?? '主持席')
  const battle = findMyBattle(v)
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
    } else if (e.code === 'Space' && inBattle && isAnimating && !hasChainPriority) {
      e.preventDefault()
      director.skip()
    }
  }, true)
  return (
    <header className="top">
      {logAboveDialog &&
        createPortal(<LogDrawer v={v} close={() => setLogAboveDialog(false)} />, document.body)}
      <div className="row player">
        <button onClick={leaveToLobby}>返回大厅</button>
        <b title={playerName}>{playerName}</b>
        {me && (
          <span className="badge">{me.bot && !me.bot.u && !me.bot.s ? '双控' : roleName(v.role)}</span>
        )}
      </div>
      <div className="row track">
        <b>第 {v.round} 回合</b>
        {['prep', 'action', 'preparation', 'battle', 'end'].map((k) => (
          <span className={k === phase ? 'current' : ''} aria-current={k === phase ? 'step' : undefined} key={k}>
            {phaseLabel(k)}
          </span>
        ))}
        {chain && <span className="badge" title={chain}>锁链 · {chain}</span>}
      </div>
      <div className="row tools">
        <div className="row" role="group" aria-label="连锁与动画">
          <label>
            连锁{' '}
            <select
              value={v.chainMode}
              onChange={(e) => run(() => setChainMode(e.target.value as ChainMode))}
            >
              {Object.entries(chainLabels).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <button onClick={() => setSpeed(speed === 1 ? 2 : 1)}>{speed} 倍速</button>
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
          <button onClick={() => setStageLabOpen(true)}>舞台演练</button>
          {v.gm && <button onClick={() => setGmDrawerOpen(true)}>主持席</button>}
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
    </header>
  )
}
