import type {
  AccountView, ChainMode, GameView, LobbyGameItem, LobbyRoomItem, RoomView, SessionAPI, UnitRole, WatchRatingTier,
} from '../protocol/types'
import { director } from '../director/Director'
import { useAuthoritativeStore as authority } from '../stores/authoritative'
import { useInteractionStore } from '../stores/interaction'
import { localSession } from './LocalSession'
import {
  clearExplicitLobby,
  clearSavedSession,
  isExplicitLobby,
  loadSavedSession,
  saveRemoteConnection,
  type SavedRemoteConnection,
} from './sessionPersistence'

type Payload = Record<string, unknown>
type Channel = 'room' | 'game'
type Snapshot = (RoomView | GameView) & { serverNow?: number }
type Connection = {
  channel: Channel
  id: string
  token?: string
  key?: string
  role?: UnitRole
  seat?: number
  watch?: boolean
}
type RoomTicket = { id: string; token: string; seat: number }
type JoinReply = { pending: true; request: string } | { rejected: true; reason: string } | {
  room: string; token: string; seat: number; approved?: boolean
}
type GameTicket = { id: string; token: string; group: string; roles: UnitRole[] }
type AccountReply = { session: string; account: AccountView }
type Info = { online: boolean; rooms: LobbyRoomItem[]; serverNow: number }
type ActionReply = { view: Snapshot; deleted?: false } | { deleted: true }

class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

let requestNo = 0
function cid() {
  return globalThis.crypto?.randomUUID?.() ??
    [Date.now().toString(36), (++requestNo).toString(36), Math.random().toString(36).slice(2)].join('-')
}

async function request<T>(path: string, body?: Payload, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET', cache: 'no-store', signal,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify({ ...body, cid: cid() }) : undefined,
  })
  const data = await response.json()
  if (!response.ok || data.error) throw new RequestError(data.error || 'HTTP ' + response.status, response.status)
  return data
}

function accountToken() {
  try {
    const saved = localStorage.getItem('dgoAccountSession')
    if (saved) return saved
    const legacy = sessionStorage.getItem('dgoAccountSession') || ''
    if (legacy) {
      localStorage.setItem('dgoAccountSession', legacy)
      sessionStorage.removeItem('dgoAccountSession')
    }
    return legacy
  } catch { return '' }
}

// 旧版把主持人密钥存在本机。现在权限跟着 GM 账号走，见到就清掉
try { localStorage.removeItem('dgoGmKeyV1') } catch { /* Storage may be disabled. */ }

// gameView(watch) contains only public groups and a short list of log strings.
// Keep those data intact and supply the empty collections the director consumes.
function spectatorView(view: GameView): GameView & { watch: true } {
  return {
    ...view, watch: true, me: null, role: null, gm: false,
    chainMode: view.chainMode ?? authority.getState().lastChainMode,
    eventSeq: view.eventSeq ?? 0, events: view.events ?? [],
    battles: view.battles ?? [], strikes: view.strikes ?? [], asks: view.asks ?? [],
    cards: view.cards ?? {}, decls: view.decls ?? [], offers: view.offers ?? {},
    prizes: view.prizes ?? [], fx: view.fx ?? [], fxSeq: view.fxSeq ?? 0,
    log: (view.log ?? []).map(entry => typeof entry === 'string' ? { text: entry } : entry),
  }
}

function waitForApproval(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, 1500)
    function cancel() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
  })
}

export class RemoteSession implements SessionAPI {
  readonly mode = 'remote'
  private session = accountToken()
  private lifetime = new AbortController()
  private connection?: Connection
  private source?: EventSource
  private reconnect?: ReturnType<typeof setTimeout>
  private polling?: ReturnType<typeof setTimeout>
  private retryMs = 1000
  private serverNow = 0
  private revision = 0

  private async foreground<T>(operation: () => Promise<T>) {
    const { signal } = this.lifetime
    authority.getState().setError(null)
    try {
      return await operation()
    } catch (error) {
      if (!signal.aborted) authority.getState().setError(message(error))
      throw error
    }
  }

