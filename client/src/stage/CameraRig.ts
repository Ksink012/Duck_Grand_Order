import * as T from 'three'

type Sweep = { at: T.Vector3; elapsed: number; seconds: number; done: () => void }

export class CameraRig {
  readonly ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0.05, 200)
  readonly persp = new T.PerspectiveCamera(39, 1, 0.05, 200)
  private sweep?: Sweep
  private center = new T.Vector3()
  private target = new T.Vector3()
  private aim = new T.Vector3()
  private goalZoom = 1
  private trauma = 0
  private phase = 0
  private recoil = 0
  private width = 1
  private height = 1
  private fitWidth = 12
  private fitHeight = 8
  private pitch = 0
  private homeY = 0
  private topInset = 0
  private bottomInset = 0
  private framingOffset = 0
  private mapTop = 0
  private mapBottom = 0
  private atHome = true

  get active() { return this.sweep ? this.persp : this.ortho }

  setBattleInsets(top: number, bottom: number) {
    this.topInset = top
    this.bottomInset = bottom
  }

  /** 地图上下被顶栏、底栏占掉的像素，整张图缩放到剩下的空间里 */
  setMapInsets(top: number, bottom: number) {
    this.mapTop = top
    this.mapBottom = bottom
  }

  /** 顶栏、底栏之间可见地图区域的中心与半高（世界坐标，随缩放变化） */
  mapView() {
    const c = this.ortho
    return {
      halfHeight: Math.max(this.height * 0.5, this.height - this.mapTop - this.mapBottom) * c.top / (this.height * c.zoom),
      x: this.center.x,
      y: this.center.y + (this.mapBottom - this.mapTop) * c.top / (this.height * c.zoom),
    }
  }

  private layout() {
    const c = this.ortho
    const room = Math.max(this.height * 0.5, this.height - this.mapTop - this.mapBottom)
    const stretch = this.pitch ? 1 : this.height / room
    c.top = Math.max(this.fitHeight * stretch, this.fitWidth * this.height / this.width) / 2
    if (!this.pitch && this.atHome) {
      this.target.y = this.homeY + (this.mapTop - this.mapBottom) * c.top / this.height
    }
  }

  easeIn() {
    this.ortho.zoom = 0.92
    this.update(0, this.width, this.height)
  }

  frame(width: number, height: number, pitch = 0, homeY = 0) {
    this.fitWidth = width
    this.fitHeight = height
    this.pitch = pitch
    this.homeY = homeY
    this.restore()
    this.reset()
    this.layout()
    this.center.copy(this.target)
    this.framingOffset = 0
    this.ortho.zoom = 1
    this.update(0, this.width, this.height)
  }

  focus(x: number, y: number, zoom = 1.7) {
    this.target.set(x, y, 0)
    this.goalZoom = T.MathUtils.clamp(zoom, 0.6, 5)
    this.atHome = false
  }

  reset() {
    this.focus(0, this.homeY, 1)
    this.atHome = true
  }

  panBy(dx: number, dy: number) {
    const scale = 2 * this.ortho.top / (this.height * this.goalZoom)
    this.atHome = false
    this.target.x -= dx * scale
    this.target.y += dy * scale
  }

  // Coordinates are CSS pixels local to the viewport. Interpolate reciprocal zoom
  // and center together so the point under a stationary cursor stays fixed.
  zoomAt(x: number, y: number, factor: number) {
    const zoom = T.MathUtils.clamp(this.goalZoom * factor, 0.6, 5)
    this.atHome = false
    const delta = (1 / this.goalZoom - 1 / zoom) * 2 * this.ortho.top / this.height
    this.target.x += (x - this.width / 2) * delta
    this.target.y -= (y - this.height / 2) * delta
    this.goalZoom = zoom
  }

  shake(intensity: number) {
    if (!this.trauma) this.phase = 0
    this.trauma = T.MathUtils.clamp(this.trauma + intensity, 0, 1)
    this.recoil = Math.max(this.recoil, this.trauma ** 2)
  }

  dollyUltimate(worldPos: T.Vector3, durationMs = 1400): Promise<void> {
    this.restore()
    if (durationMs <= 0) return Promise.resolve()
    return new Promise(done => {
      this.sweep = { at: worldPos.clone(), elapsed: 0, seconds: durationMs / 1000, done }
      this.update(0, this.width, this.height)
    })
  }

  restore() {
    const sweep = this.sweep
    this.sweep = undefined
    this.trauma = 0
    this.recoil = 0
    sweep?.done()
  }

  update(dt: number, width: number, height: number) {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    const aspect = this.width / this.height
    const a = 1 - Math.exp(-11 * dt)
    this.layout()
    this.center.lerp(this.target, a)
    const c = this.ortho
    c.zoom = 1 / T.MathUtils.lerp(1 / c.zoom, 1 / this.goalZoom, a)
    // Keep the projected bases and bracket tips inside the playable band on short screens.
    if (this.pitch) {
      const available = Math.max(this.height * 0.2, this.height - this.topInset - this.bottomInset)
      c.top = Math.max(c.top, 2.12 * this.height / available)
    }
    c.right = c.top * aspect
    c.left = -c.right
    c.bottom = -c.top
    c.position.set(0, 36 * Math.sin(this.pitch), 36 * Math.cos(this.pitch)).add(this.center)
    if (this.pitch) {
      const shift = (this.topInset - this.bottomInset) * c.top / this.height
      const offset = this.goalZoom === 1 ? (0.4 + shift) / Math.cos(this.pitch) : 0
      this.framingOffset = T.MathUtils.lerp(this.framingOffset, offset, dt ? a : 1)
      c.position.y += this.framingOffset
    }
    c.rotation.set(-this.pitch, 0, 0)
    c.updateProjectionMatrix()
    const s = this.sweep
    if (s) {
      s.elapsed += dt
      const t = Math.min(1, s.elapsed / s.seconds)
      if (t === 1) this.restore()
      else {
        const p = this.persp
        const peak = Math.sin(Math.PI * t)
        const angle = (t - 0.5) * 1.8
        const radius = (6.4 - 2.4 * peak) / Math.min(1, aspect * 1.4)
        // Match the orthographic framing at each end, then widen the lens
        // as the camera moves in. Ease out before switching projections.
        const blend = T.MathUtils.smoothstep(Math.min(t, 1 - t), 0, 0.24)
        p.aspect = aspect
        p.position.set(Math.sin(angle) * radius, 1.4 - peak * 2.2, Math.cos(angle) * radius).add(s.at)
        p.position.y = Math.max(0.16, p.position.y)
        p.position.lerp(c.position, 1 - blend)
        this.aim.copy(this.center)
        this.aim.y += this.framingOffset
        this.aim.lerp(s.at, blend)
        const span = T.MathUtils.lerp(c.top / c.zoom, radius * Math.tan(39 * Math.PI / 360), blend)
        p.fov = T.MathUtils.radToDeg(2 * Math.atan2(span, p.position.distanceTo(this.aim)))
        p.lookAt(this.aim)
        p.updateProjectionMatrix()
      }
    }
    this.trauma = Math.max(0, this.trauma - dt * 2.8)
    if (this.trauma) {
      this.phase += dt
      const t = this.phase
      const magnitude = this.trauma ** 2
      this.recoil *= Math.exp(-22 * dt)
      this.active.position.x += magnitude * (0.095 * Math.sin(66 * t) + 0.042 * Math.sin(109 * t))
      this.active.position.y += 0.1 * this.recoil +
        magnitude * (0.067 * Math.cos(54 * t) - 0.035 * Math.sin(91 * t))
    } else {
      this.recoil = 0
    }
    this.active.updateMatrixWorld()
  }
}
