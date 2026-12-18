/*
  Author: Runor Ewhro
  description: draws angels' avatars under glass with one WebGL context, copied into a canvas per avatar, and skips
               those out of view. shaders compile while the page is idle, and pictures are decoded off the main thread
               at texture size, so scrolling an avatar into view stays fast.
*/

import type { ImageFrame } from '@/domain/leaderboard/documents'
import { reduced } from '../core/dom'
import { addFrameEffect, pointer, wakeFrame } from '../hover/pointer'

interface GlassSource {
  src: string
  // the banner used as the glass's light source; the avatar without one
  env: string | null
  frame: ImageFrame | null | undefined
}

const VERTEX = `#version 300 es
layout(location = 0) in vec2 v;
void main() { gl_Position = vec4(v, 0., 1.); }`

// board/ballShaders.ts's ball on a disc of any size: the same picture curve, banner light, shoulder light and rim
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uPic, uEnv;
uniform vec2 uSize, uPointer;
uniform vec4 uMap;
uniform float uDpr, uExpo, uFocus;
// 1 over a picture the page draws itself (an animated one): only the glass's light and shade, the picture shows
// through
uniform float uOver;
out vec4 o;
vec3 lin(vec3 c) { return c * c * (c * .3 + .7); }
vec3 gam(vec3 c) { c = max(c, 0.); c = mix(c, .72 + .28 * (1. - exp(-(c - .72) / .28)), step(.72, c)); return pow(c, vec3(1. / 2.15)); }
float lum(vec3 c) { return dot(c, vec3(.25, .65, .1)); }
vec3 env(vec2 d, float lod) {
  vec3 c = lin(textureLod(uEnv, clamp(.5 + d * vec2(.46, .40), .01, .99), lod).rgb);
  return min(c * (1. + 2.6 * smoothstep(.12, .6, lum(c))) * uExpo, vec3(1.2));
}
vec3 pic(vec2 px, float lod) { return textureLod(uPic, clamp(px * uMap.xy + uMap.zw, .001, .999), lod).rgb; }
void main() {
  vec2 px = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr, c = uSize * .5, p = px - c;
  float R = min(c.x, c.y), r = length(p), q = r / R, a = clamp(.5 - (r - R) * uDpr, 0., 1.);
  if (a <= 0.) { o = vec4(0.); return; }
  vec2 n2 = p / R;
  vec3 n = vec3(n2, sqrt(max(0., 1. - min(q * q, 1.))));
  float b = smoothstep(.56, 1., q);
  vec2 sp = px + p * .22 * b * b;
  // the banner round it, turned over in the thick of the glass (k), and the shade at the rim and away from the light
  // (s)
  vec3 E = min(env(-n2 * (1.5 - .5 * q) + uPointer * .1, 2.4), vec3(.8)) * .62;
  float k = smoothstep(.80, .985, q) * .86;
  float s = (1. - .74 * smoothstep(.90, .992, q)) * (1. - .28 * smoothstep(-.1, 1.1, dot(n2, vec2(.42, .80))));
  vec3 L = min(env((2. * n.z * n2 + uPointer * .22) * .9, 3.8), vec3(.9));
  vec3 col = L * (.05 + .95 * pow(1. - n.z, 4.5)) * .55;
  vec2 h = mat2(.79, -.61, .61, .79) * (n2 - vec2(-.47, -.62) - uPointer * vec2(.16, .10));
  float hl = smoothstep(1., .15, length(h * vec2(3.1, 7.2)));
  col += (min(env(n2 * .4 + vec2(-.1, -.5), 5.6), vec3(.9)) * .5 + .12) * hl * hl * .85 * uFocus;
  vec2 f = mat2(.85, -.52, .52, .85) * (n2 - vec2(.45, .72) + uPointer * vec2(.12, .05));
  float fl = smoothstep(1., 0., length(f * vec2(2.3, 6.)));
  col += (L * .8 + .08) * smoothstep(1.6, 0., abs(r - R + 1.3)) * .8;
  if (uOver > .5) {
    // over the page's own picture: its light comes through on the far side from the banner, and the picture is
    // covered by as much as the glass's edge and shade take
    col += E * k * s + lin(textureLod(uEnv, vec2(.5), 6.).rgb) * fl * .3;
    o = vec4(gam(col), 1. - (1. - k) * s) * a;
    return;
  }
  col += mix(lin(pic(sp, 0.)), E, k) * s + lin(pic(px - p * .5, 4.)) * fl * .55;
  o = vec4(gam(col), 1.) * a;
}`

// animated: a gif (stored only when animated, media/prepareImage.ts), drawn by the page because a texture has one
// frame. bmp: the picture at texture size (TEX_SIDE), decoded off the main thread
interface Pic { img: HTMLImageElement; bmp: ImageBitmap | null; tex: WebGLTexture | null; light: number; ready: boolean; failed: boolean
  animated: boolean }
interface Item {
  canvas: HTMLCanvasElement
  // measured in the shared frame's read phase, so drawing reads no layout
  r: DOMRect | null
  w: number
  h: number
  ctx: CanvasRenderingContext2D | null
  source: GlassSource
  visible: boolean
  dirty: boolean
  // the eased pointer position, -1 to 1 from the middle, and the strength of its light
  px: number
  py: number
  focus: number
}

let gl: WebGL2RenderingContext | null = null
let program: WebGLProgram | null = null
let broken = false
// the context and program during compilation, and the extension that reports completion
let linking: { ctx: WebGL2RenderingContext; canvas: HTMLCanvasElement; p: WebGLProgram; done: number | null } | null = null
let polling = 0
// whether the program has drawn once, because drivers finish compiling on a program's first draw, which blocks the
// first avatar's copy (drawImage)
let primed = false
const uniforms = new Map<string, WebGLUniformLocation | null>()
const pics = new Map<string, Pic>()
const items = new Set<Item>()
const byCanvas = new Map<HTMLCanvasElement, Item>()
let seen: IntersectionObserver | null = null
let sized: ResizeObserver | null = null
let removeEffect: (() => void) | null = null
// the number of unused pictures cached with their textures; past it the oldest are dropped
const SPARE_PICS = 12
// a texture's longest side: twice the largest glass avatar (the profile header's), and enough for the blurred banner
const TEX_SIDE = 256

const idle = (fn: () => void) => typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 600 }) : window.setTimeout(fn, 60)

// starts compiling and linking the program; with KHR_parallel_shader_compile the GPU process compiles in parallel,
// and setUp only checks for completion
function startLink() {
  if (linking || gl || broken) return
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false, preserveDrawingBuffer: true })
  if (!ctx) { broken = true; return }
  const parallel = ctx.getExtension('KHR_parallel_shader_compile') as { COMPLETION_STATUS_KHR: number } | null
  const shader = (type: number, src: string) => {
    const made = ctx.createShader(type)!
    ctx.shaderSource(made, src)
    ctx.compileShader(made)
    return made
  }
  const p = ctx.createProgram()
  if (!p) { broken = true; return }
  ctx.attachShader(p, shader(ctx.VERTEX_SHADER, VERTEX)); ctx.attachShader(p, shader(ctx.FRAGMENT_SHADER, FRAGMENT))
  ctx.linkProgram(p)
  linking = { ctx, canvas, p, done: parallel?.COMPLETION_STATUS_KHR ?? null }
  idle(prime)
}

// draws one pixel while the page is idle, which runs the driver's own compile before an avatar scrolls into view
function prime() {
  if (primed || broken) return
  if (!setUp()) { if (linking) window.setTimeout(() => idle(prime), 50); return }
  const ctx = gl!
  ctx.viewport(0, 0, 1, 1)
  ctx.drawArrays(ctx.TRIANGLES, 0, 3)
  ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, new Uint8Array(4))
  primed = true
}

// whether the program is ready to draw; while it links, the avatars show without glass, and another frame is
// requested
function setUp(): boolean {
  if (gl) return true
  if (broken) return false
  startLink()
  if (!linking) return false
  const { ctx, canvas, p, done } = linking
  if (done != null && !ctx.getProgramParameter(p, done)) {
    polling ||= window.setTimeout(() => { polling = 0; wake() }, 40)
    return false
  }
  linking = null
  if (!ctx.getProgramParameter(p, ctx.LINK_STATUS)) { broken = true; return false }
  const buffer = ctx.createBuffer()
  ctx.bindBuffer(ctx.ARRAY_BUFFER, buffer)
  ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), ctx.STATIC_DRAW)
  ctx.enableVertexAttribArray(0)
  ctx.vertexAttribPointer(0, 2, ctx.FLOAT, false, 0, 0)
  ctx.useProgram(p)
  canvas.addEventListener('webglcontextlost', (event) => { event.preventDefault(); gl = null; program = null; primed = false; uniforms.clear(); for (const pic of pics.values()) pic.tex = null })
  canvas.addEventListener('webglcontextrestored', () => { for (const item of items) item.dirty = true; idle(startLink); wake() })
  gl = ctx; program = p
  return true
}

const uniform = (name: string) => {
  if (!uniforms.has(name)) uniforms.set(name, gl!.getUniformLocation(program!, name))
  return uniforms.get(name)!
}

// a picture's average brightness, which lowers the glass's light for a pale banner
function lightOf(img: CanvasImageSource): number {
  const c = document.createElement('canvas')
  c.width = c.height = 8
  const x = c.getContext('2d', { willReadFrequently: true })
  if (!x) return .1
  x.drawImage(img, 0, 0, 8, 8)
  const d = x.getImageData(0, 0, 8, 8).data
  const f = (v: number) => (v / 255) ** 2.2
  let s = 0
  for (let i = 0; i < d.length; i += 4) s += .25 * f(d[i]) + .65 * f(d[i + 1]) + .1 * f(d[i + 2])
  return s / 64
}

// the picture at texture size, decoded off the main thread, or the picture itself where bitmaps are unsupported
async function bitmapOf(img: HTMLImageElement): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== 'function') return null
  const w = img.naturalWidth, h = img.naturalHeight, s = Math.min(1, TEX_SIDE / Math.max(w, h, 1))
  try {
    return await createImageBitmap(img, { resizeWidth: Math.max(1, Math.round(w * s)), resizeHeight: Math.max(1, Math.round(h * s)), resizeQuality: 'medium' })
  } catch {
    return null
  }
}

function picOf(src: string): Pic {
  let pic = pics.get(src)
  if (pic) return pic
  const img = new Image()
  img.decoding = 'async'
  pic = { img, bmp: null, tex: null, light: .1, ready: false, failed: false, animated: false }
  pics.set(src, pic)
  const held = pic
  img.onload = () => {
    // fetch the picture's type, which selects how the glass draws; the page's img uses the same address, so the bytes
    // come from the browser's cache
    fetch(src, { cache: 'force-cache' }).then(async (r) => {
      if (!r.ok) throw new Error(String(r.status))
      const type = r.headers.get('content-type') ?? ''
      if (!type.startsWith('image/webp') || !r.body) {
        // only the header is read
        void r.body?.cancel()
        return type.startsWith('image/gif')
      }
      // an animated webp is an extended one (VP8X) with its animation flag set; only its first bytes are read
      const reader = r.body.getReader()
      const { value } = await reader.read()
      void reader.cancel()
      return Boolean(value && value.length > 20 && String.fromCharCode(...value.subarray(12, 16)) === 'VP8X' && value[20] & 0x02)
    }).then(async (animated) => {
      held.animated = animated
      held.bmp = await bitmapOf(img)
      // the picture was dropped while it decoded
      if (pics.get(src) !== held) { held.bmp?.close(); return }
      held.ready = true
      try { held.light = lightOf(held.bmp ?? img) } catch { /* an unreadable picture uses the default brightness */ }
      for (const item of items) if (item.source.src === src || item.source.env === src) item.dirty = true
      wake()
    }, () => { held.failed = true })
  }
  img.onerror = () => { held.failed = true }
  img.src = src
  return pic
}

function texOf(pic: Pic): WebGLTexture | null {
  if (pic.tex || !gl || !pic.ready) return pic.tex
  const t = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, t)
  try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pic.bmp ?? pic.img) } catch { pic.failed = true; return null }
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  pic.tex = t
  return t
}

// the picture's placement, matching Framed: cover, positioned at the frame's point and zoomed round it (uv = p * xy +
// zw)
function mapOf(pic: Pic, frame: ImageFrame | null | undefined, w: number, h: number): [number, number, number, number] {
  const fx = (frame?.x ?? 50) / 100, fy = (frame?.y ?? 50) / 100, fz = frame?.zoom || 1
  const iw = pic.img.naturalWidth || 1, ih = pic.img.naturalHeight || 1, s = Math.max(w / iw, h / ih), dw = iw * s, dh = ih * s
  const x0 = (w - dw) * fx, y0 = (h - dh) * fy, cx = fx * w, cy = fy * h
  return [1 / (fz * dw), 1 / (fz * dh), (-cx / fz + cx - x0) / dw, (-cy / fz + cy - y0) / dh]
}

function draw(item: Item): boolean {
  if (!setUp() || !gl) return false
  const pic = picOf(item.source.src), env = item.source.env ? picOf(item.source.env) : pic
  if (pic.failed) return false
  const a = texOf(pic), b = env.failed ? a : texOf(env)
  if (!a || !b) return false
  const { w, h } = item
  if (!w || !h) return false
  const dpr = Math.min(devicePixelRatio || 1, 2), W = Math.round(w * dpr), H = Math.round(h * dpr)
  if (item.canvas.width !== W || item.canvas.height !== H) { item.canvas.width = W; item.canvas.height = H }
  const out = gl.canvas as HTMLCanvasElement
  if (out.width < W || out.height < H) { out.width = Math.max(out.width, W); out.height = Math.max(out.height, H) }
  gl.viewport(0, 0, W, H)
  gl.uniform2f(uniform('uSize'), w, h)
  gl.uniform1f(uniform('uDpr'), dpr)
  gl.uniform2f(uniform('uPointer'), item.px, item.py)
  gl.uniform1f(uniform('uFocus'), item.focus)
  gl.uniform1f(uniform('uOver'), pic.animated ? 1 : 0)
  gl.uniform1f(uniform('uExpo'), Math.min(1.15, Math.max(.26, .10 / Math.max(.02, (env.failed ? pic : env).light))))
  gl.uniform4f(uniform('uMap'), ...mapOf(pic, item.source.frame, w, h))
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, a); gl.uniform1i(uniform('uPic'), 0)
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, b); gl.uniform1i(uniform('uEnv'), 1)
  gl.clearColor(0, 0, 0, 0)
  gl.clear(gl.COLOR_BUFFER_BIT)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  // drawing starts at the canvas's bottom left corner
  item.ctx ??= item.canvas.getContext('2d')
  if (!item.ctx) return false
  item.ctx.clearRect(0, 0, W, H)
  item.ctx.drawImage(out, 0, out.height - H, W, H, 0, 0, W, H)
  item.canvas.classList.add('on')
  return true
}

const ease = (from: number, to: number) => reduced() ? to : from + (to - from) * .2

// the shared frame (hover/pointer.ts): every avatar in view measured first, then every glass drawn
const effect = {
  read() {
    for (const item of items) {
      if (!item.visible) { item.r = null; continue }
      item.r = item.canvas.getBoundingClientRect()
      item.w = item.canvas.clientWidth; item.h = item.canvas.clientHeight
    }
  },
  write() {
    let again = false
    for (const item of items) {
      const r = item.r
      if (!r) continue
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2, half = Math.max(r.width / 2, 1)
      const dx = pointer.x - cx, dy = pointer.y - cy
      // the pointer affects the glass within a few of its widths, and most directly over it
      const near = pointer.on ? Math.exp(-Math.max(0, Math.hypot(dx, dy) - half) / Math.max(120, half * 3)) : 0
      const tx = Math.max(-1, Math.min(1, dx / Math.max(half, 40))) * near, ty = Math.max(-1, Math.min(1, dy / Math.max(half, 40))) * near
      const tf = .55 + .45 * near
      const px = ease(item.px, tx), py = ease(item.py, ty), focus = ease(item.focus, tf)
      const moved = Math.abs(px - item.px) + Math.abs(py - item.py) + Math.abs(focus - item.focus) > .0015
      item.px = px; item.py = py; item.focus = focus
      // an avatar that is not ready (its picture loading, no size yet) stays dirty until its picture, size or visibility
      // changes, without requesting frames
      if (moved || item.dirty) item.dirty = !draw(item)
      again ||= moved
    }
    return again
  },
}
const wake = wakeFrame

function listen() {
  if (seen) return
  seen = new IntersectionObserver((entries) => {
    for (const e of entries) { const item = byCanvas.get(e.target as HTMLCanvasElement); if (item) { item.visible = e.isIntersecting; if (e.isIntersecting) item.dirty = true } }
    wake()
  })
  sized = new ResizeObserver((entries) => { for (const e of entries) { const item = byCanvas.get(e.target as HTMLCanvasElement); if (item) item.dirty = true } wake() })
}

// unused pictures past the cache size, oldest first, dropped with their textures
function trimPics() {
  const used = new Set<string>()
  for (const item of items) { used.add(item.source.src); if (item.source.env) used.add(item.source.env) }
  const spare = [...pics.keys()].filter((src) => !used.has(src))
  for (const src of spare.slice(0, Math.max(0, spare.length - SPARE_PICS))) {
    const pic = pics.get(src)!
    if (pic.tex && gl) gl.deleteTexture(pic.tex)
    pic.bmp?.close()
    pics.delete(src)
  }
}

// draws an avatar's canvas under glass; returns the cleanup. without WebGL 2 the plain avatar shows
export function addGlass(canvas: HTMLCanvasElement, source: GlassSource): () => void {
  if (broken || typeof IntersectionObserver === 'undefined') return () => {}
  listen()
  const item: Item = { canvas, ctx: null, source, r: null, w: 0, h: 0, visible: false, dirty: true, px: 0, py: 0, focus: .55 }
  items.add(item)
  byCanvas.set(canvas, item)
  picOf(source.src)
  if (source.env) picOf(source.env)
  seen?.observe(canvas)
  sized?.observe(canvas)
  removeEffect ??= addFrameEffect(effect)
  // compile the program before the first avatar requests a draw
  if (!gl && !linking) idle(startLink)
  return () => {
    items.delete(item)
    byCanvas.delete(canvas)
    seen?.unobserve(canvas)
    sized?.unobserve(canvas)
    trimPics()
    if (!items.size) { removeEffect?.(); removeEffect = null }
  }
}
