// The team's faces: DiceBear "Notionists" characters by Zoish (CC0 1.0),
// drawn on this machine from the installed package. Nothing is fetched from
// the network.
//
// Each role has a fixed look, so a character is recognisable by its job.
// The style's parts are numbered, not named; see them all at
// https://www.dicebear.com/styles/notionists/

import { Avatar, Style } from '@dicebear/core'
import definition from '@dicebear/styles/notionists.json' with { type: 'json' }

const style = new Style(definition as never)

interface Look {
  /** Tile colour behind the character: the role's colour on the board. */
  tile: string
  hair: string
  clothes: string
  glasses?: string
  /** What the hands do while working. */
  gesture?: string
  graphic?: string
}

const v = (n: number) => `variant${String(n).padStart(2, '0')}`

/** Looks by flow stage id, then by stage kind. Several entries mean one per seat. */
const LOOKS: Record<string, Look[]> = {
  // Works from the Claude app: a turtleneck, glasses, a hand on the phone.
  pipeline: [{ tile: 'ff9f8a', hair: v(36), clothes: v(21), glasses: v(5), gesture: 'handPhone' }],
  // Blazer, pointing the way.
  manager: [{ tile: 'ffd166', hair: v(23), clothes: v(16), gesture: 'pointLongArm' }],
  // Pens in the shirt pocket, hair in buns.
  design: [{ tile: 'ffb3c7', hair: v(40), clothes: v(25), gesture: 'ok' }],
  // Long hair, big round glasses and a polka-dot top.
  ui: [{ tile: 'e59cf0', hair: v(28), clothes: v(15), glasses: v(11), gesture: 'hand' }],
  // Hoodies, a cap, a lightning tee.
  build: [
    { tile: 'a8d8ff', hair: 'hat', clothes: v(23), gesture: 'hand' },
    { tile: 'b8e6c1', hair: v(33), clothes: v(18), gesture: 'handPhone' },
    { tile: 'ffc9a3', hair: v(50), clothes: v(24), gesture: 'hand' },
    { tile: 'd3f0a6', hair: v(47), clothes: v(11), gesture: 'handPhone' }
  ],
  // Collar, reading glasses, a raised finger.
  review: [{ tile: 'cdbdff', hair: v(10), clothes: v(3), glasses: v(8), gesture: 'point' }],
  // White coat and safety glasses.
  test: [{ tile: 'a5e6dd', hair: v(22), clothes: v(9), glasses: v(3), gesture: 'okLongArm' }]
}
const BY_KIND: Record<string, string> = { note: 'design', gate: 'review', build: 'build' }

const cache = new Map<string, string>()

/** The member's own colour, as a hex code with its #. The board paints their card with it. */
export function tileOf(id: string, kind: string, seat: number): string {
  const looks = LOOKS[id] ?? LOOKS[BY_KIND[kind] ?? 'build']!
  return `#${looks[seat % looks.length]!.tile}`
}

/** One team member's character as an SVG. Everyone smiles; working characters also use their hands. */
export function faceSvg(id: string, kind: string, seat: number, awake: boolean, bare = false): string {
  const key = `${id}|${kind}|${seat}|${awake}|${bare}`
  const hit = cache.get(key)
  if (hit) return hit
  const looks = LOOKS[id] ?? LOOKS[BY_KIND[kind] ?? 'build']!
  const look = looks[seat % looks.length]!
  // The library rejects a key whose value is undefined, so optional parts are added one by one.
  const options: Record<string, unknown> = {
    seed: `${id}-${seat}`,
    // A bare character has no tile behind it, for cards that paint their own.
    backgroundColor: bare ? [] : [look.tile],
    borderRadius: 24,
    idRandomization: true,
    beardProbability: 0,
    hairVariant: [look.hair],
    clothesVariant: [look.clothes],
    clothesGraphicProbability: 0,
    glassesProbability: 0,
    gestureProbability: 0,
    // Everyone smiles, working or not; only the hand gesture is saved for when they are on a ticket.
    // Wide-open eyes, raised brows and an open laugh. The style's half-closed eyes read as a smirk.
    eyesVariant: [v(5)],
    eyebrowsVariant: [seat % 2 ? v(1) : v(12)],
    mouthVariant: [seat % 2 ? v(14) : v(30)]
  }
  const wear = (part: string, variant: string | undefined) => variant && Object.assign(options, { [`${part}Variant`]: [variant], [`${part}Probability`]: 100 })
  wear('clothesGraphic', look.graphic)
  wear('glasses', look.glasses)
  if (awake) wear('gesture', look.gesture)
  const svg = new Avatar(style, options as never).toString()
  cache.set(key, svg)
  return svg
}
