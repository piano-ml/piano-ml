const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** The MIDI number of a key name in scientific pitch ("C4" = 60, "Eb4" = "D#4" = 63), null when it is not one. */
export function parseKey(name: string): number | null {
  const match = /^([A-Ga-g])(#{1,2}|b{1,2})?(-?\d)$/.exec(name.trim());
  if (!match) return null;
  const [, step, accidental = '', octave] = match;
  const alter = accidental.startsWith('#') ? accidental.length : -accidental.length;
  const midi = (Number(octave) + 1) * 12 + STEPS[step.toUpperCase()] + alter;
  return midi >= 21 && midi <= 108 ? midi : null;
}

/** A key's name with sharps (60 = "C4"): the coach spells it in the key of the piece. */
export function keyName(midi: number): string {
  return `${SHARP_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
}

/** A key's note name without its octave, with sharps. */
export function pitchClassName(midi: number): string {
  return SHARP_NAMES[midi % 12];
}
