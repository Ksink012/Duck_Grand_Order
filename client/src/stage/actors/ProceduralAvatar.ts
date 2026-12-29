import * as T from 'three'
import type { ActorClip } from '../../protocol/types'
import { brass } from '../utils/graphics'

type XYZ = [number, number, number]
// time, root x/y/z, spine pitch/yaw, sword shoulder roll, elbow pitch,
// shield lift, mantle pitch, helm roll
type Key = [number, ...XYZ, number, number, number, number, number, number, number]
const rest: Key = [0, 0,0,0, 0,0, -0.35,-0.95, 0.22,-0.24,0]

function animation(name: ActorClip, duration: number, keys: Key[]) {
  const times = keys.map(k => k[0] * duration)
  function rotation(part: string, angles: (key: Key) => XYZ) {
    const values = keys.flatMap(key => new T.Quaternion().setFromEuler(new T.Euler(...angles(key))).toArray())
    return new T.QuaternionKeyframeTrack(part + '.quaternion', times, values)
  }
  return new T.AnimationClip(name, duration, [
    new T.VectorKeyframeTrack('Stride.position', times, keys.flatMap(k => k.slice(1, 4))),
    rotation('Spine', k => [k[4], k[5], 0]),
    rotation('SwordArm', k => [-0.2, -k[5] * 0.4, k[6]]),
    rotation('Elbow', k => [k[7], 0, 0]),
    rotation('Aegis', k => [-k[8], 0, k[8] * 0.42]),
    rotation('Cloak', k => [-k[9], 0, 0.08 * k[5]]),
    rotation('Helm', k => [-k[4] * 0.42, -k[5] * 0.6, k[10]]),
    rotation('Halo', k => [0.2, 0, k[0] * Math.PI / 3]),
  ])
}

function sequence(name: ActorClip, seconds: number, ...keys: Key[]) {
  const end: Key = [...rest]
  end[0] = 1
  return animation(name, seconds, name === 'defeat' ? [rest, ...keys] : [rest, ...keys, end])
}

export class ProceduralAvatar {
  readonly group = new T.Group()
  readonly clips = [
    sequence('idle', 1.6,
      [0.5, 0,0.018,0, -0.055,0.07, -0.43,-1.04, 0.3,-0.39,-0.05]),
    sequence('attack', 0.54,
      [0.21, -0.14,0,-0.12, -0.2,-0.82, -2.35,-0.5, 0.1,-0.34,0.12],
      [0.375, 0.48,0,0.42, 0.39,0.93, 0.98,-1.58, 0.48,-1.12,-0.17],
      [0.59, 0.36,0,0.27, 0.26,0.75, 0.79,-1.18, 0.32,-0.8,0]),
    sequence('hit', 0.38,
      [0.24, -0.22,0,-0.29, -0.49,-0.32, -1.2,-0.5, 0.74,-0.16,0.32],
      [0.7, -0.08,0,-0.12, 0.12,0.15, -0.56,-1.1, 0.45,-0.48,-0.1]),
    sequence('guard', 0.6,
      [0.22, 0,0,0.14, 0.2,-0.48, -0.5,-1.23, 1.33,-0.48,0.1],
      [0.7, 0,0,0.08, 0.16,-0.43, -0.4,-1.14, 1.25,-0.36,0.06]),
    sequence('ultimate', 1.4,
      [0.32, 0,0.38,0, -0.14,-0.62, -2.42,-0.65, 1.18,-0.63,0.1],
      [0.52, 0,0.58,0.08, -0.28,-0.72, -2.96,-0.38, 1.5,-1.12,0.15],
      [0.625, 0.2,0,0.35, 0.5,0.7, 0.06,-1.73, 0.62,-1.4,-0.19],
      [0.77, 0.15,0,0.19, 0.37,0.54, 0.32,-1.46, 0.4,-0.74,0]),
    sequence('defeat', 0.88,
      [0.3, 0,0,-0.14, -0.42,0.27, -0.96,-1.36, 0.69,-0.24,0.28],
      [0.72, 0,-0.32,0, 0.76,-0.26, -0.29,-0.6, 0.14,0.11,-0.46],
      [1, 0,-0.49,0, 1.32,-0.39, -0.16,-0.14, 0,0.32,-0.49]),
  ]