  async fetchInfo() {
    const data = await request<Info>('info')
    // Public lists carry full seat/group arrays on this server. Keep them for
    // seat selectors and expose counts as specified by the lobby protocol.
    const rooms = data.rooms.map(r => Array.isArray(r.seats)
      ? { ...r, seatList: r.seats, seats: r.seats.length, players: r.seats.filter(s => s.taken).length }
      : r)
    authority.getState().setLists(rooms, authority.getState().gamesList)
    return { ...data, rooms }
  }

  async refreshLists() {
    return this.foreground(async () => {
      const [info, list] = await Promise.all([this.fetchInfo(), request<{ games: LobbyGameItem[] }>('game/list')])
      const games = list.games.map(g => Array.isArray(g.groups)
        ? { ...g, groupList: g.groups, groups: g.groups.length } : g)
      authority.getState().setLists(info.rooms, games)
      return { rooms: info.rooms, games }
    })
  }

  private remember(token: string, account: AccountView | null) {
    this.session = token
    try {
      if (token) localStorage.setItem('dgoAccountSession', token)
      else localStorage.removeItem('dgoAccountSession')
      sessionStorage.removeItem('dgoAccountSession')
    } catch { /* An in-memory login still works with storage disabled. */ }
    this.setIdentity(account)
  }

  private get accountGmKey() {
    return this.session && 'acct.' + this.session
  }

  /** 主持权限只来自 GM 账号，登录、换号、登出时一起变 */
  private setIdentity(account: AccountView | null) {
    const key = account?.gm ? this.accountGmKey : ''
    const lost = !!authority.getState().gmKey && !key
    authority.getState().setAccount(account)
    authority.getState().setGmKey(key)
    if (lost) this.leaveHosting()
  }

  /** 改密码后服务器换了登录凭证 */
  renewSession(session: string) {
    this.session = session
    this.setIdentity(authority.getState().account)
  }

  /** 只建账号，不自动登录：界面提示注册成功，再由玩家自己登录 */
  register(name: string, password: string, gmKey?: string) {
    return this.foreground(async () => {
      const result = await request<AccountReply>('account/register', {
        name, password, ...(gmKey === undefined ? {} : { kind: 'gm', gmKey }),
      })
      // 服务器注册时顺手发了登录凭证，这里用不到，作废掉
      void request('account/logout', { session: result.session }).catch(() => {})
      return result.account
    })
  }

  login(name: string, password: string, gm = false) {
    return this.foreground(async () => {
      const result = await request<AccountReply>('account/login', { name, password, ...(gm && { kind: 'gm' }) })
      this.remember(result.session, result.account)
      return result.account
    })
  }

  async fetchMe() {
    if (!this.session) {
      this.setIdentity(null)
      return null
    }
    const session = this.session
    try {
      const account = await request<AccountView>('account/me', { session })
      if (session === this.session) this.setIdentity(account)
      return account
    } catch (error) {
      if (error instanceof RequestError && [401, 403].includes(error.status)) {
        if (session === this.session) this.remember('', null)
        return null
      }
      throw error
    }
  }

  async logout() {
    const session = this.session
    this.remember('', null)
    clearSavedSession(true)
    if (authority.getState().mode === 'remote') this.closeView()
    if (session) await this.foreground(() => request('account/logout', { session }))
  }

  private leaveHosting() {
    const saved = loadSavedSession()
    if (saved?.mode === 'remote' && saved.connection.key) clearSavedSession()
    if (this.connection?.key) this.closeView()
    useInteractionStore.getState().setGmDrawerOpen(false)
  }

  enterGmGame(gameId: string) {
    const key = authority.getState().gmKey
    return this.enter(async () => {
      if (!key) throw new Error('请先登录主持用的账号')
      return { connection: { channel: 'game', id: gameId, key }, ticket: gameId }
    }).then(id => {
      useInteractionStore.getState().setGmDrawerOpen(true)
      return id
    })
  }

  /** 主持人从大厅回到自己开的房间 */
  enterGmRoom(roomId: string) {
    const key = authority.getState().gmKey
    return this.enter(async () => {
      if (!key) throw new Error('请先登录主持用的账号')
      return { connection: { channel: 'room', id: roomId, key }, ticket: roomId }
    })
  }

