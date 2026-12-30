import { useState } from 'react'
import type { ActorClip, ActorRendererMode, GameView, StageAPI, VfxSpec } from '../../protocol/types'
import { usePresentationStore } from '../../stores/presentation'
import { useInteractionStore } from '../../stores/interaction'
import { Modal, run } from '../common/Controls'
import { findMyBattle, unitName } from '../common/uiHelpers'
const modes: Record<ActorRendererMode, string> = { portrait: '立绘', sprite: '序列帧', gltf: '三维模型' }
const clips: Record<ActorClip, string> = {
  idle: '待机',
  attack: '攻击',
  hit: '受击',
  guard: '防御',
  ultimate: '宝具',
  defeat: '退场',
}
const effects: Record<VfxSpec['kind'], string> = {
  slash: '斩击',
  projectile: '飞弹',
  magicCircle: '魔法阵',
  guardSpark: '格挡火花',
  shockwave: '冲击波',
  holyPillar: '圣光柱',
  spiritWisp: '灵火',
  trueNameReveal: '真名看破',
  trueNameReject: '看破失败',
  spiritDrain: '灵基流入', spiritBreak: '灵基碎开',
}
export function StageLabModal({ stage, v }: { stage: StageAPI; v: GameView }) {
  const { actorMode, setActorMode } = usePresentationStore()
  const battle = findMyBattle(v)
  const refs = v.groups
    .filter((g) => !battle || battle.groups.includes(g.id))
    .flatMap((g) => Object.values(g.units ?? {}).map((u) => u.ref))
  const [actor, change] = useState(refs[0]),
    [color, tint] = useState('r')
  const ref = refs.includes(actor) ? actor : refs[0]
  const [status, report] = useState('')
  function mode(m: ActorRendererMode) {
    setActorMode(m)
    stage.setActorMode(m)
  }
  async function load(file: File) {
    const url = URL.createObjectURL(file)
    report('载入中…')
    try {
      mode('gltf')
      await stage.loadCustomGltf(ref, url)
      report('模型已载入')
    } catch {
      report('载入失败，请选择包含全部资源的模型文件')
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  return (
    <Modal
      side
      title="三维与关键帧演练"
      close={() => {
        stage.cameraRestore()
        useInteractionStore.getState().setStageLabOpen(false)
      }}
    >
      <select value={ref} aria-label="演练角色" onChange={(e) => change(e.target.value)}>
        {refs.map((r) => (
          <option key={r} value={r}>
            {unitName(v, r)}
          </option>
        ))}
      </select>
      <fieldset className="stack" disabled={!ref}>
        <div className="segments">
          {(Object.keys(modes) as ActorRendererMode[]).map((m) => (
            <button key={m} aria-pressed={m === actorMode} onClick={() => mode(m)}>
              {modes[m]}
            </button>
          ))}
        </div>
        <label className="file">
          载入本地模型
          <input
            type="file"
            accept=".glb,.gltf"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void load(file)
              e.target.value = ''
            }}
          />
        </label>
        {status}
        <h3>动作</h3>
        <div className="row">
          {(Object.keys(clips) as ActorClip[]).map((c) => (
            <button key={c} onClick={() => stage.playActorClip(ref, c)}>
              {clips[c]}
            </button>
          ))}
        </div>
        <h3>特效</h3>
        <select aria-label="特效颜色" value={color} onChange={(e) => tint(e.target.value)}>
          {Object.entries({ r: '朱砂', g: '松绿', b: '靛蓝', gold: '鎏金' }).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <div className="row">
          {(Object.keys(effects) as VfxSpec['kind'][]).map((kind) => (
            <button
              key={kind}
              onClick={() =>
                stage.playVfx({ kind, color, fromUnit: ref, toUnit: refs.find((r) => r !== ref) ?? ref })
              }
            >
              {effects[kind]}
            </button>
          ))}
        </div>
        <button
          className="primary"
          onClick={() =>
            run(() => {
              stage.playActorClip(ref, 'ultimate')
              return stage.cameraUltimate(ref, 1900)
            })
          }
        >
          宝具透视运镜演练
        </button>
        <div className="row">
          <button onClick={() => stage.cameraFocus(ref)}>聚焦</button>
          <button onClick={() => stage.cameraRestore()}>镜头复位</button>
        </div>
      </fieldset>
    </Modal>
  )
}