  constructor() {
    const ink = new T.MeshStandardMaterial({ color: 0x312939, roughness: 0.54 })
    const paper = new T.MeshStandardMaterial({ color: 0xefe3ca, flatShading: true })
    const gold = new T.MeshStandardMaterial({ color: brass, metalness: 0.48, roughness: 0.32, emissive: 0x352008 })
    const silk = new T.MeshStandardMaterial({ color: 0x8c2933, flatShading: true, side: T.DoubleSide })
    const light = new T.MeshBasicMaterial({ color: 0xffedac })

    function joint(parent: T.Object3D, name: string, ...xyz: XYZ) {
      const group = new T.Group()
      group.name = name
      group.position.set(...xyz)
      parent.add(group)
      return group
    }
    function part(parent: T.Object3D, geo: T.BufferGeometry, mat: T.Material, ...xyz: XYZ) {
      const mesh = new T.Mesh(geo, mat)
      mesh.position.set(...xyz)
      parent.add(mesh)
      return mesh
    }
    const box = (w: number, h: number, d: number) => new T.BoxGeometry(w,h,d)
    const cone = (r: number, h: number) => new T.ConeGeometry(r,h,6)
    const root = joint(this.group, 'Stride', 0,0,0)
    for (const sign of [-1, 1]) {
      part(root, box(0.21,0.67,0.24), ink, sign * 0.18,0.43,0).rotation.z = sign * 0.12
      part(root, box(0.24,0.16,0.4), gold, sign * 0.22,0.08,0.06)
      part(root, new T.OctahedronGeometry(0.16), paper, sign * 0.19,0.43,0.1)
    }
    const spine = joint(root, 'Spine', 0,0.8,0)
    part(spine, new T.CylinderGeometry(0.42,0.24,0.68,8), ink, 0,0.4,0)
    part(spine, new T.CylinderGeometry(0.26,0.47,0.41,8), paper, 0,-0.04,0)
    part(spine, new T.CylinderGeometry(0.33,0.32,0.1,8), gold, 0,0.12,0)
    part(spine, new T.OctahedronGeometry(0.36), paper, 0,0.48,0.18).scale.z = 0.78
    part(spine, new T.OctahedronGeometry(0.14), gold, 0,0.5,0.44).scale.x = 0.6
    const cloak = joint(spine, 'Cloak', 0,0.7,-0.24)
    for (let i = -2; i <= 2; i++) {
      const pleat = part(cloak, cone(0.235,1.47), silk, i * 0.215,-0.68,-0.08)
      pleat.scale.z = 0.36
      pleat.rotation.z = i * 0.18
    }

    const helm = joint(spine, 'Helm', 0,0.96,0)
    part(helm, new T.DodecahedronGeometry(0.38), paper, 0,0,0)
    part(helm, box(0.58,0.13,0.26), ink, 0,0,0.21)
    part(helm, box(0.47,0.028,0.035), light, 0,0,0.35)
    part(helm, box(0.06,0.39,0.07), gold, 0,0.04,0.35)
    for (const sign of [-1,1]) {
      part(helm, cone(0.088,0.52), gold, sign * 0.19,0.27,0.27).rotation.z = -sign * 0.72
    }
    const halo = joint(spine, 'Halo', 0,1.08,-0.39)
    part(halo, new T.TorusGeometry(0.58,0.022,6,48), gold, 0,0,0)
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3
      part(halo, new T.OctahedronGeometry(0.059), light, 0.58 * Math.cos(a),0.58 * Math.sin(a),0)
    }

    const arm = joint(spine, 'SwordArm', -0.43,0.6,0)
    part(arm, new T.IcosahedronGeometry(0.22), gold, 0,0,0)
    part(arm, box(0.18,0.43,0.19), ink, 0,-0.23,0)
    const elbow = joint(arm, 'Elbow', 0,-0.45,0)
    part(elbow, box(0.22,0.39,0.21), paper, 0,-0.16,0)
    const hilt = joint(elbow, 'Hilt', 0,-0.37,0)
    hilt.rotation.x = 1.08
    hilt.rotation.z = 0.43
    part(hilt, box(0.08,0.35,0.08), ink, 0,0,0)
    part(hilt, box(0.45,0.08,0.09), gold, 0,0.16,0)
    part(hilt, new T.OctahedronGeometry(1), light, 0,0.78,0).scale.set(0.09,0.73,0.048)
    const bloom = new T.MeshBasicMaterial({ color: 0xffbd46, transparent: true, opacity: 0.36,
      blending: T.AdditiveBlending, depthWrite: false })
    part(hilt, new T.OctahedronGeometry(1), bloom, 0,0.78,0).scale.set(0.15,0.78,0.09)

    const shield = joint(spine, 'Aegis', 0.43,0.61,0)
    part(shield, new T.IcosahedronGeometry(0.21), gold, 0,0,0)
    part(shield, box(0.2,0.6,0.23), ink, 0,-0.27,0)
    const disc = joint(shield, 'Buckler', 0,-0.48,0.27)
    disc.rotation.x = 0.62
    part(disc, new T.CylinderGeometry(0.38,0.38,0.09,8), gold, 0,0,0).rotation.x = Math.PI / 2
    part(disc, new T.CircleGeometry(0.33,8), ink, 0,0,0.051)
    part(disc, new T.OctahedronGeometry(0.26), gold, 0,0,0.054).scale.set(0.6,1,0.5)
  }
}