  async fetchGmGameState(gameId: string): Promise<GameView> {
    const key = authority.getState().gmKey
    if (!key) throw new Error('请先登录主持用的账号')
    const params = new URLSearchParams({ game: gameId, key })
    return request<GameView>('game/state?' + params, undefined, this.lifetime.signal)
  }

  private enter<T>(open: (signal: AbortSignal) => Promise<{ connection: Connection; ticket: T }>) {
    const previous = this.connection && { ...this.connection }
    const { gameView, roomView } = authority.getState()
    this.disconnect()
    localSession.disconnect()
    const store = authority.getState()
    store.resetSession()
    store.setSession({ mode: 'remote' })
    director.reset()
    const { signal } = this.lifetime
    return this.foreground(async () => {
      store.setBusy(true)
      try {
        const { connection, ticket } = await open(signal)
        signal.throwIfAborted()
        this.connection = connection
        const { channel, id, token, role } = connection
        store.setSession({
          mode: 'remote', token: token ?? null, role: role ?? null,
          gameId: channel === 'game' ? id : null, roomId: channel === 'room' ? id : null,
        })
        await this.readState(connection)
        signal.throwIfAborted()
        saveRemoteConnection(connection, authority.getState().account?.name ?? null)
        this.subscribe(connection)
        return ticket
      } catch (error) {
        if (!signal.aborted) {
          this.connection = previous
          store.resetSession()
          // Keep a completed draft usable if the server refuses game creation.
          if (previous) {
            store.setSession({
              gameView, roomView, token: previous.token ?? null, role: previous.role ?? null,
              gameId: previous.channel === 'game' ? previous.id : null,
              roomId: previous.channel === 'room' ? previous.id : null,
            })
            if (gameView) director.ingest(gameView)
            this.subscribe(previous)
          }
        }
        throw error
      } finally {
        if (!signal.aborted) store.setBusy(false)
      }
    })
  }

  createSoloDraft(payload: Payload) {
    return this.enter(async signal => {
      const ticket = await request<RoomTicket>('solo/draft', { ...payload, session: this.session }, signal)
      return { ticket, connection: { channel: 'room', ...ticket } }
    })
  }

  createSoloGame(payload: Payload) {
    const { roomId, token, lastChainMode } = authority.getState()
    return this.enter(async signal => {
      const ticket = await request<GameTicket>('solo/game', {
        room: roomId, token, count: payload.playerCount, ...payload,
        session: this.session, chainMode: payload.chainMode ?? lastChainMode,
      }, signal)
      return { ticket, connection: { channel: 'game', id: ticket.id, token: ticket.token, role: ticket.roles[0] } }
    })
  }

  createRoom(payload: Payload) {
    const key = String(payload.key ?? authority.getState().gmKey)
    return this.enter(async signal => {
      const ticket = await request<{ id: string }>('room/create', { ...payload, key }, signal)
      return { ticket, connection: { channel: 'room', id: ticket.id, key } }
    })
  }

  joinRoom(roomId: string, seat?: number) {
    const token = authority.getState().account?.rooms.find(r => r.id === roomId)?.token
    return this.enter(async signal => {
      const credentials = { room: roomId, session: this.session }
      let ticket = await request<JoinReply>('room/join', { ...credentials, seat, token }, signal)
      const asked = 'pending' in ticket ? ticket.request : null
      try {
        while ('pending' in ticket) {
          await waitForApproval(signal)
          ticket = await request<JoinReply>('room/join/status', { ...credentials, request: ticket.request }, signal)
        }
      } catch (error) {
        // 不等了就把申请撤回，免得主持人那边还挂着
        if (asked && signal.aborted) void request('room/join/cancel', { ...credentials, request: asked }).catch(() => {})
        throw error
      }
      if ('rejected' in ticket) throw new Error(ticket.reason)
      return { ticket, connection: { channel: 'room', id: roomId, token: ticket.token, seat: ticket.seat } }
    })
  }

