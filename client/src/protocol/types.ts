import type { UsurperDraft } from '../ui/draft/usurper';
/* 圣杯杀·时缝之战 前后端与 3D 舞台共享协议类型定义 */

export type ColorCode = 'r' | 'g' | 'b' | 'none' | 'white' | 'black' | 'rainbow' | 'unknown';
export type UnitRole = 's' | 'u';
export type ChainMode = 'off' | 'auto' | 'strict';
export type GamePhase = 'lobby' | 'prep' | 'action' | 'encounter' | 'answer' | 'preparation' | 'battle' | 'end' | 'over';
export type BattleSpeed = 1 | 2;
export type ActorRendererMode = 'portrait' | 'sprite' | 'gltf';
export type ActorClip = 'idle' | 'attack' | 'hit' | 'guard' | 'ultimate' | 'defeat';
export type StageMode = 'lobby' | 'map' | 'battle';

export interface ChainFrame {
  id: string;
  seq: number;
  kind: 'attack' | 'style' | 'ability' | 'free' | 'key' | string;
  srcGroup: string;
  srcUnit: string;
  name: string;
  color: ColorCode | string | null;
  targets: string[];
  status: 'pending' | 'resolving' | 'negated' | string;
}

export interface ChainWindow {
  id: string;
  priorityGroup: string;
  eligibleGroups: string[];
  passedGroups: string[];
  triggerName: string;
  usedFree: Record<string, string[]>;
}

export interface ChainSnapshot {
  id: string;
  frames: ChainFrame[];
  window: ChainWindow | null;
  resolving: boolean;
  nextId: number;
}

export type BattleEventType =
  | 'ROUND_START'
  | 'MOVE'
  | 'SCOUT'
  | 'BATTLE_START'
  | 'TURN_START'
  | 'ATTACK_DECLARE'
  | 'RESPOND_CARDS'
  | 'SHOW_CARDS'
  | 'SHOW_RESULT'
  | 'DAMAGE_DEALT'
  | 'ATTACK_MISS'
  | 'UNIT_DYING'
  | 'UNIT_DEFEATED'
  | 'KILL'
  | 'KEY_USED'
  | 'ASK_OPEN'
  | 'BATTLE_END'
  | 'CHAIN_PUSH'
  | 'CHAIN_OPEN'
  | 'CHAIN_PASS'
  | 'CHAIN_RESOLVE'
  | 'CHAIN_NEGATE'
  | string;

export interface BattleEvent {
  seq: number;
  at: number;
  type: BattleEventType;
  payload: Record<string, any>;
  vis: 'all' | string[];
}

export interface CardView {
  id: string;
  name: string;
  kind: string;
  color: ColorCode | string;
  dmg?: number;
  bonus?: number;
  text?: string;
  body?: string;
  owner?: string;
  st?: string;
  sealed?: boolean;
  frozen?: boolean;
  shield?: boolean;
  revealed?: boolean;
  [key: string]: any;
}

export interface AbilityFxSeg {
  free?: boolean;
  swift?: boolean;
  passive?: boolean;
  card?: boolean;
  label?: string;
  cost?: {
    act?: number;
    mp?: number;
    hp?: number;
    cards?: number;
    keys?: number;
    [key: string]: any;
  };
  charge?: { need: number; [key: string]: any };
  parts: Array<{ fx: Array<Record<string, any>>; [key: string]: any }>;
  [key: string]: any;
}

export interface AbilityView {
  id: string;
  name: string;
  body: string;
  type?: string;
  hr?: string;
  character?: string;
  opt?: string;
  cdLeft?: number;
  used?: number;
  charge?: number;
  off?: boolean;
  xNow?: number;
  /** 使用时脚本自己要扣的魔力，不从消耗里付 */
  mpUse?: number;
  fx?: { segs?: AbilityFxSeg[]; [key: string]: any } | string;
  [key: string]: any;
}

