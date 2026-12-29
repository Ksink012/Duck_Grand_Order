import * as T from 'three'
import type { ScreenPos } from '../protocol/types'

export class CoordinateBridge {
  constructor(private readonly viewport: HTMLElement, private readonly camera: () => T.Camera) {}

  worldToScreen(world: T.Vector3): ScreenPos {
    const { left, top, width, height } = this.viewport.getBoundingClientRect()
    const camera = this.camera()
    camera.updateMatrixWorld()
    const p = world.clone().project(camera)
    const finite = Number.isFinite(p.x + p.y + p.z)
    return {
      x: left + (finite ? 1 + p.x : 1) * width / 2,
      y: top + (finite ? 1 - p.y : 1) * height / 2,
      visible: finite && width > 0 && height > 0 && Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1,
    }
  }

  raycaster(clientX: number, clientY: number) {
    const { left, top, width, height } = this.viewport.getBoundingClientRect()
    const pointer = new T.Vector2(2 * (clientX - left) / (width || 1) - 1, 1 - 2 * (clientY - top) / (height || 1))
    const raycaster = new T.Raycaster()
    const cam = this.camera()
    cam.updateMatrixWorld()
    raycaster.setFromCamera(pointer, cam)
    return raycaster
  }

  screenToWorldOnPlane(clientX: number, clientY: number, planeZ = 0): T.Vector3 {
    const ray = this.raycaster(clientX, clientY).ray
    const plane = new T.Plane(new T.Vector3(0, 0, 1), -planeZ)
    return ray.intersectPlane(plane, new T.Vector3()) ?? new T.Vector3(0, 0, planeZ)
  }
}