  /** 以御主身份进房间，不占轮抓座位 */
  joinMaster(room: string) {
    return this.enter(async signal => {
      const ticket = await request<{ room: string; token: string }>('room/master', { room, session: this.session }, signal)
      return { ticket, connection: { channel: 'room', id: ticket.room, token: ticket.token } }
    })
  }

  joinGame(gameId: string, group: string, role: UnitRole) {
    return this.enter(async signal => {
      const ticket = await request<{ token: string; group: string; role: UnitRole }>('game/join', {
        game: gameId, group, role, session: this.session,
      }, signal)
      return { ticket, connection: { channel: 'game', id: gameId, token: ticket.token, role: ticket.role } }
    })
  }

  // /room/join and /game/join are player-only. Both state and SSE authenticate
  // spectators with watch=1 and an account session, without a player token.
  private watch(channel: Channel, id: string, seat?: number) {
    return this.enter(async () => {
      if (!this.session) throw new Error('请先登录账号再观战')
      return { connection: { channel, id, watch: true, seat }, ticket: id }
    })
  }

  watchRoom(roomId: string, seat?: number) { return this.watch('room', roomId, seat) }
  watchGame(gameId: string) { return this.watch('game', gameId) }

  rateSeat(roomId: string, tier: WatchRatingTier) {
    return this.foreground(async () => {
      const c = this.connection
      if (!c?.watch || c.channel !== 'room' || c.id !== roomId) throw new Error('请先观战该房间')
      const { view } = await request<{ view: RoomView }>('room/rate', {
        room: roomId, session: this.session, watch: '1', token: c.token, tier,
      }, this.lifetime.signal)
      this.accept(c, view)
    })
  }

  async resume(connection: SavedRemoteConnection) {
    // 存档里若是别的账号或旧版密钥的主持席，不再接回
    if (connection.key && connection.key !== this.accountGmKey) return clearSavedSession()
    try {
      await this.enter(async () => ({ ticket: connection, connection }))
    } catch {
      clearSavedSession()
      this.disconnect()
      director.reset()
      authority.getState().resetSession()
    }
  }

  resumeAccountRoom(room: AccountView['rooms'][number]) {
    clearExplicitLobby()
    return this.resume({ channel: 'room', id: room.id, token: room.token, seat: room.seat })
  }

  resumeAccountGame(game: AccountView['games'][number]) {
    clearExplicitLobby()
    const role: UnitRole = game.role === 'u' ? 'u' : 's'
    return this.resume({ channel: 'game', id: game.id, token: game.token, role })
  }

  async bootAccount() {
    const account = await this.fetchMe()
    if (!account) return null
    const saved = loadSavedSession()
    if (saved) {
      if (saved.accountName && saved.accountName !== account.name) {
        clearSavedSession()
      } else {
        return account
      }
    }
    if (isExplicitLobby()) return account
    if (authority.getState().gameView || authority.getState().roomView) return account
    if (account.games.length > 0) {
      await this.resumeAccountGame(account.games[0])
    } else if (account.rooms.length > 0) {
      await this.resumeAccountRoom(account.rooms[0])
    }
    return account
  }

  private credentials(c: Connection) {
    const params: Record<string, string> = { [c.channel]: c.id }
    if (c.watch) {
      params.watch = '1'
      params.session = this.session
      if (c.channel === 'room' && c.seat != null) params.as = String(c.seat)
      return params
    }
    if (c.token) params.token = c.token
    if (c.key) params.key = c.key
    if (c.role) params.role = c.role
    return params
  }

  private send(channel: Channel, action: Payload) {
    return this.foreground(async () => {
      const c = this.connection
      if (!c || c.channel !== channel) throw new Error('请先加入房间或对局')
      if (c.watch) throw new Error('观战时不能操作玩家席位')
      const result = await request<ActionReply>(channel + '/act', {
        ...this.credentials(c), action,
      }, this.lifetime.signal)
      if (this.connection !== c) return
      if (result.deleted) this.closeView()
      else this.accept(c, result.view)
    })
  }