export interface UnitView {
  ref: string;
  role: 'servant' | 'usurper' | string;
  name: string;
  cls?: string;
  trueName?: string;
  arch?: string;
  dead: boolean;
  hp?: number;
  maxHp?: number;
  hpMax?: number;
  mp?: number;
  maxMp?: number;
  mpMax?: number;
  ac?: number;
  keys?: number;
  tactic?: string;
  style?: string;
  styleUsed?: boolean;
  ownActions?: boolean;
  status?: string;
  statuses?: Record<string, number | any>;
  hand?: string[];
  deck?: string[];
  discard?: string[];
  deckCount?: number;
  handCount?: number;
  /** 手牌占了上限的几格、有几张不占上限；只有自己组的有 */
  handSize?: number;
  handFree?: number;
  discardCount?: number;
  abilities?: AbilityView[];
  ammo?: Record<string, number>;
  [key: string]: any;
}

/** 别的组在我面前展示过的能力，记在我方身上。u 是谁的（空：公屏展示，不知道是谁的） */
export interface SeenAbility {
  id: string;
  u: string;
  name: string;
  type?: string;
  body: string;
  /** 展示过几次、最近一次在第几回合 */
  n: number;
  r: number;
  /** 使用 · 触发 · 公屏展示 */
  how: 'use' | 'on' | 'pub';
  /** 最近一次的时点：回合/战斗/战斗轮/行动顺位 */
  k: string;
  /** 越大越新 */
  q: number;
}

/** 看到别的组往哪走了 */
export interface Trail {
  r: number;
  id: string;
  name: string;
  from: string;
  to: string;
  how: string;
}

export interface GroupView {
  id: string;
  name: string;
  alive: boolean;
  loc?: string;
  here?: string | null;
  cls?: string;
  ap?: number;
  maxAp?: number;
  battle?: string | null;
  engaged?: boolean;
  ready?: boolean;
  submitted?: Record<string, any> | null;
  encounter?: { others: string[]; forced?: string[]; decided?: boolean; targets?: string[] } | null;
  pendingDiscard?: Record<string, number>;
  /** 要弃牌时：over 超出几格 · must 至少弃几张 · w 能选的牌各占几格 · pick 弃得最少的一种弃法 */
  drop?: Record<string, { over: number; must: number; pick: string[]; w: Record<string, number> }>;
  intel?: Array<{ r: number; s: number; loc: string; text?: string; [key: string]: any }>;
  prizeOffer?: { loc: string; offer: string[] } | null;
  locHand?: string[];
  strongholds?: string[];
  /** 侦查到的别组据点，键是「组id@地点」 */
  known?: Record<string, boolean>;
  /** swap：满了时能腾出来的据点 · here：当前地点有几处自己的据点能拆 */
  sh?: { cap: number; used: number; back: boolean; any: boolean; swap?: string[]; here?: number };
  saw?: SeenAbility[];
  trail?: Trail[];
  art?: string[];
  reveal?: Record<string, any>;
  revealed?: Array<{ id: string; name: string; kind: string; color: string; owner: string }>;
  bot?: { s: boolean; u: boolean };
  units: {
    s: UnitView;
    u: UnitView;
  };
  [key: string]: any;
}

export interface PendingAttackView {
  id?: string;
  n?: number;
  srcGroup: string;
  from: string;
  target: string;
  targets?: string[];
  name?: string;
  src?: string;
  color: ColorCode | string;
  base: number | string;
  bonus?: number;
  rawBonus?: number;
  needN?: number;
  unblockable?: boolean;
  special?: boolean;
  dmgType?: string;
  maskOwn?: string;
  style?: string;
  note?: string;
  canRespond?: boolean;
  responded?: boolean;
  [key: string]: any;
}

export interface BattlePostView {
  /** null 还没决定 · 空字符串 留在原地 · 没有这一项 去向不明 */
  retreat?: string | null;
  replaced: string | number | null;
  offer: string[];
  [key: string]: any;
}

export interface BattleLeaver {
  id?: string;
  group?: string;
  name?: string;
  /** 看得到往哪走才有 */
  to?: string;
  why?: string;
  [key: string]: any;
}

export interface BattleView {
  id: string;
  loc: string;
  round: number;
  order: string[];
  groups: string[];
  turnIdx?: number;
  cur?: string;
  actionsLeft?: number;
  uLeft?: number;
  over: boolean;
  endRound?: number;
  why?: string;
  summary?: string;
  leavers?: BattleLeaver[];
  pending?: PendingAttackView | null;
  held?: PendingAttackView | null;
  post: Record<string, BattlePostView>;
  chain?: ChainSnapshot | null;
  colorHits?: Record<string, any>;
  [key: string]: any;
}

