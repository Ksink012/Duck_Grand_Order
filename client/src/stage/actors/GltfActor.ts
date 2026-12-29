import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { ActorClip, StageActorSpec } from '../../protocol/types'
import { disposeTree } from '../utils/graphics'
import { ActorView } from './ActorView'
import { ProceduralAvatar } from './ProceduralAvatar'

const names: ActorClip[] = ['idle', 'attack', 'hit', 'guard', 'ultimate', 'defeat']

export class GltfActor extends ActorView {
  private model!: T.Group
  private mixer!: T.AnimationMixer
  private actions = new Map<ActorClip, T.AnimationAction>()
  private request = 0
  private helm?: T.Object3D

  constructor(spec: StageActorSpec) {
    super(spec)
    const avatar = new ProceduralAvatar()
    this.body.rotation.y = this.facing * 0.42
    avatar.group.scale.x = this.facing
    this.helm = avatar.group.getObjectByName('Helm')
    this.install(avatar.group, avatar.clips)
    this.setDead(spec.dead)
  }

  async loadUrl(url: string): Promise<void> {
    const request = ++this.request
    const gltf = await new GLTFLoader().loadAsync(url)
    const model = new T.Group()
    model.add(gltf.scene)
    if (this.disposed || request !== this.request) {
      disposeTree(model)
      return
    }
    const bounds = new T.Box3().setFromObject(model, true)
    const height = bounds.max.y - bounds.min.y
    if (!Number.isFinite(height) || height <= 0) {
      disposeTree(model)
      throw new Error('The actor model has no measurable height')
    }
    // Offset the wrapper so animated root translations retain their original scale.
    const center = bounds.getCenter(new T.Vector3())
    const scale = 2.32 / height
    model.scale.setScalar(scale)
    model.position.set(-center.x, -bounds.min.y, -center.z).multiplyScalar(scale)
    this.helm = undefined
    this.install(model, gltf.animations)
  }

  getAnchor() { return this.helm?.getWorldPosition(new T.Vector3()) ?? super.getAnchor() }

  private install(model: T.Group, clips: T.AnimationClip[]) {
    if (this.model) {
      this.releaseMixer()
      disposeTree(this.model)
    }
    this.model = model
    this.body.add(model)
    this.mixer = new T.AnimationMixer(model)
    for (const name of names) {
      const clip = clips.find(c => c.name.toLowerCase() === name)
        ?? clips.find(c => c.name.toLowerCase().includes(name)) ?? clips[0]
      if (clip && clip.duration > 0) this.actions.set(name, this.mixer.clipAction(clip))
    }
    this.startClip()
    this.mixer.update(this.elapsed)
  }

  protected startClip() {
    this.mixer.stopAllAction()
    const action = this.actions.get(this.clip)
    if (!action) return
    const loop = this.clip === 'idle'
    action.reset().setDuration(this.seconds).setLoop(loop ? T.LoopRepeat : T.LoopOnce, loop ? Infinity : 1)
    action.clampWhenFinished = !loop
    action.play()
  }

  protected pose(_t: number, dt: number) { this.mixer.update(dt) }

  private releaseMixer() {
    this.mixer.stopAllAction()
    this.mixer.uncacheRoot(this.model)
    this.actions.clear()
  }

  dispose() {
    this.releaseMixer()
    super.dispose()
  }
}
