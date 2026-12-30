import type { BattleEvent, ChainAnimState, GameView, ScreenPos, StageAPI } from '../protocol/types'
import { audioManager } from '../runtime/AudioManager'
import { usePresentationStore as presentation } from '../stores/presentation'
import { zh } from '../ui/common/labels'
import { unitName } from '../ui/common/uiHelpers'

const chainCues = new Map<string, [ChainAnimState['phase'], string, string]>([
  ['CHAIN_PUSH', ['push', 'chainPush', '加入连锁']],
  ['CHAIN_OPEN', ['open', 'chainOpen', '等待响应']],
  ['CHAIN_PASS', ['pass', 'chainPass', '让过']],
  ['CHAIN_RESOLVE', ['resolve', 'chainResolve', '连锁结算']],
  ['CHAIN_NEGATE', ['negate', 'chainNegate', '无效']],
  ['CHAIN_NEGATED', ['negate', 'chainNegate', '无效']],
])

const animated = new Set([
  ...chainCues.keys(), 'ROUND_START', 'MOVE', 'SCOUT', 'BATTLE_START', 'BATTLE_END', 'TURN_START',
  'ATTACK_DECLARE', 'RESPOND_CARDS', 'DAMAGE_DEALT', 'ATTACK_MISS', 'KEY_USED',
  'UNIT_DYING', 'UNIT_DEFEATED', 'KILL', 'ULTIMATE', 'TRUE_NAME', 'SHOW_CARDS', 'SHOW_RESULT', 'SPIRIT_ABSORB',
])

export function isAnimated(e: BattleEvent) { return animated.has(e.type) }

export function timeScale(view: GameView) {
  const priority = view.me && view.battles.some(b => b.chain?.window?.priorityGroup === view.me)
  return (priority ? 0.6 : 1) / presentation.getState().speed
}

function center(stage: StageAPI | null): ScreenPos {
  return stage?.getCenterScreenPos() ?? {
    x: (globalThis.innerWidth || 0) / 2, y: (globalThis.innerHeight || 0) / 2, visible: true,
  }
}

function anchor(stage: StageAPI | null, ref?: string, node?: string) {
  const actor = ref && stage?.getActorScreenPos(ref)
  if (actor && actor.visible) return actor
  const location = node && stage?.getNodeScreenPos(node)
  return location && location.visible ? location : center(stage)
}