export interface StrikeView {
  id: string;
  groups: string[];
  srcGroup: string;
  over?: boolean;
  pending?: PendingAttackView | null;
  held?: PendingAttackView | null;
  [key: string]: any;
}

export interface AskView {
  id: string;
  unit: string;
  name: string;
  text?: string;
  desc?: string;
  orig?: string;
  kind?: string;
  min?: number;
  max?: number;
  need?: number;
  optional?: boolean;
  b?: string;
  options?: Array<{ id?: string; value?: any; label: string; desc?: string; cardId?: string; [key: string]: any }>;
  cards?: string[];
  /** 能力正文 */
  body?: string;
  /** 别的组的能力要我选时才有：是谁的（空：不能说是谁的） */
  from?: string;
  [key: string]: any;
}

export interface GameLogEntry {
  t?: number;
  at?: number;
  text: string;
  vis?: 'all' | string[];
  tag?: string;
  [key: string]: any;
}

export interface GameFxEntry {
  seq?: number;
  type: string;
  vis?: 'all' | string[];
  [key: string]: any;
}

export interface OfferItem {
  pid: string;
  name: string;
  body: string;
  type?: string;
  hr?: string;
  character?: string;
  location?: string;
  [key: string]: any;
}

export interface GameView {
  chainMode: ChainMode;
  eventSeq: number;
  events: BattleEvent[];
  v?: number;
  id: string;
  name: string;
  mapId: string;
  xn?: number;
  phase: GamePhase;
  round: number;
  step: number;
  maxSteps: number;
  me: string | null;
  role: UnitRole | null;
  gm?: boolean;
  canUndo?: number;
  updatedAt?: number;
  winner?: { group?: string; name?: string; why?: string; [key: string]: any } | null;
  spirits?: Record<string, number>;
  /** 每个地点的灵基是哪些组留下的；地图开局自带的不在里面 */
  spiritOf?: Record<string, string[]>;
  akasha: {
    loc: string | null;
    secret?: boolean;
    carried: boolean;
    mine: boolean;
    need: number;
    progress: number;
  };
  gmPendingCount?: number;
  asks: AskView[];
  askWait?: Array<{ who: string; name: string }>;
  askHold?: boolean;
  keyDests?: string[];
  pursuit?: Record<string, any> | null;
  /** 只有主持人的视图带下面三项 */
  pursuits?: Array<{ from: string; status: string; [key: string]: any }>;
  gmPending?: GmPendingItem[];
  players?: Record<string, Array<{ name: string; role?: string }>>;
  /** 同组在线的队友和 TA 管的角色；TA 掉线后没有这一项，可以代为操作 */
  mate?: { name: string; role: UnitRole };
  pursueWays?: any[];
  groups: GroupView[];
  battles: BattleView[];
  strikes: StrikeView[];
  cards: Record<string, CardView>;
  decls: Array<{ from: string[]; to: string; [key: string]: any }>;
  log: GameLogEntry[];
  fx: GameFxEntry[];
  fxSeq: number;
  offers: Record<string, OfferItem>;
  prizes: Array<{ pid: string; name: string; location: string; type?: string; body: string; taken: boolean }>;
  openChain: string | null;
  cuts?: string[];
  rev?: number;
  statusDefs?: Record<string, any>;
}

export interface MapNode {
  id: string;
  layer: number;
  x: number;
  y: number;
}

export interface MapEdge {
  a: string;
  b: string;
  type: 'two' | 'one' | 'fall' | 'block';
}

export interface MapChainDef {
  name: string;
  segments: Array<[string, string]>;
}

export interface MapDef {
  id: string;
  name: string;
  w: number;
  h: number;
  nw?: number;
  nh?: number;
  nodes: MapNode[];
  edges: MapEdge[];
  chains: MapChainDef[];
  chainPeriod: number;
  blockScout?: boolean;
  initialSpirits?: string[];
  rules: string;
}

export interface RoomView {
  id?: string;
  name?: string;
  phase: 'lobby' | 'drafting' | 'building' | 'done' | string;
  round?: number;
  pack?: number;
  pick?: number;
  seat?: number;
  gm?: boolean;
  watch?: boolean;
  config?: Record<string, any>;
  seats?: Array<{ name: string; bot?: boolean; kept?: string[]; build?: Record<string, any>; done?: boolean; [key: string]: any }>;
  hand?: string[];
  kept?: string[];
  cards?: Record<string, any>;
  pool?: string[];
  field?: string[];
  build?: Record<string, any>;
  flow?: MasterFlowView;
  [key: string]: any;
}