  act(action: Payload) { return this.send('game', action) }
  roomAct(action: Payload) { return this.send('room', action) }
  setChainMode(mode: ChainMode) { return this.act({ type: 'setChainMode', mode }) }

  private accept(c: Connection, view: Snapshot) {
    if (c !== this.connection || authority.getState().mode !== 'remote') return
    if (view.serverNow != null && view.serverNow < this.serverNow) return
    this.serverNow = view.serverNow ?? this.serverNow
    this.revision++
    if (c.channel === 'game') {
      const game = c.watch ? spectatorView(view as GameView) : (view as GameView)
      authority.getState().setGameView(game)
      director.ingest(game)
    } else {
      const room = view as RoomView
      if (c.watch) {
        // The server locks the account on the first GET. Replaying "as" on
        // reconnect would immediately undo a subsequent unlock by the host.
        delete c.seat
        authority.getState().setRoomView({
          ...room, watch: true, gm: false, seat: room.watchSeat ?? undefined,
          watchLocked: room.watchLocked ?? (room.watchSeat != null),
        })
        return
      }
      authority.getState().setRoomView({ ...room, seat: c.seat ?? room.seat, gm: !!c.key || room.gm })
    }
  }

  private async readState(c: Connection) {
    const revision = this.revision
    const params = new URLSearchParams(this.credentials(c))
    const view = await request<Snapshot>(c.channel + '/state?' + params, undefined, this.lifetime.signal)
    if (revision === this.revision) this.accept(c, view)
  }

  private subscribe(c: Connection) {
    if (this.connection !== c) return
    if (typeof EventSource === 'undefined') {
      this.poll(c)
      return
    }
    let source: EventSource
    try {
      source = new EventSource('/api/' + c.channel + '/events?' + new URLSearchParams(this.credentials(c)))
    } catch {
      this.recover(c)
      return
    }
    this.source = source
    // Some proxies buffer the first SSE message without closing the socket.
    // Continue reading snapshots until the stream actually delivers a view.
    this.poll(c)
    source.onmessage = event => {
      if (source !== this.source) return
      try {
        this.accept(c, JSON.parse(event.data))
        this.retryMs = 1000
        clearTimeout(this.polling)
        this.polling = undefined
      } catch { this.recover(c) }
    }
    source.addEventListener('gone', event => {
      if (source !== this.source) return
      let reason = '房间或对局已关闭'
      try { reason = JSON.parse(event.data).reason || reason } catch { /* use the default */ }
      this.closeView(reason)
    })
    source.onerror = () => {
      if (this.source === source) this.recover(c)
    }
  }

  private recover(c: Connection) {
    const source = this.source
    this.source = undefined
    source?.close()
    this.poll(c)
    this.reconnect = setTimeout(() => this.subscribe(c), this.retryMs)
    this.retryMs = Math.min(this.retryMs * 2, 30000)
  }

  private poll(c: Connection) {
    if (this.polling !== undefined) return
    const tick = async () => {
      if (this.connection !== c) return
      try {
        await this.readState(c)
      } catch (error) {
        if (this.connection !== c) return
        if (error instanceof RequestError && [401, 403, 404, 410].includes(error.status)) {
          this.closeView(message(error))
          return
        }
        authority.getState().setError(message(error))
      }
      if (this.connection === c && this.polling !== undefined) this.polling = setTimeout(tick, 2000)
    }
    this.polling = setTimeout(tick, 600)
  }

  private closeView(reason?: string) {
    clearSavedSession()
    this.disconnect()
    director.reset()
    authority.getState().resetSession()
    if (reason) authority.getState().setError(reason)
  }

  disconnect() {
    this.connection = undefined
    this.lifetime.abort()
    this.lifetime = new AbortController()
    const source = this.source
    this.source = undefined
    source?.close()
    clearTimeout(this.reconnect)
    clearTimeout(this.polling)
    this.reconnect = this.polling = undefined
    this.serverNow = this.revision = 0
    this.retryMs = 1000
  }
}

export const remoteSession = new RemoteSession()

authority.subscribe((state, previous) => {
  if (previous.mode === 'remote' && state.mode === 'local') remoteSession.disconnect()
})