// Called once at the cue's impact. Return its remaining screen time in milliseconds.
export function playSequence(event: BattleEvent, stage: StageAPI | null, view: GameView, scale: number) {
  const { type, payload: p } = event
  const id = view.id + '-' + event.seq
  const ui = presentation.getState()
  const from = p.from ?? p.srcUnit ?? p.unit
  const target = p.target ?? p.targets?.[0] ?? p.unit
  const color = p.color ?? 'none'
  const chain = chainCues.get(type)
  if (chain) {
    const [phase, sound, label] = chain
    const battle = view.battles.find(b => b.id === p.battle)
    const activeFrameId = p.frameId ?? battle?.chain?.frames.at(-1)?.id ?? ui.chainAnimState.activeFrameId
    audioManager.play(sound)
    ui.setChainAnimState({ phase, activeFrameId, label: p.name ? label + ' · ' + p.name : label })
    // The engine labels noble abilities as "ability" or "free". Only use
    // details already visible to this player to identify them.
    const source = view.groups.find(g => g.id === p.srcGroup)
    const unit = Object.values(source?.units ?? {}).find(u => u.ref === from)
    const noble = unit?.abilities?.some(a => a.type === 'noble' && a.name === p.name)
    if (phase === 'resolve' && (p.kind === 'ultimate' || p.kind === 'noble' || p.ultimate || noble)) {
      return ultimate(stage, from, scale)
    }
    return (phase === 'pass' ? 145 : 245) * scale
  }

  switch (type) {
    case 'TRUE_NAME': {
      const ok = p.ok === true
      const durationMs = (ok ? 1100 : 680) * scale
      const battle = stage?.isMap == null ? view.phase === 'battle' : !stage.isMap
      audioManager.play(ok ? 'trueNameOk' : 'trueNameFail')
      stage?.playVfx({
        kind: ok ? 'trueNameReveal' : 'trueNameReject', durationMs,
        toUnit: battle ? p.targetUnit : undefined, // 地图上固定在画面正中，不暴露对方位置
      })
      if (ok) ui.setScreenFlash({ id, tone: 'truth', intensity: 0.78 })
      stage?.cameraShake(ok ? 0.42 : 0.2)
      ui.setActiveBanner(ok
        ? { id, title: '真名看破', subtitle: (p.targetName ?? '') + ' · ' + (p.real ?? ''), tone: 'gold', high: !battle }
        : { id, title: '看破失败', subtitle: '「' + (p.guess ?? '') + '」并非真名', tone: 'vermilion', high: !battle })
      return durationMs
    }
    case 'ATTACK_DECLARE':
    case 'RESPOND_CARDS': {
      const response = type === 'RESPOND_CARDS'
      const snapshot = p.card ?? p.cards?.find?.(Boolean)
      const card = typeof snapshot === 'string' ? view.cards?.[snapshot] : snapshot
      const source = response ? p.unit ?? from ?? target : from
      const tint = p.color ?? card?.color ?? 'none'
      audioManager.play(response ? 'respond' : 'attack', { ...p, color: tint })
      const start = anchor(stage, source, p.loc)
      const end = center(stage)
      const durationMs = (response ? 400 : 360) * scale
      ui.setFlyingCard({
        id, name: p.name || card?.name || (response ? '响应' : '攻击'), color: tint,
        kind: p.kind ?? card?.kind ?? (response ? 'response' : 'attack'),
        dmg: p.dmg ?? card?.dmg ?? p.base, isResponse: response,
        fromX: start.x, fromY: start.y,
        toX: end.x, toY: end.y, durationMs,
      })
      stage?.playActorClip(source, response ? 'guard' : 'attack', { durationMs })
      stage?.playVfx({
        kind: response ? 'guardSpark' : p.projectile || tint === 'b' ? 'projectile' : 'slash',
        fromUnit: source, toUnit: target ?? source, color: response ? 'gold' : tint, durationMs,
      })
      return durationMs
    }
    case 'SHOW_CARDS':
    case 'SHOW_RESULT': {
      const result = type === 'SHOW_RESULT'
      const durationMs = (result ? 1900 : 1500) * scale
      audioManager.play(result && !p.cards?.length ? 'miss' : result ? 'discard' : 'respond')
      presentation.setState({
        reveal: {
          name: p.name, by: unitName(view, p.unit), to: p.target && unitName(view, p.target),
          shown: (result ? p.shown : p.cards) ?? [], note: p.note, lost: p.cards && result ? p.cards : undefined,
        },
      })
      return durationMs
    }
    case 'DAMAGE_DEALT':
    case 'ATTACK_MISS': {
      const miss = type === 'ATTACK_MISS'
      const amount = Math.max(0, Number(p.dmg ?? p.before - p.after) || 0)
      const heavy = !miss && amount >= 5
      const durationMs = (heavy ? 520 : 680) * scale
      audioManager.play(miss ? 'guard' : 'hit', p)
      if (miss) stage?.playActorClip(target, 'guard', { durationMs })
      else {
        const intensity = Math.min(0.9, 0.46 + 0.05 * amount)
        if (target) {
          ui.triggerUnitHit(target)
          if (target.split(':')[0] === (view.me ?? 'g0')) {
            ui.setScreenFlash({ id, tone: 'hit', intensity })
          }
        }
        stage?.cameraShake(heavy ? Math.min(1, intensity + 0.12) : intensity)
        if (heavy && target) {
          stage?.playVfx({ kind: 'slash', toUnit: target, color, durationMs: 180 * scale })
        }
      }
      stage?.playVfx({ kind: miss ? 'guardSpark' : 'shockwave', toUnit: target, color, durationMs })
      const { x, y } = anchor(stage, target, p.loc)
      ui.pushFloatingNumber({
        id, x, y, createdAt: Date.now(), kind: miss ? 'miss' : 'dmg',
        color: miss ? '#bfe7ff' : '#ff634c', text: miss ? (p.blocked ? '格挡' : '未命中') : '-' + amount,
      })
      return durationMs
    }
    case 'SPIRIT_ABSORB': {
      if (p.group !== view.me) return 0
      audioManager.play(p.done ? 'spiritDone' : 'spiritStep')
      if (!p.done) {
        stage?.playVfx({ kind: 'spiritDrain', nodeId: p.loc, color: 'spirit', durationMs: 1000 * scale })
        return 1000 * scale
      }
      if (p.direct) stage?.playVfx({ kind: 'spiritWisp', toUnit: p.unit, color: 'spirit', durationMs: 1300 * scale })
      else stage?.playVfx({ kind: 'spiritBreak', nodeId: p.loc, color: 'spirit', durationMs: 1500 * scale })
      ui.setScreenFlash({ id, tone: 'spirit', intensity: 0.85 })
      ui.setActiveBanner({ id, title: '灵基吸收', tone: 'gold', big: true })
      return 1900 * scale
    }
    case 'KEY_USED':
      audioManager.play('key')
      stage?.playVfx({ kind: 'holyPillar', fromUnit: from, durationMs: 450 * scale })
      return 450 * scale
    case 'ULTIMATE':
      return ultimate(stage, from, scale)
    case 'UNIT_DYING':
    case 'UNIT_DEFEATED':
      audioManager.play('death')
      stage?.playActorClip(p.unit, 'defeat', { durationMs: 520 * scale })
      ui.setActiveBanner({
        id, title: unitName(view, p.unit), tone: 'vermilion',
        subtitle: type === 'UNIT_DYING' ? '濒死' : p.with ? '随之退场' : '退场',
      })
      return 520 * scale
    case 'KILL':
      audioManager.play('trueNameOk')
      ui.setActiveBanner({
        id, title: '击杀', subtitle: zh(p.victim) + '的从者' + (p.reward ? ' · 领取击杀奖励' : ''), tone: 'gold',
      })
      return 900 * scale
    case 'BATTLE_START':
      audioManager.play('encounter')
      stage?.setMode('battle')
      ui.setActiveBanner({ id, title: '遭遇战开始', subtitle: p.loc, tone: 'gold' })
      return 700 * scale
    case 'BATTLE_END':
      audioManager.play('battleEnd')
      ui.setActiveBanner({ id, title: '战斗结束', subtitle: p.why, tone: 'ink' })
      return 800 * scale
    case 'MOVE':
    case 'SCOUT':
      audioManager.play(type === 'MOVE' ? 'move' : 'scout')
      if (p.to || p.loc) {
        const nodeId = p.to ?? p.loc
        if (stage?.getNodeScreenPos(nodeId).visible) {
          stage.playVfx({ kind: 'spiritWisp', nodeId, durationMs: 230 * scale })
        }
      }
      return 230 * scale
    case 'ROUND_START':
      audioManager.play('round')
      ui.setActiveBanner({ id, title: '第 ' + (p.round ?? view.round) + ' 回合', tone: 'gold' })
      return 480 * scale
    case 'TURN_START': {
      const mine = p.group === (view.me ?? 'g0')
      audioManager.play(mine ? 'turnMine' : 'turnOther')
      ui.setActiveBanner({ id, title: mine ? '我方行动' : '敌方行动', tone: mine ? 'gold' : 'ink' })
      return 420 * scale
    }
  }
  return 150 * scale
}

function ultimate(stage: StageAPI | null, ref: string, scale: number) {
  const durationMs = 960 * scale
  audioManager.play('ultimate')
  stage?.playVfx({ kind: 'magicCircle', fromUnit: ref, durationMs })
  if (stage) void stage.cameraUltimate(ref, durationMs).catch(() => stage.cameraRestore())
  // ActorView signals at 5/8. Keep the release inside the remaining cue time.
  stage?.playActorClip(ref, 'ultimate', { durationMs, onImpact: () => {
    stage.cameraShake(0.74)
    stage.playVfx({ kind: 'shockwave', fromUnit: ref, color: 'gold', durationMs: 340 * scale })
  } })
  return durationMs
}
