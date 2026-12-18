/*
  Author: Runor Ewhro
  description: the ball's shaders, lit by the board's own scene; positions are the head's pixels from the ball's
               middle, y down.
*/

import { BALL, BALL_WRAP } from './dial'

// half the side of the square the stats chart is drawn on, in the radar's units
export const CHART_HALF = 150

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uPic;    // the sharp square around the resonator
uniform sampler2D uScene;  // the whole picture
uniform sampler2D uChart;
uniform vec3 uBall;        // the picture in the ball: scale, then its corner
uniform vec3 uBack;        // the picture behind the head
uniform vec3 uSquare;      // the sharp square in the picture: corner, then side
uniform vec2 uSize;        // the picture's size
uniform vec2 uView;        // the canvas's size
uniform vec2 uPointer;     // -1 to 1 from the ball's middle
uniform vec2 uTilt;        // how the chart is turned on the ball
uniform vec3 uBg, uInk, uRes;
uniform float uLight;      // 1 on a light theme
uniform float uGlass;      // 1 closed, 0 with the picture open
uniform float uStats;      // 1 with the stats shown
uniform float uDpr;
uniform vec2 uSweep;       // the edge of the board's sweep over the last one, and its side; 0 when it is all the way round
uniform vec2 uNext;        // the same of the board sweeping over this one, 0 for none
out vec4 o;

const float R = ${BALL.r.toFixed(1)};

vec3 lin(vec3 c) { return c * c * (c * .3 + .7); }
// back to the screen, with bright parts rolled off
vec3 gam(vec3 c) {
  c = max(c, 0.);
  c = mix(c, .72 + .28 * (1. - exp(-(c - .72) / .28)), step(.72, c));
  return pow(c, vec3(1. / 2.15));
}
float lum(vec3 c) { return dot(c, vec3(.25, .65, .1)); }
// how much of a pixel is inside an edge d away
float cover(float d) { return clamp(.5 - d * uDpr * .8, 0., 1.); }

vec3 scene(vec2 q, float lod) { return textureLod(uScene, clamp(q / uSize, .002, .998), lod).rgb; }

// the ball's picture at a point: the sharp square where it reaches, the scene around it
vec3 pic(vec2 p, float lod) {
  vec2 q = (p - uBall.yz) / uBall.x, u = (q - uSquare.xy) / uSquare.z, e = min(u, 1. - u);
  float k = smoothstep(0., .02, min(e.x, e.y));
  vec3 a = scene(q, max(0., log2(1. / (uBall.x * uDpr))) + lod);
  if (k <= 0.) return a;
  vec2 px = uSquare.z * uBall.x * uDpr / vec2(textureSize(uPic, 0));
  return mix(a, textureLod(uPic, clamp(u, .001, .999), max(0., -log2(min(px.x, px.y))) + lod).rgb, k);
}

vec3 soft(vec2 p, float w) {
  vec3 s = vec3(0.);
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.399963, r = sqrt((float(i) + .5) / 12.) * w;
    s += pic(p + vec2(cos(a), sin(a)) * r, 4.2);
  }
  return s / 12.;
}

// a pale picture gives less light back, so it doesn't wash out the glass
float exposure() { return clamp(.10 / max(.02, lum(lin(textureLod(uScene, vec2(.5), 9.).rgb))), .26, 1.15); }
// light arriving from a direction
vec3 env(vec2 d, float lod) {
  vec3 c = lin(scene((d * vec2(430., 250.) - uBack.yz) / uBack.x, lod));
  return min(c * (1. + 2.6 * smoothstep(.12, .6, lum(c))) * exposure(), vec3(1.2));
}

