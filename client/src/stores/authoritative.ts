import { create } from 'zustand'
import type {
  AccountView, ChainMode, GameView, LobbyGameItem, LobbyRoomItem, RoomView, SessionMode, UnitRole,
} from '../protocol/types'

interface Session {
  mode: SessionMode
  gameView: GameView | null
  roomView: RoomView | null
  gameId: string | null
  roomId: string | null
  token: string | null
  role: UnitRole | null
  lastChainMode: ChainMode
}

interface AuthoritativeState extends Session {
  account: AccountView | null
  gmKey: string
  error: string | null
  busy: boolean
  roomsList: LobbyRoomItem[]
  gamesList: LobbyGameItem[]
  setSession(session: Partial<Session>): void
  setGameView(view: GameView | null): void
  setRoomView(view: RoomView | null): void
  setAccount(account: AccountView | null): void
  setGmKey(key: string): void
  setError(error: string | null): void
  setBusy(busy: boolean): void
  setLists(rooms: LobbyRoomItem[], games: LobbyGameItem[]): void
  resetSession(): void
}

const emptySession = {
  gameView: null, roomView: null, gameId: null, roomId: null,
  token: null, role: null, error: null, busy: false,
}

export const useAuthoritativeStore = create<AuthoritativeState>((set) => ({
  ...emptySession,
  mode: 'local', lastChainMode: 'auto', account: null, gmKey: '', roomsList: [], gamesList: [],
  setSession: (session) => set(session),
  setGameView: (gameView) => set(gameView ? { gameView, lastChainMode: gameView.chainMode } : { gameView }),
  setRoomView: (roomView) => set({ roomView }),
  setAccount: (account) => set({ account }),
  setGmKey: (gmKey) => set({ gmKey }),
  setError: (error) => set({ error }),
  setBusy: (busy) => set({ busy }),
  setLists: (roomsList, gamesList) => set({ roomsList, gamesList }),
  // A lobby return keeps the signed-in identity, lists and preferences.
  resetSession: () => set(emptySession),
}))
