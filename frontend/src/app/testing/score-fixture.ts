import { Midi } from '@tonejs/midi';
import type { Note } from '@tonejs/midi/dist/Note';
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { applyMidiRepeatConventions } from '../desktop/service/midi-repeat-conventions';

/**
 * Test helper: a small two-staff piano score, as MusicXML (rendered with OSMD in the test browser) and
 * as the MIDI file that plays it, built from the same description so both always agree.
 *
 * A note is "C5" or "F#3" (a chord: "C4+E4+G4"), followed by its length in quarters ("C5:2" = half note);
 * "r" is a rest. Without a length a note is a quarter. A trailing "~" ties the note to the next one of the same
 * hand in the measure ("G4:2~", "G4+B2"): the MIDI does not strike the tied pitches again, it holds them.
 */
export interface FixtureMeasure {
  treble: string[];
  bass: string[];
  /** Repeat sign at the start of this measure (|:) */
  repeatStart?: boolean;
  /** Repeat sign at the end of this measure (:|): playback jumps back to the last repeatStart, once */
  repeatEnd?: boolean;
  /** A one-measure ending (volta bracket "n."): played only on pass n of its repeat */
  volta?: number;
  /** "Fine" at the end of this measure: where the piece ends after a D.C. al Fine */
  fine?: boolean;
  /** "D.C. al Fine" at the end of this measure: back to the start, repeats not taken again, up to the Fine */
  daCapo?: boolean;
}

export const PPQ = 480;
const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const TYPES: Record<number, string> = { 4: 'whole', 3: 'half', 2: 'half', 1: 'quarter' };

interface ParsedNote {
  pitches: { step: string; alter: number; octave: number; midi: number }[];
  quarters: number;
  /** Tied to the next note of the same hand */
  tied: boolean;
}