vec2 here() { return vec2(gl_FragCoord.x / uDpr - uView.x * .5, uView.y - gl_FragCoord.y / uDpr - ${BALL.cy.toFixed(1)}); }
`

export const FULL_VERTEX = `#version 300 es
layout(location = 0) in vec2 v;
void main() { gl_Position = vec4(v, 0., 1.); }`

export const BALL_FRAGMENT = `${HEAD}
// a point of the surface (its normal) to the chart laid over it. BallDial.spokeAt is the same turn
vec2 wrap(vec3 n) {
  float cx = cos(uTilt.x), sx = sin(uTilt.x), cy = cos(uTilt.y), sy = sin(uTilt.y);
  n = vec3(n.x * cx - n.z * sx, n.y, n.x * sx + n.z * cx);
  n = vec3(n.x, n.y * cy - n.z * sy, n.y * sy + n.z * cy);
  return normalize(n.xy + 1e-6) * acos(clamp(n.z, -1., 1.)) / ${BALL_WRAP} * ${BALL.radar.to.toFixed(1)};
}
vec4 chart(vec3 n, float bias) { return texture(uChart, clamp(wrap(n) / ${(CHART_HALF * 2).toFixed(1)} + .5, .001, .999), bias); }

// how much a sweep has reached at x
float swept(vec2 edge, float x) { return edge.y == 0. ? 1. : smoothstep(-30., 30., (x - edge.x) * edge.y); }

// the chart on the glass: its shadow inside first, then the drawing, lit with the surface
vec3 lay(vec3 c, vec3 n) {
  if (uStats <= 0.) return c;
  c *= 1. - mix(.62, .20, uLight) * chart(normalize(n + vec3(-.045, -.085, 0.)), 2.6).a * uStats;
  vec4 k = chart(n, -.35);
  if (k.a <= 0.) return c;
  float lit = .70 + .42 * clamp(dot(n, normalize(vec3(-.38, -.62, .68))), 0., 1.);
  return mix(c, lin(k.rgb / k.a) * lit, k.a * uStats * smoothstep(0., .16, n.z));
}

