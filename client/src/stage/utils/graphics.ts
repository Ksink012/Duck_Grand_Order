import * as T from 'three'
import { classIconUrl } from './classIcons'

export const brass = 0xc6a04b

export function painted(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  draw(canvas.getContext('2d')!)
  const texture = new T.CanvasTexture(canvas)
  texture.colorSpace = T.SRGBColorSpace
  return texture
}

// Keep the initial art visible on failure. A late image must never revive a disposed material.
export function replaceImage(material: T.MeshBasicMaterial, url: string, setup?: (t: T.Texture) => void) {
  let live = true
  const cancel = () => { live = false }
  material.addEventListener('dispose', cancel)
  new T.TextureLoader().load(url, texture => {
    material.removeEventListener('dispose', cancel)
    if (!live) return texture.dispose()
    texture.colorSpace = T.SRGBColorSpace
    setup?.(texture)
    material.map?.dispose()
    material.map = texture
    material.needsUpdate = true
  }, undefined, () => material.removeEventListener('dispose', cancel))
}

export function plane(width: number, height: number, map: T.Texture) {
  return new T.Mesh(new T.PlaneGeometry(width, height),
    new T.MeshBasicMaterial({ map, transparent: true, depthWrite: false }))
}

export function emblem(cls: string | undefined, size: number, url = classIconUrl(cls)) {
  const mesh = plane(size, size, painted(128, 128, ctx => {
    ctx.translate(64, 64)
    ctx.strokeStyle = '#ebcb88'
    ctx.lineWidth = 4
    ctx.beginPath()
    ctx.arc(0, 0, 45, 0, 2 * Math.PI)
    ctx.stroke()
    ctx.rotate(Math.PI / 4)
    ctx.strokeRect(-36, -36, 72, 72)
    ctx.fillStyle = '#efdb9d'
    ctx.fillRect(-10, -10, 20, 20)
  }))
  replaceImage(mesh.material, url)
  return mesh
}

export function ring(radius: number, width: number, color = brass, opacity = 1) {
  return new T.Mesh(new T.RingGeometry(radius - width, radius, 96),
    new T.MeshBasicMaterial({ color, opacity, transparent: true, side: T.DoubleSide, depthWrite: false }))
}

// Ownership is per subtree. GLTF models and articulated parts can share resources within it.
export function disposeTree(root: T.Object3D) {
  const resources = new Set<T.BufferGeometry | T.Material | T.Texture | T.Skeleton | T.InstancedMesh>()
  const images = new Set<ImageBitmap>()
  root.removeFromParent()
  root.traverse(obj => {
    if (obj instanceof T.SkinnedMesh) resources.add(obj.skeleton)
    if (obj instanceof T.InstancedMesh) resources.add(obj)
    if (!(obj instanceof T.Mesh || obj instanceof T.Line || obj instanceof T.Points || obj instanceof T.Sprite)) return
    if (!(obj instanceof T.Sprite)) resources.add(obj.geometry)
    const materials: T.Material[] = Array.isArray(obj.material) ? obj.material : [obj.material]
    for (const material of materials) {
      if (resources.has(material)) continue
      resources.add(material)
      for (const value of Object.values(material)) {
        if (!(value instanceof T.Texture)) continue
        resources.add(value)
        if (typeof ImageBitmap !== 'undefined' && value.image instanceof ImageBitmap) images.add(value.image)
      }
    }
  })
  for (const resource of resources) resource.dispose()
  for (const image of images) image.close()
  root.clear()
}
