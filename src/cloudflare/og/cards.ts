/*
  Author: Runor Ewhro
  description: the composed link previews, one 1200x630 card per kind of shared page, drawn from resolved names,
               colours and pictures (data uris).
*/

import {
  type ArtPoint, BG, LINE, LIVE, MUTED, TEXT, alpha, art, brand, display, face, fitSize, gradeTag, h, img, layer,
  mix, mono, page, prose, scoreFigure, tag, whole,
} from './kit.ts'

export interface Person {
  name: string
  avatar: string | null
  accent: string
  // an angel's second accent
  accent2: string | null
  angel: boolean
}

export interface Scene {
  src: string
  point: ArtPoint
}

// the avatar with an accent ring; an angel's ring is a gradient of both accents
function ringed(who: Person, size: number, ring: number) {
  const fill = who.angel && who.accent2 ? { backgroundImage: `linear-gradient(135deg, ${who.accent}, ${who.accent2})` } : { background: who.accent }
  return h('div', { width: size, height: size, borderRadius: '50%', padding: ring, flexShrink: 0, ...fill },
    who.avatar
      ? img(who.avatar, { width: size - ring * 2, height: size - ring * 2, borderRadius: '50%', border: `${ring}px solid ${BG}` })
      : h('div', { width: size - ring * 2, height: size - ring * 2, borderRadius: '50%', border: `${ring}px solid ${BG}`, background: mix(who.accent, BG, 0.16), alignItems: 'center', justifyContent: 'center', ...display((size - ring * 4) * 0.45, mix(who.accent, TEXT, 0.6)) },
        [...who.name.trim()][0]?.toUpperCase() ?? '?'))
}

// a name in the app's colours; an angel's is a gradient of both accents
function personName(who: Person, size: number, extra: Record<string, unknown> = {}) {
  const angel = who.angel && who.accent2
  return h('div', {
    ...display(size, TEXT, { lineHeight: 1.08 }),
    ...(angel ? { backgroundImage: `linear-gradient(90deg, ${mix(who.accent, TEXT, 0.55)}, ${TEXT} 45%, ${mix(who.accent2!, TEXT, 0.55)})`, backgroundClip: 'text', color: 'transparent' } : {}),
    ...extra,
  }, who.name)
}

// profile: the banner, the avatar, the name and the signature
export interface ProfileCard {
  person: Person
  bio: string | null
  banner: string | null
}

export function profileCard({ person, bio, banner }: ProfileCard) {
  return page(
    banner
      ? img(banner, { position: 'absolute', left: 0, top: 0, width: 1200, height: 630 })
      : layer({ backgroundImage: `radial-gradient(ellipse 90% 120% at 85% 20%, ${mix(person.accent, BG, 0.28)} 0%, ${BG} 70%)` }),
    layer({ backgroundImage: `linear-gradient(90deg, ${alpha(BG, 0.9)} 0%, ${alpha(BG, 0.7)} 50%, ${alpha(BG, 0.25)} 100%)` }),
    layer({ backgroundImage: `linear-gradient(0deg, ${BG} 0%, ${alpha(BG, 0)} 40%)` }),
    h('div', { position: 'absolute', top: 44, left: 56 }, brand(32)),
    h('div', { position: 'absolute', left: 56, right: 48, top: 70, bottom: 0, alignItems: 'center', gap: 44 },
      ringed(person, 330, 8),
      h('div', { flexDirection: 'column', gap: 24, flex: 1, minWidth: 0 },
        personName(person, fitSize(100, 720, person.name)),
        bio ? h('div', prose(42, { maxHeight: 42 * 1.4 * 4, overflow: 'hidden' }), bio) : null)))
}

// build: the resonator's scene, its rank and its gear
export interface BuildCard {
  // null for an anonymous player
  person: Person | null
  resonator: string
  attributeColor: string
  attributeIcon: string | null
  scene: Scene | null
  sequence: number
  score: number | null
  rank: number | null
  total: number | null
  weapon: string | null
  sets: Array<{ icon: string; pieces: number }>
  team: Array<{ face: string | null; name: string }>
}

function playerChip(who: Person, size: number) {
  return h('div', { alignItems: 'center', gap: size * 0.45 }, ringed(who, size * 2, 3), personName(who, size, { maxWidth: 420, overflow: 'hidden' }))
}

