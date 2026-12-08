/*
  Author: Runor Ewhro
  description: the dial of a board with a picture: a WebGL ball on a ring with every score along the ring's front,
               best at the right. it draws to its own canvas, places the scene and the ring labels with it, and runs
               frames only while something moves.
*/

import type { BoardScene } from '../../model/format'
import { clamp, eio, eout, lerp, reduced, scroller } from '../../model/listed'
import { CHART_PX, drawChart, type BallColors, type Rgb } from './ballChart'
import { BALL_FRAGMENT, FULL_VERTEX, LINE_FRAGMENT, LINE_VERTEX } from './ballShaders'
import { BALL, BALL_WRAP, HEAD_H, type Tick } from './dial'
import { ballPlace, between, openPlace, placeCss, scenePlace, type Place } from './picturePlace'
import { picturesOf, type Pictures } from './pictures'
import { spokeAt, spokeNear, type Axis } from './StatRadar'

// the canvas: as wide as the ball's shadow, as tall as the closed head
const VIEW_W = 660
// the ring: its radius, how far its middle is under the ball's, how flat it is seen and how it leans. the pointer
// adds a little to the last two
const RAIL = { r: 236, y: 80, flat: .275, lean: -.07 }
// the share of its width the score lines stand across
const SPAN = .945
const RAIL_PARTS = 22
// the marks fade in as the last lines land
const MARKS_AT = .8
// seconds: the lines' entrance, the turn to stats, the picture opening
const GROW_S = 1.1, TURN_S = .55, OPEN_S = .82
// a board's sweep over the last one: its seconds, how far past the ring its edge starts, and half the edge's width
const SWEEP_S = .9, SWEEP_PAST = 70, SWEEP_SOFT = 30

interface Line { a: [number, number]; b: [number, number]; c: [number, number]; w: number; alpha: number; ink: number; res: number; front: boolean }
// a line's ten floats as the shader reads them, [attribute, size, start]: a and b, c and w, then alpha, ink and res
const LINE_LAYOUT = [[1, 4, 0], [2, 3, 4], [3, 3, 7]]

export interface BallState { id: string; scene: BoardScene; by: number; ticks: Tick[]; axes: Axis[] | null; hov: number; spoke: number; stats: boolean; open: boolean }

interface Program { program: WebGLProgram; at: (name: string) => WebGLUniformLocation | null }
interface Gpu { ball: Program; line: Program; full: WebGLVertexArrayObject; strip: WebGLVertexArrayObject; lines: WebGLBuffer }

// one board on the ball. the shown one is last; under it are the ones it is sweeping over
interface Layer {
  id: string
  scene: BoardScene
  art: Pictures | null
  textures: { pic: WebGLTexture; scene: WebGLTexture; chart: WebGLTexture } | null
  ticks: Tick[]
  axes: Axis[] | null
  // each line's strength, easing towards a filter's dimming
  lit: number[]
  colors: BallColors | null
  charted: unknown[]
  back: Place
  ball: Place
  // 0 to 1: the lines' entrance, and the sweep over the last board. by is the side it comes from, 1 the right
  grown: number
  swept: number
  by: number
}

const step01 = (v: number) => { const t = clamp(v); return t * t * (3 - 2 * t) }
// where a sweep's edge is, from the ball's middle, and how much of the layer shows at x
const edgeOf = (l: Layer) => lerp(1, -1, eio(l.swept)) * l.by * (RAIL.r + SWEEP_PAST)
const sweptAt = (l: Layer, x: number) => l.swept === 1 ? 1 : step01((x - edgeOf(l)) * l.by / (SWEEP_SOFT * 2) + .5)
const rgb = (css: string): Rgb => {
  const x = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  x.fillStyle = css
  x.fillRect(0, 0, 1, 1)
  const [r, g, b] = x.getImageData(0, 0, 1, 1).data
  return [r / 255, g / 255, b / 255]
}

export class BallDial {
  private head: HTMLElement
  private tip: HTMLElement
  private fail: () => void
  private canvas = document.createElement('canvas')
  private gl: WebGL2RenderingContext | null
  private gpu: Gpu | null = null
  private chart = document.createElement('canvas')
  private layers: Layer[] = []
  private off = new AbortController()
  private seen: ResizeObserver
  private themed: MutationObserver