/** 御主审核线：一审 → 盲抓信物 → GM 写模组（二审）→ 御主挑一个。和 server/masterflow.js 对应 */
/** GM 给某位御主写的模组：起个名字，改写任意几条技能（键是槽位加序号） */
export interface FlowModule { id: string; name: string; edits: Record<string, string> }
export interface FlowFinal {
  u: Partial<UsurperDraft>; modules: FlowModule[]; picked: string | null
  /** ask 是御主请 GM 再改的话，note 是 GM 说的话 */
  ask: string; note: string
  st: 'write' | 'pick' | 'ok' | 'back'
}
export interface FlowMaster {
  id: string; name: string; note: string; u: Partial<UsurperDraft> | null
  st: 'empty' | 'sent' | 'back' | 'ok'; seat: number | null; online: boolean
}
export interface MasterFlowView {
  open: boolean; built: boolean; done: boolean
  /** 主持人看到完整的，其他人只有名字和一审状态 */
  masters: Array<Pick<FlowMaster, 'name' | 'st'> & Partial<FlowMaster>>
  turn: { name: string; mine: boolean } | null
  relics: Array<{ opened: boolean; by: string | null; mine: boolean; seat?: number; owner?: string; relic?: string; trueName?: string; cls?: string }> | null
  me: Pick<FlowMaster, 'name' | 'st' | 'note' | 'u'> | null
  final: FlowFinal | null
  finals?: Record<string, FlowFinal>
  /** 只有主持人看到：写好的信物，和还没定好模组的组 */
  relicText?: Record<string, string>; missing?: string[]
}

export interface AccountView {
  name: string;
  /** GM 账号：能主持，不能入座 */
  gm?: boolean;
  rooms: Array<{ id: string; name: string; phase: string; seat: number; token: string; solo: boolean; game: string | null }>;
  games: Array<{ id: string; name: string; phase: string; round: number; token: string; group: string; role: string; roles: string[]; solo: boolean }>;
}

export interface LobbyRoomItem {
  id: string;
  name: string;
  phase: string;
  players?: number;
  seats?: number;
  [key: string]: any;
}

export interface LobbyGameItem {
  id: string;
  name: string;
  phase: string;
  round?: number;
  groups?: number;
  [key: string]: any;
}

export interface MyCardSummary {
  id: string;
  name: string;
  cls: string;
  trueName: string;
  hasUsurper: boolean;
  usurperName: string;
  at: number;
  abilities: Array<{ name: string; type: string; body: string }>;
  attrs: Record<string, number>;
}

export interface LibraryCard {
  id: string;
  name: string;
  hr?: boolean;
  character?: string;
  source?: string;
  type: 'skill' | 'noble' | string;
  code?: string;
  location?: string;
  pool?: string;
  pools?: string[];
  body: string;
  kind?: string[];
  file?: string;
  pack?: string;
  fx?: string;
  witchSlot?: string;
  plus?: boolean;
}

export interface LibraryPackFile {
  pack: string;
  group: 'open' | 'dark' | 'prize' | string;
  name: string;
  id?: string;
  cards?: string[];
}

export interface LibraryData {
  version: number;
  packs: string[];
  packFiles?: LibraryPackFile[];
  cards: Record<string, LibraryCard>;
}

export interface GmPendingItem {
  id?: string;
  who?: string;
  unit?: string;
  name?: string;
  ab?: string;
  text?: string;
  body?: string;
  [key: string]: any;
}

export type WatchRatingTier = '夯' | '顶级' | '人上人' | 'NPC' | '拉完了' | '区';

export type SessionMode = 'local' | 'remote';

export interface SoloGameOptions {
  mapId?: string;
  playerCount?: number;
  mode?: 'su' | 's' | 'u';
  chainMode?: ChainMode;
  usurper?: {
    name?: string;
    title?: string;
    attrs: Record<string, number>;
    style: string;
    arch?: string;
    artPick?: number[];
    abilities?: Array<{ slot: string; name: string; body: string }>;
  };
  /** 落点；不填就随机 */
  start?: string;
}

