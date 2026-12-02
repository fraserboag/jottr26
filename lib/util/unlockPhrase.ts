/** Short, distinct everyday words for the unlock challenge. Kept lowercase,
 *  unambiguous to spell, and free of homophones or tricky punctuation so the
 *  friction feels deliberate rather than unfair. */
const WORDS = [
  'amber', 'anchor', 'apple', 'apron', 'badger', 'bamboo', 'barrel', 'basket',
  'beacon', 'beetle', 'bellow', 'berry', 'blanket', 'blossom', 'boulder', 'breeze',
  'bucket', 'button', 'cactus', 'candle', 'canopy', 'canyon', 'carpet', 'cedar',
  'celery', 'chalet', 'cherry', 'cinder', 'citrus', 'clover', 'cobble', 'comet',
  'copper', 'coral', 'cotton', 'cradle', 'cricket', 'crystal', 'dagger', 'dahlia',
  'donkey', 'drizzle', 'ember', 'fable', 'falcon', 'fennel', 'ferret', 'fiddle',
  'flannel', 'forest', 'fossil', 'gadget', 'galley', 'garden', 'garnet', 'ginger',
  'glacier', 'gopher', 'granite', 'gravel', 'hammock', 'harbor', 'hazel', 'helmet',
  'herbal', 'hollow', 'hornet', 'icicle', 'indigo', 'island', 'jacket', 'jasper',
  'jigsaw', 'juniper', 'kayak', 'kettle', 'kitten', 'ladder', 'lagoon', 'lantern',
  'laurel', 'lemon', 'linden', 'lizard', 'locket', 'lumber', 'magnet', 'mango',
  'marble', 'marmot', 'meadow', 'melon', 'mitten', 'monkey', 'muffin', 'mustard',
  'nectar', 'needle', 'nickel', 'noodle', 'nutmeg', 'ochre', 'olive', 'onions',
  'orange', 'orchid', 'osprey', 'otter', 'oyster', 'paddle', 'papaya', 'parcel',
  'parrot', 'pebble', 'pelican', 'pepper', 'pewter', 'pickle', 'pigeon', 'pillow',
  'planet', 'plover', 'pocket', 'poplar', 'portal', 'potato', 'pretzel', 'puffin',
  'pumpkin', 'quartz', 'quiver', 'rabbit', 'radish', 'raisin', 'raptor', 'rattle',
  'ribbon', 'riddle', 'ripple', 'rocket', 'saffron', 'salmon', 'sandal', 'satchel',
  'scarlet', 'schooner', 'shadow', 'shingle', 'shovel', 'silver', 'simmer', 'socket',
  'sorrel', 'sparrow', 'spindle', 'spruce', 'squash', 'staple', 'steeple', 'stucco',
  'summit', 'sundial', 'tackle', 'tangerine', 'teapot', 'thimble', 'thistle', 'timber',
  'tinsel', 'toaster', 'toddler', 'topaz', 'trapezoid', 'trolley', 'trumpet', 'tulip',
  'tumble', 'turnip', 'turtle', 'tuxedo', 'umbrella', 'urchin', 'valley', 'velvet',
  'veranda', 'vessel', 'violet', 'waffle', 'wagon', 'walnut', 'walrus', 'weasel',
  'whistle', 'wicker', 'willow', 'window', 'wombat', 'yarrow', 'zenith', 'zipper',
] as const

/** Generates a random 3-word phrase with no repeated words. */
export function generateUnlockPhrase(random: () => number = Math.random): string {
  const picked: string[] = []
  const used = new Set<number>()
  while (picked.length < 3) {
    const index = Math.floor(random() * WORDS.length) % WORDS.length
    if (used.has(index)) continue
    used.add(index)
    picked.push(WORDS[index]!)
  }
  return picked.join(' ')
}

/** Normalizes whitespace and casing so the user still has to type every word
 *  accurately without failing on accidental leading/trailing spaces or caps. */
export function normalizeUnlockInput(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function matchesUnlockPhrase(input: string, phrase: string): boolean {
  return normalizeUnlockInput(input) === normalizeUnlockInput(phrase)
}