void main() {
  vec2 p = here(), n = p / R;
  float r = length(p), q = r / R, z = sqrt(max(0., 1. - min(q * q, 1.)));
  o = vec4(0.);
  // a sweep's edge is a meridian of the ball
  float x = q < 1. ? p.x / sqrt(max(.02, 1. - n.y * n.y)) : p.x;
  float m = swept(uSweep, x), gone = uNext.y == 0. ? 0. : swept(uNext, x), ball = 0.;
  if (m <= 0. || gone >= 1.) return;
  if (q < 1.02) {
    // the picture never moves, and is drawn straight across the middle: it only curves away near the edge
    float b = smoothstep(.56, 1., q);
    vec2 sp = p * (1. + .20 * b * b * uGlass);
    vec3 c = pic(sp, 0.);
    // out of focus and veiled under the stats
    if (uStats > 0.) c = mix(c, mix(soft(sp, 34.), uBg, .6), uStats);
    c = lin(c);
    // the scene round the ball, turned over in the thick of the glass
    // (a light page lights the thick of the glass more, so its edge doesn't close in a dark ring)
    c = mix(c, min(env(-n * (1.5 - .5 * q) + uPointer * .1, 2.2 + 2. * uStats), vec3(.8)) * mix(.62, .95, uLight), smoothstep(.80, .985, q) * .86 * uGlass);
    // shaded behind the score lines, round the edge, and away from the light
    c *= 1. - uGlass * (1. - uStats) * .64 * smoothstep(64., 112., p.y + p.x * .09 + 22. * n.x * n.x);
    c *= 1. - uGlass * mix(.78, .24, uLight) * smoothstep(.90, .992, q);
    c *= 1. - uGlass * .30 * smoothstep(-.1, 1.1, dot(n, vec2(.42, .80)));
    c = lay(c, vec3(n, z));
    // the scene reflected off the front, strongest seen edge on
    vec3 L = min(env((2. * z * n + uPointer * .22) * .9, 3.8), vec3(.9));
    c += L * (.05 + .95 * pow(1. - z, 4.5)) * .55 * uGlass;
    // its light caught on the shoulder of the ball
    vec2 h = mat2(.79, -.61, .61, .79) * (n - vec2(-.47, -.62) - uPointer * vec2(.16, .10));
    float hl = smoothstep(1., .15, length(h * vec2(3.1, 7.2)));
    c += (min(env(n * .4 + vec2(-.1, -.5), 5.6), vec3(.9)) * .5 + .12) * hl * hl * .8 * uGlass;
    // and come through to the far side
    vec2 f = mat2(.85, -.52, .52, .85) * (n - vec2(.42, .70) + uPointer * vec2(.12, .05));
    float fl = smoothstep(1., 0., length(f * vec2(2.3, 6.)));
    if (fl > 0.) c += lin(soft(-sp * .6, 60.)) * fl * .9 * uGlass;
    c += (L * .8 + .08) * smoothstep(1.6, 0., abs(r - R + 1.3)) * uGlass * .8;
    // the edge passes a little of the light across
    c += (L * .6 + .05) * 4. * m * (1. - m) * uGlass;
    ball = cover(r - R);
    o = vec4(gam(c), 1.) * ball * m;
  }
  // under the ball: its shadow, and the picture's light thrown through it
  vec2 g = (p - vec2(0., 156.)) * vec2(1., 3.4), g2 = (p - vec2(14., 166.)) * vec2(1., 4.6);
  float sh = exp(-dot(g, g) / 21000.) * .55 * uGlass, ca = exp(-dot(g2, g2) / 4200.) * .34 * uGlass;
  if (ball < 1. && sh + ca > .002) {
    float foot = clamp((uView.y - p.y - ${BALL.cy.toFixed(1)}) / (uView.y * .46), 0., 1.);
    vec3 thrown = gam(lin(soft(vec2(0., 20.), 90.))) * ca;
    o += vec4(thrown + uInk * uLight * sh * .25, ca * .5 + sh * mix(.8, .28, uLight)) * foot * (1. - ball) * m * (1. - gone);
  }
}`

// one score line or rail segment: a curve from a to b with control point c, drawn as a strip
export const LINE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 v;
layout(location = 1) in vec4 ab;
layout(location = 2) in vec3 cw;  // c, then the width
layout(location = 3) in vec3 st;  // alpha, ink, resonator colour
uniform vec2 uView;
out vec2 vp;
out vec2 vl;
flat out vec3 vs;
flat out vec2 vw;
void main() {
  vec2 a = ab.xy, b = ab.zw, c = cw.xy;
  float L = max(length(b - a), .01), w = cw.z * .5 + 1.5;
  float t = v.x + (v.x <= 0. ? -w / L : 0.) + (v.x >= 1. ? w / L : 0.), k = clamp(t, 0., 1.);
  vec2 along = normalize(mix(c - a, b - c, k) + 1e-5);
  vec2 q = mix(mix(a, c, k), mix(c, b, k), k) + along * (t - k) * L + vec2(-along.y, along.x) * v.y * w;
  vp = q; vl = vec2(t * L, v.y * w); vs = st; vw = vec2(L, cw.z);
  vec2 u = (q + vec2(uView.x * .5, ${BALL.cy.toFixed(1)})) / uView;
  gl_Position = vec4(u.x * 2. - 1., 1. - u.y * 2., 0., 1.);
}`

// blend a line's ink over the picture's colour
export const LINE_FRAGMENT = `${HEAD}
in vec2 vp;
in vec2 vl;
flat in vec3 vs;
flat in vec2 vw;
void main() {
  float w = vw.y * .5, d = length(vec2(vl.x - clamp(vl.x, 0., vw.x), vl.y)) - w, a = cover(d) * vs.x;
  if (a <= .002) discard;
  vec3 c = mix(pic(vp * .7, .4), uInk, vs.y * smoothstep(w + .3, w * .25, abs(vl.y)));
  o = vec4(mix(c, uRes, vs.z), 1.) * a;
}`