export interface SessionAPI {
  mode: SessionMode;
  act(action: Record<string, any>): Promise<void>;
  roomAct?(action: Record<string, any>): Promise<void>;
  setChainMode(mode: ChainMode): Promise<void>;
  disconnect(): void;
}

export interface VfxSpec {
  kind: 'slash' | 'projectile' | 'magicCircle' | 'guardSpark' | 'shockwave' | 'holyPillar' | 'spiritWisp' | 'trueNameReveal' | 'trueNameReject' | 'spiritDrain' | 'spiritBreak';
  fromUnit?: string;
  toUnit?: string;
  nodeId?: string;
  color?: string;
  durationMs?: number;
  scale?: number;
}

export interface ScreenPos {
  x: number;
  y: number;
  visible: boolean;
}

export interface StageActorSpec {
  ref: string;
  groupId: string;
  name: string;
  cls?: string;
  role: 'servant' | 'usurper';
  side: 'ally' | 'enemy';
  dead: boolean;
}

export interface StageAPI {
  readonly isMap?: boolean;
  setMode(mode: StageMode): void;
  setMapInset(bottom: number): void;
  /** 大厅星盘的圆心对准屏幕上的这个点 */
  setLobbyFocus(x: number, y: number): void;
  playLobbyIntro(): void;
  skipLobbyIntro(): void;
  syncMap(map: MapDef | null, view: GameView | null, highlights?: { move?: string[]; scout?: string[]; current?: string | null; akasha?: string | null; selected?: string | null; chain?: string[]; landing?: boolean; jump?: string[]; strongholds?: { own: string[]; foe: string[] }; absorb?: { loc?: string; n: number; need: number } }): void;
  syncBattle(view: GameView | null): void;
  setActorMode(mode: ActorRendererMode): void;
  loadCustomGltf(unitRef: string, url: string): Promise<void>;
  playActorClip(unitRef: string, clip: ActorClip, opts?: { durationMs?: number; onImpact?: () => void }): void;
  playVfx(spec: VfxSpec): void;
  cameraFocus(unitRefOrNodeId: string): void;
  cameraShake(intensity: number): void;
  cameraUltimate(unitRef: string, durationMs?: number): Promise<void>;
  cameraRestore(): void;
  getActorScreenPos(unitRef: string): ScreenPos;
  getNodeScreenPos(nodeId: string): ScreenPos;
  getCenterScreenPos(): ScreenPos;
  onNodeClick(cb: (nodeId: string) => void): () => void;
  onActorClick(cb: (unitRef: string) => void): () => void;
  setSelectedTarget?(unitRef: string | null): void;
  hover?(clientX: number, clientY: number): void;
  dispose(): void;
}

export interface FloatingNumber {
  id: string;
  text: string;
  x: number;
  y: number;
  color: string;
  kind: 'dmg' | 'heal' | 'miss' | 'chain' | 'key';
  createdAt: number;
}

export interface FlyingCardAnim {
  id: string;
  name: string;
  color: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  durationMs: number;
  kind?: string;
  dmg?: number | string;
  isResponse?: boolean;
}

export interface ScreenFlash {
  id: string;
  tone: 'hit' | 'guard' | 'chain' | 'ultimate' | 'truth' | 'spirit';
  intensity: number;
}

export interface ActiveBanner {
  id: string;
  title: string;
  subtitle?: string;
  tone: 'gold' | 'vermilion' | 'ink';
  /** 贴近顶栏显示，让出画面正中 */
  high?: boolean;
  /** 没有底框的巨大字，只给最重要的时刻 */
  big?: boolean;
}

/** 展示手牌的技能：先亮牌，再播怎么结算 */
export interface CardReveal {
  name: string;
  /** 谁展示的 → 对谁 */
  by: string;
  to?: string;
  shown: { id: string; name: string; color: string; kind: string }[];
  /** 结算文字；没有就是还在亮牌 */
  note?: string;
  /** 因此被弃掉的牌 */
  lost?: { id: string; name: string; color: string; kind: string }[];
}

export interface ChainAnimState {
  activeFrameId: string | null;
  phase: 'push' | 'open' | 'pass' | 'resolve' | 'negate' | null;
  label?: string;
}
