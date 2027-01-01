import * as T from 'three'

/** 一张要烧掉或烧出来的纸 */
export interface PaperCard { name: string; kind?: string; rare?: boolean; who?: string; body?: string; /** 一项一行，写不下就截断 */ rows?: string[] }
export type BurnStage = 'before' | 'burn' | 'after' | 'done'

/** 纸面按这个尺寸画，再缩放到屏幕上的大小 */
const W = 300, H = 420
/** 第几秒发生什么 */
const BURN_AT = 1.2, BURN_FOR = 1.9, GROW_AT = 3.5, GROW_FOR = 1.8, STAGGER = 0.07
const DISPLAY = "'Songti SC', 'STSong', 'Noto Serif SC', Georgia, serif", BODY = "'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif"

/** 英文单词不拆开；左括号跟着后面的字走，右括号和标点跟着前面的字走 */
const pieces = /[（【「『[<{“‘]*(?:[A-Za-z0-9'.+-]+|[^])[）】」』\]>}”’，。；：、！？,;:!?)…]*/gu
function wrap(g: CanvasRenderingContext2D, text: string, width: number, most: number) {
  const out: string[] = []
  const fits = (s: string) => g.measureText(s).width <= width
  for (const line of text.split('\n')) {
    let row = ''
    for (const piece of line.match(pieces) ?? [])
      for (const part of fits(piece) ? [piece] : piece) {
        if (row && !fits(row + part)) {
          out.push(row)
          row = ''
        }
        row += part
      }
    if (row) out.push(row)
    if (out.length > most) break
  }
  if (out.length > most) {
    out.length = most
    out[most - 1] = out[most - 1].slice(0, -1) + '…'
  }
  return out
}

/** 照着抓牌页的卡面画一张 */
export function paintPaper(card: PaperCard, scale: number) {
  const el = document.createElement('canvas')
  el.width = Math.round(W * scale)
  el.height = Math.round(H * scale)
  const g = el.getContext('2d')!
  g.scale(scale, scale)
  const face = g.createLinearGradient(0, 0, W * 0.5, H)
  for (const [at, color] of card.rare ? ([[0, '#f8e6b2'], [0.45, '#f1e2c0'], [0.8, '#f3ead8']] as const) : ([[0, '#f6eedd'], [1, '#eee2cb']] as const)) face.addColorStop(at, color)
  g.fillStyle = face
  g.fillRect(0, 0, W, H)
  g.strokeStyle = card.rare ? '#c6a04b' : '#cdbb9b'
  g.lineWidth = card.rare ? 8 : 3
  g.strokeRect(0, 0, W, H)
  g.textBaseline = 'top'
  let y = 24
  if (card.kind || card.rare) {
    g.font = `20px ${BODY}`
    g.fillStyle = '#7d6a5b'
    g.fillText(card.kind ?? '', 24, y)
    if (card.rare) {
      g.fillStyle = '#94690f'
      g.textAlign = 'right'
      g.fillText('★ 高稀有', W - 22, y)
      g.textAlign = 'left'
    }
    y += 44
  }
  g.fillStyle = '#1f1715'
  g.font = `700 33px ${DISPLAY}`
  for (const row of wrap(g, card.name, W - 46, 3)) {
    g.fillText(row, 24, y)
    y += 42
  }
  if (card.who) {
    g.font = `22px ${BODY}`
    g.fillStyle = '#7d6a5b'
    for (const row of wrap(g, card.who, W - 46, 2)) {
      g.fillText(row, 24, y + 4)
      y += 30
    }
  }
  if (card.body) {
    y += 16
    g.font = `19px ${BODY}`
    g.fillStyle = '#5d5049'
    for (const row of wrap(g, card.body, W - 46, Math.max(1, Math.floor((H - y - 16) / 28)))) {
      g.fillText(row, 24, y)
      y += 28
    }
  }
  if (card.rows?.length) {
    y += 14
    const step = Math.min(30, (H - y - 14) / card.rows.length)
    g.font = `${Math.min(20, step * 0.72)}px ${BODY}`
    g.fillStyle = '#5d5049'
    for (let row of card.rows) {
      if (g.measureText(row).width > W - 46) {
        while (g.measureText(row + '…').width > W - 46) row = row.slice(0, -1)
        row += '…'
      }
      g.fillText(row, 24, y)
      y += step
    }
  }
  return el
}

/** n 张牌在这块地方怎么排最大 */
export function spread(n: number, width: number, height: number) {
  const gap = Math.max(8, Math.min(20, width * 0.016))
  let best = { cols: 1, w: 0 }
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols)
    const w = Math.min(220, (width - gap * (cols + 1)) / cols, (((height - gap * (rows + 1)) / rows) * W) / H)
    if (w > best.w) best = { cols, w }
  }
  const { cols, w } = best, h = (w * H) / W, rows = Math.ceil(n / cols)
  return {
    w, h,
    at: Array.from({ length: n }, (_, i) => {
      const row = Math.floor(i / cols), inRow = row === rows - 1 ? n - row * cols : cols
      return { x: ((i % cols) - (inRow - 1) / 2) * (w + gap), y: ((rows - 1) / 2 - row) * (h + gap) }
    }),
  }
}

/** 可以平铺的云雾噪声，整段动画只算这一次 */
function noiseTexture() {
  const size = 256, data = new Uint8Array(size * size * 4)
  const layers = [4, 8, 16, 32, 64].map((cells) => ({ cells, v: Float32Array.from({ length: cells * cells }, () => Math.random()) }))
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let sum = 0, amp = 0.5
      for (const { cells, v } of layers) {
        const fx = (x / size) * cells, fy = (y / size) * cells, x0 = Math.floor(fx), y0 = Math.floor(fy)
        const u = fx - x0, w = fy - y0, a = u * u * (3 - 2 * u), b = w * w * (3 - 2 * w), x1 = (x0 + 1) % cells, y1 = (y0 + 1) % cells
        const top = v[y0 * cells + x0] * (1 - a) + v[y0 * cells + x1] * a, low = v[y1 * cells + x0] * (1 - a) + v[y1 * cells + x1] * a
        sum += (top * (1 - b) + low * b) * amp
        amp *= 0.5
      }
      data.fill(Math.max(0, Math.min(255, sum * 263)), (y * size + x) * 4, (y * size + x) * 4 + 4)
    }
  const t = new T.DataTexture(data, size, size)
  t.wrapS = t.wrapT = T.RepeatWrapping
  t.minFilter = t.magFilter = T.LinearFilter
  t.needsUpdate = true
  return t
}

/** 牌外面留一圈给火焰 */
const PAD = 0.3
/** 画布比牌的区域上下各多出这么多像素，火才不会被切掉 */
const ROOM = 90
const cardVertex = /* glsl */ `
varying vec2 p;
void main() {
  p = (uv - .5) * ${(1 + PAD * 2).toFixed(2)} + .5;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
}`
const cardFragment = /* glsl */ `
varying vec2 p;
uniform sampler2D before, after, fog;
uniform float burn, grow, seed, time;
// 火从下往上烧，边缘靠噪声咬得不整齐。数越大越晚烧到
float field(vec2 q, float s) {
  float n = texture2D(fog, vec2(q.x * .55, q.y * .77) + s).r * .72 + texture2D(fog, vec2(q.x * 1.9, q.y * 2.66) + s * 1.7).r * .28;
  return q.y * .5 + abs(q.x - .5 - .28 * sin(s * 40.)) * .34 + n * .62 - .12;
}
float inside(vec2 q) { vec2 d = min(q, 1. - q); return smoothstep(0., .006, min(d.x, d.y)); }
void main() {
  bool back = grow > 0.;
  float s = back ? seed + .37 : seed, t = back ? grow : burn, edge = mix(-.16, 1.16, t);
  float live = smoothstep(0., .06, t) * (1. - smoothstep(.93, 1., t));
  // d > 0 是纸，0 附近是正在烧的边。烧出来的时候反过来
  float f = field(p, s), d = back ? edge - f : f - edge, on = inside(p);
  vec3 paper = texture2D(after, p).rgb;
  if (!back) paper = texture2D(before, p).rgb;
  float scorch = mix(1., smoothstep(.0, .17, d + (texture2D(fog, p * 2.3 + s).r - .5) * .06), live);
  paper = mix(vec3(.075, .035, .02), paper * mix(vec3(1.), vec3(.86, .66, .42), (1. - scorch) * .9), scorch);
  float alpha = smoothstep(0., .008, d) * on;
  float rim = exp(-abs(d) * 46.) * on * live;
  vec3 glow = vec3(1., .36, .05) * rim * 1.25 + vec3(1., .82, .42) * pow(rim, 5.) * 1.2;
  // 火舌：往下找最近的燃烧边，越高越淡。每个像素错开一点点取样，就看不出一层一层的
  float fire = 0., jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));
  float gust = texture2D(fog, vec2(p.x * 1.3 + s, p.y * .9 - time * .55)).r - .5;
  for (int i = 0; i < 16; i++) {
    if (live <= 0.) break;
    float k = (float(i) + jitter) / 16., h = k * .27;
    vec2 q = p - vec2(gust * h * 1.6, h);
    fire = max(fire, exp(-abs(field(q, s) - edge) * 19.) * inside(q) * (1. - k));
  }
  float lick = texture2D(fog, vec2(p.x * 2.1 + s * 3., p.y * 1.5 - time * .95)).r * .65 + texture2D(fog, vec2(p.x * 4.7 - s, p.y * 2.9 - time * 1.7)).r * .35;
  fire = smoothstep(.2, .78, fire * (.1 + lick * 1.55)) * live;
  glow += mix(vec3(.8, .13, .015), vec3(1., .72, .25), fire * fire) * fire * .95;
  gl_FragColor = vec4(paper * alpha + glow, alpha);
}`
const sparkVertex = /* glsl */ `
attribute vec4 path;  // 横向飘、上升、出生时刻、寿命
attribute vec2 look;  // 大小、相位
uniform float time, ratio;
varying float heat;
void main() {
  float age = (time - path.z) / path.w;
  vec3 at = position;
  float k = clamp(age, 0., 1.);
  at.x += path.x * k + sin(k * 9. + look.y) * 9. * k;
  at.y += path.y * k * (.6 + .4 * k);
  heat = age < 0. || age > 1. ? 0. : sin(3.1416 * pow(k, .55)) * (.7 + .3 * sin(time * 24. + look.y));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(at, 1.);
  gl_PointSize = heat > 0. ? look.x * ratio * (1.2 - k * .7) : 0.;
}`
const sparkFragment = /* glsl */ `
varying float heat;
void main() {
  float r = length(gl_PointCoord - .5) * 2., a = pow(max(0., 1. - r), 1.8) * heat;
  gl_FragColor = vec4(mix(vec3(1., .3, .04), vec3(1., .86, .5), a) * a * 1.5, 0.);
}`

/**
 * 把 before 这几张纸烧掉，再从火里烧出 after。画在 host 里，走到哪一步用 onStage 告诉外面。
 * 显卡不支持时会抛错，由外面换成不动的版本。返回的函数用来收掉。
 */
export function burnCards(host: HTMLElement, before: PaperCard[], after: PaperCard[], onStage: (s: BurnStage) => void) {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: false, premultipliedAlpha: true })
  let ratio = Math.min(window.devicePixelRatio || 1, 2)
  renderer.setPixelRatio(ratio)
  renderer.setClearColor(0, 0)
  host.append(renderer.domElement)
  const scene = new T.Scene(), camera = new T.OrthographicCamera(-1, 1, 1, -1, -10, 10)
  const fog = noiseTexture(), n = Math.max(before.length, after.length)
  const scale = Math.min(2, Math.max(0.6, (spread(n, host.clientWidth, host.clientHeight).w / W) * ratio))
  const textures: T.Texture[] = []
  const texture = (card?: PaperCard) => {
    const t = new T.CanvasTexture(card ? paintPaper(card, scale) : document.createElement('canvas'))
    t.minFilter = T.LinearFilter
    t.generateMipmaps = false
    textures.push(t)
    return t
  }
  const plane = new T.PlaneGeometry(1 + PAD * 2, 1 + PAD * 2)
  const cards = Array.from({ length: n }, (_, i) => {
    const material = new T.ShaderMaterial({
      vertexShader: cardVertex, fragmentShader: cardFragment, transparent: true, depthTest: false, depthWrite: false,
      blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor,
      uniforms: {
        before: { value: texture(before[i]) }, after: { value: texture(after[i]) }, fog: { value: fog },
        burn: { value: before[i] ? 0 : 1 }, grow: { value: 0 }, seed: { value: Math.random() }, time: { value: 0 },
      },
    })
    const mesh = new T.Mesh(plane, material)
    scene.add(mesh)
    return { mesh, u: material.uniforms, tilt: (Math.random() - 0.5) * 0.16, late: i * STAGGER }
  })

  // 火星：烧的时候从纸边飞起来，烧出来的时候少一些
  const each = 44, total = n * each, sparks = new T.BufferGeometry()
  const place = new Float32Array(total * 3), path = new Float32Array(total * 4), look = new Float32Array(total * 2)
  const local = Float32Array.from({ length: total * 2 }, () => Math.random() - 0.5)
  for (let i = 0; i < total; i++) {
    const card = Math.floor(i / each), again = i % each > each * 0.62, y = local[i * 2 + 1] + 0.5
    const from = again ? GROW_AT + GROW_FOR * y * 0.9 : BURN_AT + BURN_FOR * (0.08 + y * 0.8)
    path.set([(Math.random() - 0.5) * 120, 90 + Math.random() * 230, from + card * STAGGER + Math.random() * 0.25, 0.7 + Math.random() * 1.3], i * 4)
    look.set([2.5 + Math.random() ** 3 * 9, Math.random() * 6.28], i * 2)
  }
  sparks.setAttribute('position', new T.BufferAttribute(place, 3))
  sparks.setAttribute('path', new T.BufferAttribute(path, 4))
  sparks.setAttribute('look', new T.BufferAttribute(look, 2))
  const sparkMaterial = new T.ShaderMaterial({
    vertexShader: sparkVertex, fragmentShader: sparkFragment, transparent: true, depthTest: false, depthWrite: false,
    blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneFactor, uniforms: { time: { value: 0 }, ratio: { value: ratio } },
  })
  const points = new T.Points(sparks, sparkMaterial)
  points.frustumCulled = false
  scene.add(points)

  let at: ReturnType<typeof spread>['at'] = []
  function layout() {
    const w = host.clientWidth, h = host.clientHeight, tall = h / 2 + ROOM
    renderer.setSize(w, tall * 2)
    renderer.domElement.style.top = -ROOM + 'px'
    Object.assign(camera, { left: -w / 2, right: w / 2, top: tall, bottom: -tall })
    camera.updateProjectionMatrix()
    const grid = spread(n, w, h)
    at = grid.at
    cards.forEach(({ mesh }) => mesh.scale.set(grid.w, grid.h, 1))
    for (let i = 0; i < total; i++) {
      const c = at[Math.floor(i / each)]
      place.set([c.x + local[i * 2] * grid.w, c.y + local[i * 2 + 1] * grid.h, 1], i * 3)
    }
    sparks.attributes.position.needsUpdate = true
  }
  layout()
  window.addEventListener('resize', layout)

  const end = GROW_AT + GROW_FOR + n * STAGGER + 0.1
  const clamp = (x: number) => Math.max(0, Math.min(1, x))
  let start = 0, frame = 0, stage: BurnStage | '' = ''
  // 烧起来以后连着十几帧都慢，就把画面精度降下来，最多降两次
  let last = 0, slow = 0, drops = 0
  function pace(now: number) {
    const gap = now - last
    last = now
    if (stage !== 'burn' && stage !== 'after') return
    slow = gap > 0.03 && gap < 0.25 ? slow + 1 : Math.max(0, slow - 1)
    if (slow < 12 || drops >= 2) return
    slow = 0
    drops++
    ratio *= 0.65
    sparkMaterial.uniforms.ratio.value = ratio
    renderer.setPixelRatio(ratio)
    layout()
  }
  function draw() {
    const now = performance.now() / 1000
    start ||= now
    pace(now)
    const t = now - start
    const next: BurnStage = t < BURN_AT ? 'before' : t < GROW_AT - 0.25 ? 'burn' : t < end ? 'after' : 'done'
    if (next !== stage) onStage((stage = next))
    cards.forEach(({ mesh, u, tilt, late }, i) => {
      const burn = before[i] ? clamp((t - BURN_AT - late) / BURN_FOR) : 1, grow = after[i] ? clamp((t - GROW_AT - late) / GROW_FOR) : 0
      u.burn.value = burn
      u.grow.value = grow
      u.time.value = t
      const lean = grow ? (1 - grow) ** 2 * 0.5 : burn * burn
      mesh.rotation.z = grow ? -tilt * lean : tilt * lean
      mesh.position.set(at[i].x, at[i].y + (grow ? -14 : 18) * lean, 0)
    })
    sparkMaterial.uniforms.time.value = t
    renderer.render(scene, camera)
    // 火星落完就不用再画了，改大小时再补一帧
    frame = t < end + 2 ? requestAnimationFrame(draw) : 0
  }
  const redraw = () => { if (!frame) frame = requestAnimationFrame(draw) }
  window.addEventListener('resize', redraw)
  draw()
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('resize', layout)
    window.removeEventListener('resize', redraw)
    textures.forEach((x) => x.dispose())
    fog.dispose()
    plane.dispose()
    sparks.dispose()
    cards.forEach((c) => (c.mesh.material as T.Material).dispose())
    sparkMaterial.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    renderer.domElement.remove()
  }
}