function parse(fullToken: string): ParsedNote {
  const tied = fullToken.endsWith('~');
  const token = tied ? fullToken.slice(0, -1) : fullToken;
  const [pitchPart, length] = token.split(':');
  const quarters = length ? Number(length) : 1;
  if (pitchPart === 'r') return { pitches: [], quarters, tied };
  const pitches = pitchPart.split('+').map((p) => {
    const match = /^([A-G])(#|b)?(-?\d)$/.exec(p);
    if (!match) throw new Error(`bad note ${p}`);
    const [, step, accidental, octave] = match;
    const alter = accidental === '#' ? 1 : accidental === 'b' ? -1 : 0;
    return { step, alter, octave: Number(octave), midi: (Number(octave) + 1) * 12 + STEPS[step] + alter };
  });
  return { pitches, quarters, tied };
}

/** `tieStops`: the MIDI pitches the previous note of the hand ties into this one. */
function noteXml(token: string, voice: number, staff: number, tieStops: Set<number>): string {
  const { pitches, quarters, tied } = parse(token);
  const type = `<type>${TYPES[quarters]}</type>${quarters === 3 ? '<dot/>' : ''}`;
  if (pitches.length === 0) {
    return `<note><rest/><duration>${quarters}</duration><voice>${voice}</voice>${type}<staff>${staff}</staff></note>`;
  }
  return pitches
    .map((p, i) => {
      const ties = [tieStops.has(p.midi) ? 'stop' : '', tied ? 'start' : ''].filter(Boolean);
      return `<note>${i > 0 ? '<chord/>' : ''}<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ''}` +
        `<octave>${p.octave}</octave></pitch><duration>${quarters}</duration>${ties.map((t) => `<tie type="${t}"/>`).join('')}` +
        `<voice>${voice}</voice>${type}<staff>${staff}</staff>` +
        (ties.length ? `<notations>${ties.map((t) => `<tied type="${t}"/>`).join('')}</notations>` : '') + '</note>';
    })
    .join('');
}

/** The notes of a hand in a measure, each with the pitches the previous one ties into it. */
function handXml(tokens: string[], voice: number, staff: number): string {
  let tieStops = new Set<number>();
  return tokens.map((token) => {
    const xml = noteXml(token, voice, staff, tieStops);
    const { pitches, tied } = parse(token);
    tieStops = new Set(tied ? pitches.map((p) => p.midi) : []);
    return xml;
  }).join('');
}

/** MusicXML for the measures (4/4, C major, treble + bass staves). */
export function scoreXml(measures: FixtureMeasure[]): string {
  const body = measures.map((m, i) => {
    const attributes = i === 0
      ? '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>' +
        '<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>'
      : '';
    const voltaStart = m.volta ? `<ending number="${m.volta}" type="start">${m.volta}.</ending>` : '';
    const voltaStop = m.volta ? `<ending number="${m.volta}" type="${m.repeatEnd ? 'stop' : 'discontinue'}"/>` : '';
    const start = m.repeatStart || m.volta
      ? `<barline location="left">${m.repeatStart ? '<bar-style>heavy-light</bar-style>' : ''}${voltaStart}${m.repeatStart ? '<repeat direction="forward"/>' : ''}</barline>`
      : '';
    const end = m.repeatEnd || m.volta
      ? `<barline location="right">${m.repeatEnd ? '<bar-style>light-heavy</bar-style>' : ''}${voltaStop}${m.repeatEnd ? '<repeat direction="backward"/>' : ''}</barline>`
      : '';
    // Fine / D.C. al Fine as MuseScore writes them: words for the eye, <sound> for playback
    const direction = (words: string, sound: string) =>
      `<direction placement="above"><direction-type><words>${words}</words></direction-type><sound ${sound}/></direction>`;
    const marks = (m.fine ? direction('Fine', 'fine="yes"') : '') + (m.daCapo ? direction('D.C. al Fine', 'dacapo="yes"') : '');
    return `<measure number="${i + 1}">${attributes}${start}` +
      handXml(m.treble, 1, 1) +
      '<backup><duration>4</duration></backup>' +
      handXml(m.bass, 5, 2) +
      `${marks}${end}</measure>`;
  }).join('');
  return '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1">' +
    '<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>' +
    `<part id="P1">${body}</part></score-partwise>`;
}

/**
 * Measure indexes in playback order, as MuseScore's MIDI export plays them: each :| jumps back to the last |:
 * once; pass n of a repeat plays its volta n, and a pass past the last numbered volta plays the last one.
 * A D.C. al Fine goes back to the start once; from there the repeats are not taken again (each section plays
 * once, with its last volta) and the piece ends at the Fine.
 */
export function playbackOrder(measures: FixtureMeasure[]): number[] {
  const order: number[] = [];
  let repeatFrom = 0;
  let pass = 1;
  const repeated = new Set<number>();
  let afterDaCapo = false;
  for (let i = 0; i < measures.length; i++) {
    if (measures[i].repeatStart && i !== repeatFrom) {
      repeatFrom = i;
      pass = 1;
    }
    const volta = measures[i].volta;
    const playedVolta = afterDaCapo ? lastVolta(measures, repeatFrom) : Math.min(pass, lastVolta(measures, repeatFrom));
    if (volta !== undefined && volta !== playedVolta) continue;
    order.push(i);
    if (afterDaCapo && measures[i].fine) break;
    if (measures[i].repeatEnd && !afterDaCapo && !repeated.has(i)) {
      repeated.add(i);
      pass++;
      i = repeatFrom - 1;
    } else if (measures[i].daCapo && !afterDaCapo) {
      afterDaCapo = true;
      repeatFrom = 0;
      i = -1;
    }
  }
  return order;
}

/** The highest volta number of the section starting at `from` (up to the next |:). */
function lastVolta(measures: FixtureMeasure[], from: number): number {
  let last = 0;
  for (let i = from; i < measures.length && (i === from || !measures[i].repeatStart); i++) last = Math.max(last, measures[i].volta ?? 0);
  return last;
}

/**
 * The MIDI file playing the measures in playback order: track 0 = right hand, track 1 = left hand.
 * `alter(measureIndex, hand, pitch)` can change a played pitch (to simulate a MIDI that differs from the score).
 */
export function scoreMidi(
  measures: FixtureMeasure[],
  alter: (measure: number, hand: 'treble' | 'bass', midi: number) => number = (_m, _h, midi) => midi,
): Midi {
  const midi = new Midi();
  midi.header.setTempo(120);
  const tracks = { treble: midi.addTrack(), bass: midi.addTrack() };
  playbackOrder(measures).forEach((measureIndex, bar) => {
    for (const hand of ['treble', 'bass'] as const) {
      let beat = 0;
      // The notes the previous one ties into this one, by pitch: held longer instead of struck again
      let held = new Map<number, Note>();
      for (const token of measures[measureIndex][hand]) {
        const { pitches, quarters, tied } = parse(token);
        const struck = new Map<number, Note>();
        for (const p of pitches) {
          const holding = held.get(p.midi);
          if (holding) {
            holding.durationTicks += quarters * PPQ;
            struck.set(p.midi, holding);
            continue;
          }
          const midiPitch = alter(measureIndex, hand, p.midi);
          const ticks = (bar * 4 + beat) * PPQ;
          tracks[hand].addNote({ midi: midiPitch, ticks, durationTicks: quarters * PPQ, velocity: 0.8 });
          struck.set(p.midi, tracks[hand].notes.find((n) => n.ticks === ticks && n.midi === midiPitch)!);
        }
        held = tied ? struck : new Map();
        beat += quarters;
      }
    }
  });
  return midi;
}

/** Renders the score with OSMD into a fresh element of the test page. Call `dispose()` when done. */
export async function renderScore(measures: FixtureMeasure[]): Promise<{ osmd: OpenSheetMusicDisplay; host: HTMLElement; dispose: () => void }> {
  const host = document.createElement('div');
  host.style.width = '1200px';
  document.body.appendChild(host);
  const osmd = new OpenSheetMusicDisplay(host, { backend: 'svg', autoResize: false, drawTitle: false, followCursor: false });
  osmd.EngravingRules.CursorIgnoreRepetitions = false; // as in osmd.component.ts: OSMD's iterator takes the repeats
  await osmd.load(scoreXml(measures));
  applyMidiRepeatConventions(osmd.Sheet); // as in osmd.component.ts
  osmd.render();
  return { osmd, host, dispose: () => { osmd.clear(); host.remove(); } };
}

/** Three plain bars: a scale in the right hand over whole notes in the left. */
export const SIMPLE_SCORE: FixtureMeasure[] = [
  { treble: ['C5', 'D5', 'E5', 'F5'], bass: ['C3:4'] },
  { treble: ['G5', 'A5', 'B5', 'C6'], bass: ['G2:4'] },
  { treble: ['C5+E5+G5:2', 'r:2'], bass: ['C3:4'] },
];

/** Same with a repeat: bars 1-2 are played twice (1 2 1 2 3). */
export const REPEAT_SCORE: FixtureMeasure[] = [
  { treble: ['C5', 'D5', 'E5', 'F5'], bass: ['C3:4'], repeatStart: true },
  { treble: ['G5', 'A5', 'B5', 'C6'], bass: ['G2:4'], repeatEnd: true },
  { treble: ['C5+E5+G5:2', 'r:2'], bass: ['C3:4'] },
];

/**
 * Ten bars with three repeats, the last two adjacent (|: ... :| |: ... :|), the shape of e.g. Watson's
 * "Je te laisserai des mots" (repeats at 25-28, 81-84 and 85-88): playback is
 * 1 | 2 3 | 2 3 | 4 5 | 6 7 | 6 7 | 8 9 | 8 9 | 10.
 */
export const MULTI_REPEAT_SCORE: FixtureMeasure[] = [
  { treble: ['C5', 'D5', 'E5', 'F5'], bass: ['C3:4'] },
  { treble: ['G5', 'A5', 'B5', 'C6'], bass: ['G2:4'], repeatStart: true },
  { treble: ['E5', 'F5', 'G5', 'A5'], bass: ['A2:4'], repeatEnd: true },
  { treble: ['F5', 'E5', 'D5', 'C5'], bass: ['F2:4'] },
  { treble: ['D5', 'E5', 'F5', 'G5'], bass: ['D3:4'] },
  { treble: ['A5', 'B5', 'C6', 'D6'], bass: ['A2:4'], repeatStart: true },
  { treble: ['G5', 'F5', 'E5', 'D5'], bass: ['G2:4'], repeatEnd: true },
  { treble: ['E5', 'G5', 'B5', 'D6'], bass: ['E3:4'], repeatStart: true },
  { treble: ['C5', 'E5', 'G5', 'C6'], bass: ['C3:4'], repeatEnd: true },
  { treble: ['C5+E5+G5:2', 'r:2'], bass: ['C3:4'] },
];

/**
 * A |: section closed by TWO :| further down (as in Diabelli's Op. 151 Sonatina 1, whose m47 jumps back to
 * m10 after the m26 repeat was already played): each backward jump is taken once, playback is
 * 1 | 2 3 | 2 3 | 4 5 | 2 3 4 5 | 6.
 */
export const DOUBLE_BACK_JUMP_SCORE: FixtureMeasure[] = [
  { treble: ['C5', 'D5', 'E5', 'F5'], bass: ['C3:4'] },
  { treble: ['G5', 'A5', 'B5', 'C6'], bass: ['G2:4'], repeatStart: true },
  { treble: ['E5', 'F5', 'G5', 'A5'], bass: ['A2:4'], repeatEnd: true },
  { treble: ['F5', 'E5', 'D5', 'C5'], bass: ['F2:4'] },
  { treble: ['D5', 'E5', 'F5', 'G5'], bass: ['D3:4'], repeatEnd: true },
  { treble: ['C5+E5+G5:2', 'r:2'], bass: ['C3:4'] },
];

/**
 * A repeat with first and second endings (voltas): |: 2 3 [1. 4 :| [2. 5 | 6 — playback is
 * 1 | 2 3 4 | 2 3 5 | 6.
 */
export const VOLTA_SCORE: FixtureMeasure[] = [
  { treble: ['C5', 'D5', 'E5', 'F5'], bass: ['C3:4'] },
  { treble: ['G5', 'A5', 'B5', 'C6'], bass: ['G2:4'], repeatStart: true },
  { treble: ['E5', 'F5', 'G5', 'A5'], bass: ['A2:4'] },
  { treble: ['F5', 'E5', 'D5', 'C5'], bass: ['F2:4'], volta: 1, repeatEnd: true },
  { treble: ['D5', 'E5', 'F5', 'G5'], bass: ['D3:4'], volta: 2 },
  { treble: ['C5+E5+G5:2', 'r:2'], bass: ['C3:4'] },
];

/**
 * The shape of Diabelli's Op. 151 Sonatina 1 (m10-m47): a |: section with first and second endings, and a
 * second :| after the second ending, |: 2 3 [1. 4 :| [2. 5 ] 6 :| 7. MuseScore takes each :| once and plays
 * the second ending again on the third pass: 1 | 2 3 4 | 2 3 5 6 | 2 3 5 6 | 7.
 */
export const VOLTA_DOUBLE_BACK_JUMP_SCORE: FixtureMeasure[] = [
  { treble: ['C5', 'D5', 'E5', 'F5'], bass: ['C3:4'] },
  { treble: ['G5', 'A5', 'B5', 'C6'], bass: ['G2:4'], repeatStart: true },
  { treble: ['E5', 'F5', 'G5', 'A5'], bass: ['A2:4'] },
  { treble: ['F5', 'E5', 'D5', 'C5'], bass: ['F2:4'], volta: 1, repeatEnd: true },
  { treble: ['D5', 'E5', 'F5', 'G5'], bass: ['D3:4'], volta: 2 },
  { treble: ['A5', 'B5', 'C6', 'D6'], bass: ['A2:4'], repeatEnd: true },
  { treble: ['C5+E5+G5:2', 'r:2'], bass: ['C3:4'] },
];

/**
 * A Menuet and Trio: |: 1 2 :| Fine |: 3 4 :| D.C. al Fine. Each half is repeated, then the Menuet is played
 * again without its repeat and the piece ends at the Fine: 1 2 | 1 2 | 3 4 | 3 4 | 1 2.
 */
export const DA_CAPO_AL_FINE_SCORE: FixtureMeasure[] = [
  { treble: ['C5', 'D5', 'E5', 'F5'], bass: ['C3:4'], repeatStart: true },
  { treble: ['G5', 'A5', 'B5', 'C6'], bass: ['G2:4'], repeatEnd: true, fine: true },
  { treble: ['E5', 'F5', 'G5', 'A5'], bass: ['A2:4'], repeatStart: true },
  { treble: ['F5', 'E5', 'D5', 'C5'], bass: ['F2:4'], repeatEnd: true, daCapo: true },
];

/**
 * A D.C. al Fine with first and second endings in the Menuet: |: 1 [1. 2 :| [2. 3 ] Fine | 4 D.C. al Fine.
 * After the D.C. the repeat is not taken again and the second ending is played: 1 2 | 1 3 | 4 | 1 3.
 */
export const DA_CAPO_VOLTA_SCORE: FixtureMeasure[] = [
  { treble: ['C5', 'D5', 'E5', 'F5'], bass: ['C3:4'], repeatStart: true },
  { treble: ['G5', 'A5', 'B5', 'C6'], bass: ['G2:4'], volta: 1, repeatEnd: true },
  { treble: ['E5', 'F5', 'G5', 'A5'], bass: ['A2:4'], volta: 2, fine: true },
  { treble: ['F5', 'E5', 'D5', 'C5'], bass: ['F2:4'], daCapo: true },
];