  private state: Omit<BallState, 'id' | 'scene' | 'by' | 'ticks' | 'axes'> = { hov: -1, spoke: -1, stats: false, open: false }
  private lines: Line[] = []
  private laid = false
  private tipW = 0

  // 0 to 1: the turn to stats, the picture opening, the hovered line's rise
  private turned = 0
  private opened = 0
  private rise = 0
  private pointer = { x: 0, y: 0, tx: 0, ty: 0 }
  private raf = 0
  private last = 0

  // fail is called when the ball can't be drawn here at all
  constructor(head: HTMLElement, tip: HTMLElement, fail: () => void) {
    this.head = head; this.tip = tip; this.fail = fail
    this.gl = this.canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false })
    this.chart.width = this.chart.height = CHART_PX
    this.canvas.className = 'ball-c'
    this.canvas.style.cssText = `left: ${BALL.cx - VIEW_W / 2}px; width: ${VIEW_W}px; height: ${HEAD_H}px`
    head.querySelector('.ball')?.append(this.canvas)

    const { signal } = this.off, relay = () => { this.laid = false; this.wake() }
    window.addEventListener('resize', relay, { signal })
    this.seen = new ResizeObserver(relay)
    const layer = head.querySelector('.lns')
    if (layer) this.seen.observe(layer)
    this.themed = new MutationObserver(() => { for (const l of this.layers) l.colors = null; this.wake() })
    for (const el of [document.documentElement, document.body]) this.themed.observe(el, { attributeFilter: ['class', 'style'] })
    this.canvas.addEventListener('webglcontextlost', (event) => { event.preventDefault(); this.gpu = null }, { signal })
    this.canvas.addEventListener('webglcontextrestored', () => { this.setUp(); this.wake() }, { signal })

    if (this.gl) this.setUp()
    else queueMicrotask(() => { if (!signal.aborted) fail() })
  }

  // puts a board on the ball, over the one there
  private put(id: string, scene: BoardScene, by: number) {
    const first = !this.layers.length, { signal } = this.off, none = { s: 1, x: 0, y: 0 }
    const layer: Layer = {
      id, scene, art: null, textures: null, ticks: [], axes: null, lit: [], colors: null, charted: [], back: none, ball: none,
      grown: 0, swept: first || reduced() ? 1 : 0, by: by < 0 ? -1 : 1,
    }
    this.layers.push(layer)
    this.laid = false
    picturesOf(scene).then((art) => {
      if (signal.aborted || !this.layers.includes(layer)) return
      layer.art = art
      this.upload(layer)
      this.canvas.classList.add('on')
      this.settle()
      this.wake()
    }, () => { if (!signal.aborted && layer === this.layers.at(-1)) this.fail() })
  }

  // a board that has swept all the way round leaves nothing of the ones under it
  private settle() {
    const { layers, gl } = this
    let base = layers.length - 1
    while (base > 0 && !(layers[base].swept === 1 && layers[base].textures)) base--
    for (const { textures } of layers.splice(0, base)) if (textures) Object.values(textures).forEach((t) => gl?.deleteTexture(t))
  }

  dispose() {
    this.off.abort()
    this.seen.disconnect()
    this.themed.disconnect()
    cancelAnimationFrame(this.raf)
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext()
    this.canvas.remove()
    this.head.style.height = ''
  }

  feed(next: BallState) {
    const was = this.state
    this.state = next
    if (this.layers.at(-1)?.id !== next.id) this.put(next.id, next.scene, next.by)
    const top = this.layers[this.layers.length - 1]
    // a first board's lines run out along the ring; the next one's come with its sweep
    if (next.ticks.length !== top.ticks.length) {
      if (!top.ticks.length) top.grown = top.swept < 1 ? 1 : 0
      top.lit = []
    }
    top.ticks = next.ticks
    top.axes = next.axes
    if (next.hov >= 0 && next.hov !== was.hov) this.rise = was.hov >= 0 ? .5 : 0
    if (next.open !== was.open) this.laid = false
    this.tipW = next.hov >= 0 ? this.tip.offsetWidth : 0
    // the scene is placed before its first paint
    if (!this.laid) this.lay()
    this.wake()
  }

  // the pointer, in the head's pixels from the ball's middle: the light and the ring lean after it
  aim(x: number, y: number) {
    this.pointer.tx = reduced() ? 0 : clamp(x / 420, -1, 1)
    this.pointer.ty = reduced() ? 0 : clamp(y / 250, -1, 1)
    this.wake()
  }

  // the line at a point of the head, or -1
  hit(x: number, y: number): number {
    if (this.state.stats || this.state.open || !this.lines.length) return -1
    const dx = x - BALL.cx, dy = y - BALL.cy
    if (Math.abs(dx) > RAIL.r + 8) return -1
    const near = this.lines.reduce((m, l, i) => Math.abs(l.a[0] - dx) < Math.abs(this.lines[m].a[0] - dx) ? i : m, 0)
    const foot = this.lines[near].a[1]
    return dy > foot - 64 && dy < foot + 22 ? near : -1
  }

  // the stat at a point of the head, or -1: on the ball, the spoke as the surface shows it there (the shader's wrap)
  spokeAt(x: number, y: number): number {
    const nx = (x - BALL.cx) / BALL.r, ny = (y - BALL.cy) / BALL.r, q = nx * nx + ny * ny
    if (q >= 1) return spokeAt(x, y, BALL)
    const [tx, ty] = this.tilt(), z = Math.sqrt(1 - q)
    const x1 = nx * Math.cos(tx) - z * Math.sin(tx), z1 = nx * Math.sin(tx) + z * Math.cos(tx)
    const y1 = ny * Math.cos(ty) - z1 * Math.sin(ty), z2 = ny * Math.sin(ty) + z1 * Math.cos(ty)
    const out = Math.acos(clamp(z2, -1, 1)) / BALL_WRAP * BALL.radar.to
    return out < BALL.radar.from / 2 ? -1 : spokeNear(x1, y1)
  }

  // the chart faces a little up, and turns a little with the pointer
  private tilt(): [number, number] { return [this.pointer.x * .10, -.165 + this.pointer.y * .07] }

  private wake() {
    if (this.raf) return
    this.last = performance.now()
    this.raf = requestAnimationFrame((now) => this.step(now))
  }

  private step(now: number) {
    this.raf = 0
    const still = reduced(), dt = clamp((now - this.last) / 1000, 0, .034), { state, pointer } = this
    this.last = now
    let moving = false
    const to = (v: number, end: number, seconds: number) => {
      if (v === end) return v
      const next = still ? end : v < end ? Math.min(end, v + dt / seconds) : Math.max(end, v - dt / seconds)
      moving ||= next !== end
      return next
    }
    const ease = (v: number, end: number, rate: number) => {
      const next = still || Math.abs(end - v) < .004 ? end : v + (end - v) * (1 - Math.exp(-dt * rate))
      moving ||= next !== end
      return next
    }
    for (const l of this.layers) {
      if (!l.textures) continue
      if (l.ticks.length) l.grown = to(l.grown, 1, GROW_S)
      l.swept = to(l.swept, 1, SWEEP_S)
      l.ticks.forEach((t, i) => { const end = t.cls.includes('dim') ? .2 : 1; l.lit[i] = l.lit[i] == null ? end : ease(l.lit[i], end, 9) })
    }
    this.settle()
    this.turned = to(this.turned, state.stats ? 1 : 0, TURN_S)
    if (this.opened !== (state.open ? 1 : 0)) { this.opened = to(this.opened, state.open ? 1 : 0, OPEN_S); this.laid = false }
    this.rise = ease(this.rise, state.hov >= 0 ? 1 : 0, 16)
    pointer.x = ease(pointer.x, pointer.tx, 5)
    pointer.y = ease(pointer.y, pointer.ty, 5)

    if (!this.laid) this.lay()
    const top = this.layers[this.layers.length - 1]
    this.lines = top ? top.ticks.map((_, i) => this.line(top, i)) : []
    this.mark()
    this.draw()
    if (moving) this.raf = requestAnimationFrame((t) => this.step(t))
  }

  // lays each board's scene and picture out for the head's width
  private lay() {
    const { head } = this, top = this.layers.at(-1), scene = top?.scene, layer = head.querySelector<HTMLElement>('.lns')
    if (!layer || !scene) return
    this.laid = true
    const t = eio(this.opened), w = layer.offsetWidth
    const left = head.getBoundingClientRect().left - layer.getBoundingClientRect().left
    const page = scroller()?.clientHeight ?? window.innerHeight
    const band = document.querySelector<HTMLElement>('.lbs .chb')?.offsetHeight ?? 0
    // open, the head takes the picture's own height, or what the page shows under the band
    const tall = Math.max(HEAD_H, Math.min(w * scene.h / scene.w, page - band))
    for (const l of this.layers) {
      const back = between(scenePlace(l.scene, w, BALL.cx + left), openPlace(l.scene, w, tall), t)
      if (l === top) layer.querySelectorAll<HTMLElement>('img:not(.was)').forEach((img) => { img.style.transform = placeCss(back) })
      // from here on the scene is placed from the head's left edge, as the ball is
      l.back = { ...back, x: back.x - left }
      l.ball = between(ballPlace(l.scene), l.back, t)
    }
    head.style.height = `${lerp(HEAD_H, tall, t)}px`
    layer.style.setProperty('--o', t.toFixed(4))
    // open, the ball is the scene: only the scene is left
    this.canvas.style.visibility = this.opened === 1 ? 'hidden' : ''
  }

  // a point of the ring, from the ball's middle: 0 is its right end and the front runs to PI
  private rail(turn: number): [number, number] {
    const lean = RAIL.lean + this.pointer.x * .035, c = Math.cos(lean), s = Math.sin(lean)
    const x = Math.cos(turn) * RAIL.r, y = Math.sin(turn) * RAIL.r * (RAIL.flat + this.pointer.y * .028)
    return [x * c - y * s, x * s + y * c + RAIL.y]
  }

  // how much of a board shows at x: what its own sweep has reached, less what the next ones have taken
  private share(layer: Layer, x: number): number {
    const at = this.layers.indexOf(layer)
    return this.layers.slice(at + 1).reduce((v, l) => l.textures ? v * (1 - sweptAt(l, x)) : v, sweptAt(layer, x))
  }

  private railParts(layer: Layer, front: boolean): Line[] {
    const alpha = (1 - eio(this.turned)) * eout(clamp(layer.grown * 2)) * (front ? .8 : .42), d = Math.PI / RAIL_PARTS
    if (alpha < .004) return []
    return Array.from({ length: RAIL_PARTS }, (_, k) => {
      const at = (front ? 0 : Math.PI) + k * d, a = this.rail(at), m = this.rail(at + d / 2), b = this.rail(at + d)
      return { a, b, c: [m[0] * 2 - (a[0] + b[0]) / 2, m[1] * 2 - (a[1] + b[1]) / 2], w: 1.2, alpha: alpha * this.share(layer, m[0]), ink: .7, res: 0, front }
    })
  }

  // evenly spaced across the front. they run out from behind the ball, the best first, and sink into the ring for the
  // stats
  private line(layer: Layer, i: number): Line {
    const { ticks, grown } = layer, hov = layer === this.layers.at(-1) ? this.state.hov : -1
    const n = ticks.length, t = ticks[i], me = t.cls.includes('me')
    const g = clamp((grown - i / n * .5) / .5)
    const turn = lerp(-1.95, Math.acos(lerp(SPAN, -SPAN, n > 1 ? i / (n - 1) : .5)), eio(g))
    const near = 1 + .07 * Math.sin(turn), [x, y] = this.rail(turn), up = eout(g) * (1 - eio(this.turned)) * this.share(layer, x)
    const h = (10 + t.v * 46) * up * near + (i === hov ? 9 * this.rise * up : 0)
    const w = clamp(RAIL.r * 2 * SPAN / Math.max(1, n - 1) * .46, .9, 4) * near
    return {
      a: [x, y], b: [x, y - h], c: [x, y - h / 2], w: me || i === hov ? Math.max(w, 2.6) : w,
      alpha: up > .01 ? i === hov ? 1 : layer.lit[i] ?? 1 : 0, ink: t.cls.includes('top') ? 1 : .8, res: me || i === hov ? 1 : 0, front: Math.sin(turn) >= 0,
    }
  }

  // the share marks under the ring, the top three's leaders and the tip go where the lines are. each names its line
  // in data-i, and a leader its height in data-y
  private mark() {
    const top = this.layers.at(-1), came = top ? Math.min(top.grown, top.swept) : 0
    const shown = (clamp((came - MARKS_AT) / (1 - MARKS_AT)) * (1 - clamp(this.turned * 3))).toFixed(2)
    this.head.querySelectorAll<SVGElement>('.dg [data-i]').forEach((el) => {
      const line = this.lines[Number(el.dataset.i)]
      el.style.opacity = line ? shown : '0'
      if (!line) return
      const x = BALL.cx + line.a[0]
      if (el.dataset.y) el.setAttribute('d', `M${x.toFixed(1)},${(BALL.cy + line.b[1] - 3).toFixed(1)} L848,${el.dataset.y} H888`)
      else el.setAttribute('transform', `translate(${x.toFixed(1)} ${(BALL.cy + line.a[1]).toFixed(1)})`)
    })
    const at = this.lines[this.state.hov]
    if (at) this.tip.style.transform = `translate(${(BALL.cx + at.a[0] - this.tipW / 2).toFixed(0)}px, ${(BALL.cy + at.a[1] + 7).toFixed(0)}px)`
  }

  private readColors(): BallColors {
    const probe = document.createElement('i')
    this.head.append(probe)
    const read = (name: string) => { probe.style.color = `var(${name})`; return rgb(getComputedStyle(probe).color) }
    const colors = { bg: read('--bg'), ink: read('--text'), res: read('--res'), resInk: read('--res-ink') }
    probe.remove()
    return colors
  }

  private setUp() {
    const { gl } = this
    if (!gl || gl.isContextLost()) return
    const program = (vertex: string, fragment: string): Program => {
      const made = gl.createProgram()
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
        const shader = gl.createShader(type)!
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        gl.attachShader(made, shader)
        gl.deleteShader(shader)
      }
      gl.linkProgram(made)
      const seen = new Map<string, WebGLUniformLocation | null>()
      return { program: made, at: (name) => { if (!seen.has(name)) seen.set(name, gl.getUniformLocation(made, name)); return seen.get(name)! } }
    }
    const corners = (points: number[]) => {
      const array = gl.createVertexArray()
      gl.bindVertexArray(array)
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
      return array
    }
    const ball = program(FULL_VERTEX, BALL_FRAGMENT), line = program(LINE_VERTEX, LINE_FRAGMENT)
    for (const { program: made } of [ball, line]) {
      if (!gl.getProgramParameter(made, gl.LINK_STATUS) && !gl.isContextLost()) { console.error(gl.getProgramInfoLog(made)); this.fail(); return }
    }
    const full = corners([-1, -1, 3, -1, -1, 3])
    const strip = corners(Array.from({ length: 11 }, (_, i) => [i / 10, -1, i / 10, 1]).flat())
    const lines = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, lines)
    for (const [at, size, start] of LINE_LAYOUT) {
      gl.enableVertexAttribArray(at)
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, 10 * 4, start * 4)
      gl.vertexAttribDivisor(at, 1)
    }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    this.gpu = { ball, line, full, strip, lines }
    // a restored context has lost every board's pictures
    for (const l of this.layers) this.upload(l)
  }

  private upload(layer: Layer) {
    const { gl } = this, { art } = layer
    if (!gl || !art || gl.isContextLost()) return
    const texture = (source?: HTMLImageElement) => {
      const made = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, made)
      if (source) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source)
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
      gl.generateMipmap(gl.TEXTURE_2D)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      return made
    }
    const chart = texture()
    const sharper = gl.getExtension('EXT_texture_filter_anisotropic')
    if (sharper) gl.texParameterf(gl.TEXTURE_2D, sharper.TEXTURE_MAX_ANISOTROPY_EXT, 8)
    layer.charted = []
    layer.textures = { pic: texture(art.pic), scene: texture(art.scene), chart }
  }

  // the chart is drawn again only when something on it changed
  private drawChart(layer: Layer, stats: number) {
    const { gl, state } = this, { axes, colors, textures } = layer
    if (!gl || !axes || !colors || !textures || !stats) return
    const chart = [axes, state.spoke, stats, colors]
    if (chart.every((v, i) => v === layer.charted[i])) return
    layer.charted = chart
    const x = this.chart.getContext('2d')
    if (x) drawChart(x, axes, state.spoke, eout(stats), colors)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, textures.chart)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, this.chart)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  private draw() {
    const { gl, gpu, canvas } = this
    if (!gl || !gpu || this.opened === 1) return
    const dpr = clamp(window.devicePixelRatio || 1, 1, 2), w = Math.round(VIEW_W * dpr), h = Math.round(HEAD_H * dpr)
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    const layers = this.layers.filter((l) => l.textures), stats = eio(this.turned), top = this.layers.at(-1)
    for (const l of layers) l.colors ??= this.readColors()
    if (top) this.drawChart(top, stats)

    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    const glass = 1 - eio(this.opened), { pointer } = this
    const bind = ({ program, at }: Program, layer: Layer) => {
      const { scene: { lens, w: sw, h: sh }, back, ball, colors, textures } = layer, next = layers[layers.indexOf(layer) + 1]
      if (!colors || !textures) return
      gl.useProgram(program);
      [textures.pic, textures.scene, textures.chart].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t) })
      gl.uniform1i(at('uPic'), 0); gl.uniform1i(at('uScene'), 1); gl.uniform1i(at('uChart'), 2)
      gl.uniform3f(at('uBall'), ball.s, ball.x - BALL.cx, ball.y - BALL.cy)
      gl.uniform3f(at('uBack'), back.s, back.x - BALL.cx, back.y - BALL.cy)
      gl.uniform3f(at('uSquare'), lens.x, lens.y, lens.side)
      gl.uniform2f(at('uSize'), sw, sh)
      gl.uniform2f(at('uView'), VIEW_W, HEAD_H)
      gl.uniform2f(at('uPointer'), pointer.x, pointer.y)
      gl.uniform2f(at('uTilt'), ...this.tilt())
      gl.uniform3f(at('uBg'), ...colors.bg); gl.uniform3f(at('uInk'), ...colors.ink); gl.uniform3f(at('uRes'), ...colors.res)
      gl.uniform1f(at('uLight'), colors.bg[1] > .5 ? 1 : 0)
      gl.uniform1f(at('uGlass'), glass)
      gl.uniform1f(at('uStats'), stats * glass)
      gl.uniform1f(at('uDpr'), dpr)
      gl.uniform2f(at('uSweep'), edgeOf(layer), layer.swept === 1 ? 0 : layer.by)
      gl.uniform2f(at('uNext'), next ? edgeOf(next) : 0, next ? next.by : 0)
    }
    const score = layers.map((l) => l === top ? this.lines : l.ticks.map((_, i) => this.line(l, i)))
    const drawLines = (front: boolean) => layers.forEach((l, k) => { bind(gpu.line, l); this.drawLines([...this.railParts(l, front), ...score[k].filter((line) => line.front === front)]) })
    drawLines(false)
    for (const l of layers) {
      bind(gpu.ball, l)
      gl.bindVertexArray(gpu.full)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    drawLines(true)
  }

  private drawLines(lines: Line[]) {
    const { gl, gpu } = this, fade = 1 - clamp(this.opened * 3)
    if (!gl || !gpu || !lines.length || !fade) return
    gl.bindVertexArray(gpu.strip)
    gl.bindBuffer(gl.ARRAY_BUFFER, gpu.lines)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lines.flatMap((l) => [...l.a, ...l.b, ...l.c, l.w, l.alpha * fade, l.ink, l.res])), gl.DYNAMIC_DRAW)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 22, lines.length)
  }
}