function kit(card: BuildCard, size: number) {
  const tile = { width: size, height: size, borderRadius: size * 0.22, background: 'rgba(255,255,255,0.07)', alignItems: 'center', justifyContent: 'center' }
  return h('div', { alignItems: 'center', gap: size * 0.32 },
    card.weapon ? h('div', tile, img(card.weapon, { width: size * 0.86, height: size * 0.86 })) : null,
    ...card.sets.map((set) => h('div', { alignItems: 'center' }, img(set.icon, { width: size * 0.8, height: size * 0.8 }), h('span', mono(size * 0.36), String(set.pieces)))),
    card.team.length ? h('div', { width: 1, height: size * 0.7, background: LINE, margin: `0 ${size * 0.1}px` }) : null,
    ...card.team.map((member) => face(member.face, size, card.attributeColor, member.name)))
}

export function buildCard(card: BuildCard) {
  return page(
    card.scene ? art(card.scene.src, card.scene.point, { w: 1200, h: 630 }, { x: 0.72, y: 0.36 }, 1.05) : null,
    layer({ backgroundImage: `linear-gradient(90deg, ${alpha(BG, 0.95)} 0%, ${alpha(BG, 0.85)} 38%, ${alpha(BG, 0.25)} 70%, ${alpha(BG, 0)} 100%)` }),
    layer({ backgroundImage: `linear-gradient(0deg, ${BG} 0%, ${alpha(BG, 0)} 30%)` }),
    h('div', { position: 'absolute', left: 56, top: 44, right: 56, justifyContent: 'space-between', alignItems: 'center' },
      brand(28), card.person ? playerChip(card.person, 28) : h('div', display(28, MUTED), 'A player')),
    h('div', { position: 'absolute', left: 56, top: 150, flexDirection: 'column', gap: 6 },
      h('div', { alignItems: 'center', gap: 18 },
        card.attributeIcon ? img(card.attributeIcon, { width: 56, height: 56 }) : null,
        h('div', display(fitSize(92, 640, card.resonator)), card.resonator), tag(`S${card.sequence}`, card.attributeColor, 24)),
      card.score != null
        ? h('div', { alignItems: 'baseline', gap: 22, marginTop: 10 }, scoreFigure(card.score, 128), gradeTag(card.score, 30))
        : h('div', { marginTop: 24, ...display(64, MUTED) }, 'Scoring'),
      card.rank != null && card.total
        ? h('div', { gap: 26, ...mono(30) }, h('span', { color: TEXT }, `#${whole(card.rank)} of ${whole(card.total)}`),
          h('span', {}, `top ${Math.max(1, Math.ceil(card.rank / card.total * 100))}%`))
        : null),
    h('div', { position: 'absolute', left: 56, bottom: 44 }, kit(card, 60)))
}

// board: the board's art, its name, its number of builds and the top build
export interface BoardCard {
  name: string
  attributeColor: string
  attributeIcon: string | null
  scene: Scene | null
  total: number
  top: { name: string; avatar: string | null; score: number; sequence: number } | null
}

export function boardCard(card: BoardCard) {
  const top = card.top
  return page(
    card.scene ? art(card.scene.src, card.scene.point, { w: 1200, h: 630 }, { x: 0.7, y: 0.36 }, 1.05) : null,
    layer({ backgroundImage: `linear-gradient(90deg, ${alpha(BG, 0.95)} 0%, ${alpha(BG, 0.8)} 40%, ${alpha(BG, 0.15)} 75%, ${alpha(BG, 0)} 100%)` }),
    layer({ backgroundImage: `linear-gradient(0deg, ${BG} 0%, ${alpha(BG, 0)} 35%)` }),
    h('div', { position: 'absolute', left: 56, top: 44 }, brand(28)),
    h('div', { position: 'absolute', left: 56, top: 160, flexDirection: 'column', gap: 10 },
      h('div', { alignItems: 'center', gap: 14, ...mono(26, card.attributeColor) },
        card.attributeIcon ? img(card.attributeIcon, { width: 44, height: 44 }) : null, 'Leaderboard'),
      h('div', display(fitSize(150, 760, card.name)), card.name),
      h('div', { gap: 28, ...mono(30) }, h('span', { color: TEXT }, `${whole(card.total)} build${card.total === 1 ? '' : 's'}`), h('span', {}, 'ranked by build score'))),
    top
      ? h('div', { position: 'absolute', left: 56, bottom: 46, alignItems: 'center', gap: 18 },
        h('div', display(44, card.attributeColor), '#1'), face(top.avatar, 64, card.attributeColor, top.name),
        h('div', display(40, TEXT, { maxWidth: 460, overflow: 'hidden' }), top.name), scoreFigure(top.score, 48), tag(`S${top.sequence}`, MUTED, 20))
      : null)
}

// rotation: the lead's art, the name, the team's faces and each member's share of the damage
export interface RotationCard {
  name: string
  lead: Scene | null
  members: Array<{ name: string; face: string | null; color: string; avg: number | null }>
  // the team's average damage per rotation; null when the share has no damage
  total: number | null
}

