import type { ChainMode, SessionAPI } from '../protocol/types'
import { director } from '../director/Director'
import { useAuthoritativeStore } from '../stores/authoritative'
import { useInteractionStore } from '../stores/interaction'
import { localSession } from './LocalSession'
import { remoteSession } from './RemoteSession'
import { clearPausedLocal, clearSavedSession, loadPausedLocal, loadSavedSession, pauseLocalSession } from './sessionPersistence'

export function getActiveSession(): SessionAPI {
  return useAuthoritativeStore.getState().mode === 'remote' ? remoteSession : localSession
}

export function act(action: Record<string, any>) {
  return getActiveSession().act(action)
}

export function setChainMode(mode: ChainMode) {
  return getActiveSession().setChainMode(mode)
}

export function restoreSession() {
  const saved = loadSavedSession()
  const restored = saved
    ? saved.mode === 'local'
      ? localSession.restore(saved)
      : (void remoteSession.resume(saved.connection), true)
    : false
  void remoteSession.bootAccount()
  return restored
}

/** 接着玩上次退出来的单人进度 */
export function resumePausedLocal() {
  const saved = loadPausedLocal()
  if (!saved || !localSession.restore(saved)) throw new Error('上次的进度打不开了')
  clearPausedLocal()
}

export function leaveToLobby() {
  pauseLocalSession()
  clearSavedSession(true)
  getActiveSession().disconnect()
  director.reset()
  useAuthoritativeStore.getState().resetSession()
  useInteractionStore.setState(useInteractionStore.getInitialState(), true)
}