export function rotationCard(card: RotationCard) {
  const split = card.total && card.members.every((m) => m.avg != null) ? card.total : null
  return page(
    card.lead ? art(card.lead.src, card.lead.point, { w: 1200, h: 630 }, { x: 0.74, y: 0.36 }, 1.05) : null,
    layer({ backgroundImage: `linear-gradient(90deg, ${alpha(BG, 0.95)} 0%, ${alpha(BG, 0.85)} 45%, ${alpha(BG, 0.2)} 80%)` }),
    layer({ backgroundImage: `linear-gradient(0deg, ${BG} 0%, ${alpha(BG, 0)} 40%)` }),
    h('div', { position: 'absolute', left: 56, top: 44 }, brand(28)),
    h('div', { position: 'absolute', left: 56, right: 300, top: 140, flexDirection: 'column', gap: 26 },
      h('div', display(fitSize(66, 1600, card.name), TEXT, { maxHeight: 66 * 1.06 * 2, overflow: 'hidden' }), card.name),
      h('div', { gap: 22 }, ...card.members.map((m) => h('div', { flexDirection: 'column', alignItems: 'center', gap: 8 },
        face(m.face, 104, m.color, m.name, m.color), h('div', display(24, MUTED), m.name)))),
      split
        ? h('div', { flexDirection: 'column', gap: 12, width: 780 },
          h('div', { height: 22, borderRadius: 11, overflow: 'hidden' }, ...card.members.map((m, i) => h('div', {
            width: `${(m.avg! / split) * 100}%`, height: 22, background: m.color, borderLeft: i ? `3px solid ${BG}` : undefined,
          }))),
          h('div', { alignItems: 'baseline', gap: 16 }, h('div', display(48), whole(split)), h('div', mono(24), 'average damage per rotation')))
        : null))
}

// the background of the docs cards
const lattice = layer({
  backgroundImage: `repeating-linear-gradient(60deg, rgba(255,255,255,0.035) 0px, rgba(255,255,255,0.035) 1px, transparent 1px, transparent 46px), repeating-linear-gradient(-60deg, rgba(255,255,255,0.035) 0px, rgba(255,255,255,0.035) 1px, transparent 1px, transparent 46px), radial-gradient(ellipse 80% 70% at 50% 45%, transparent 30%, ${BG} 85%)`,
})

// docs topic: its code and section, its title and description, and what it drives
export interface DocsCard {
  code: string
  section: string
  title: string
  description: string
  drives: string[]
}

export function docsCard(card: DocsCard) {
  return page(lattice,
    h('div', { position: 'absolute', left: 64, top: 52, right: 64, justifyContent: 'space-between', alignItems: 'center' }, brand(28), h('div', mono(24), 'docs')),
    h('div', { position: 'absolute', left: 64, right: 64, top: 150, flexDirection: 'column', gap: 24 },
      h('div', { alignItems: 'center', gap: 16 }, tag(card.code, LIVE, 26), h('div', mono(26), card.section)),
      h('div', display(fitSize(76, 2000, card.title)), card.title),
      h('div', prose(32), card.description)),
    h('div', { position: 'absolute', left: 64, bottom: 52, gap: 12 }, ...card.drives.map((item) =>
      h('div', { padding: '10px 18px', borderRadius: 22, boxShadow: `inset 0 0 0 1px ${LINE}`, ...mono(22, TEXT) }, item))))
}

// changelog: the newest entry and the two before it
export interface ChangelogCard {
  entries: Array<{ date: string; title: string }>
}

export function changelogCard({ entries }: ChangelogCard) {
  return page(lattice,
    h('div', { position: 'absolute', left: 64, top: 52, right: 64, justifyContent: 'space-between', alignItems: 'center' }, brand(28), h('div', mono(24), 'changelog')),
    h('div', { position: 'absolute', left: 64, top: 150, width: 4, height: 400, borderRadius: 2, backgroundImage: `linear-gradient(180deg, ${LIVE}, ${alpha(BG, 0)})` }),
    h('div', { position: 'absolute', left: 100, right: 64, top: 140, flexDirection: 'column', gap: 40 },
      ...entries.slice(0, 3).map((entry, i) => h('div', { flexDirection: 'column', gap: 8, opacity: i ? 0.55 : 1 },
        h('div', mono(i ? 22 : 28, i ? MUTED : LIVE), entry.date),
        h('div', display(i ? 40 : 70, TEXT, { maxHeight: (i ? 40 : 70) * 1.06 * (i ? 1 : 2), overflow: 'hidden' }), entry.title)))))
}
