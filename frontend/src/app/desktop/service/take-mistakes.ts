/** A play-along key further than this from its note's time is early or late (ms). */
export const TIMING_TOLERANCE_MS = 60;
/** The wrong keys a take reports, the most frequent first. */
const MAX_WRONG_KEYS = 5;
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** A key's name with sharps (C4 is middle C): the coach spells it in the key of the piece. */
export const keyName = (midi: number): string => `${SHARP_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;

/** How one hand did in a take. */
export interface HandMistakes {
  expected: number;
  hit: number;
  /** Notes played late (wait mode: the score waited for them; play-along: after the tolerance). */
  late: number;
}

/** A wrong key the student played, and the note due closest to it (names with sharps, see keyName()). */
export interface WrongKey {
  played: string;
  /** The closest note that was due, or null when none was due (a key between the notes). */
  near: string | null;
  count: number;
}

/**
 * What went wrong in a take, for the coach: per hand, which keys instead of which notes, and whether the student
 * was early or late. Kept in the browser with the last take, not saved.
 */
export interface TakeMistakes {
  hands: Partial<Record<'right' | 'left', HandMistakes>>;
  wrongKeys: WrongKey[];
  timing: {
    /** Keys played before their note: wait mode, played ahead and taken by the note; play-along, beyond the tolerance */
    early: number;
    late: number;
    /** Play-along only: the mean signed offset of the notes hit, negative when ahead (null in wait mode) */
    meanOffsetMs: number | null;
  };
}

const HANDS: Record<string, 'right' | 'left'> = { rh: 'right', lh: 'left' };

/**
 * Collects the mistakes of the take in progress (see PlayerAssessService). A wrong key may be taken back: in wait
 * mode a key played early becomes the next note when it comes (retract()).
 */
export class TakeMistakeLog {
  private hands = new Map<'right' | 'left', HandMistakes>();
  private wrong = new Map<number, { played: number; near: number | null }>();
  private untokened: { played: number; near: number | null }[] = [];
  private early = 0;
  private offsets: number[] = [];

  reset(): void {
    this.hands.clear();
    this.wrong.clear();
    this.untokened = [];
    this.early = 0;
    this.offsets = [];
  }

  expected(hand: string): void {
    const counters = this.hand(hand);
    if (counters) counters.expected += 1;
  }

  /** A note hit; `offsetMs` in play-along, how far from its time (negative: ahead). */
  hit(hand: string, offsetMs?: number): void {
    const counters = this.hand(hand);
    if (counters) counters.hit += 1;
    if (offsetMs === undefined) return;
    this.offsets.push(offsetMs);
    if (offsetMs < -TIMING_TOLERANCE_MS) this.early += 1;
    if (offsetMs > TIMING_TOLERANCE_MS && counters) counters.late += 1;
  }

  /** Wait mode: notes of `hands` the score had to wait for. */
  late(hands: string[]): void {
    for (const hand of hands) {
      const counters = this.hand(hand);
      if (counters) counters.late += 1;
    }
  }

  /** A key played early that the next note took: not wrong, ahead of the score. */
  playedEarly(): void {
    this.early += 1;
  }

  /** A wrong key `played` while `due` were expected; `token` lets retract() take it back. */
  wrongKey(played: number, due: number[], token?: number | null): void {
    const near = due.length === 0 ? null
      : due.reduce((best, pitch) => Math.abs(pitch - played) < Math.abs(best - played) ? pitch : best);
    const entry = { played, near };
    if (token != null) {
      this.wrong.set(token, entry);
    } else {
      this.untokened.push(entry);
    }
  }

  retract(token: number): void {
    this.wrong.delete(token);
  }

  summary(): TakeMistakes {
    const hands: TakeMistakes['hands'] = {};
    for (const [hand, counters] of this.hands) {
      if (counters.expected > 0) hands[hand] = { ...counters };
    }
    const lateTotal = [...this.hands.values()].reduce((sum, counters) => sum + counters.late, 0);
    return {
      hands,
      wrongKeys: this.wrongKeys(),
      timing: {
        early: this.early,
        late: lateTotal,
        meanOffsetMs: this.offsets.length === 0 ? null
          : Math.round(this.offsets.reduce((sum, offset) => sum + offset, 0) / this.offsets.length),
      },
    };
  }

  private wrongKeys(): WrongKey[] {
    const grouped = new Map<string, WrongKey>();
    for (const { played, near } of [...this.wrong.values(), ...this.untokened]) {
      const key = `${played}:${near}`;
      const found = grouped.get(key);
      if (found) {
        found.count += 1;
      } else {
        grouped.set(key, { played: keyName(played), near: near === null ? null : keyName(near), count: 1 });
      }
    }
    return [...grouped.values()].sort((a, b) => b.count - a.count).slice(0, MAX_WRONG_KEYS);
  }

  private hand(hand: string): HandMistakes | undefined {
    const name = HANDS[hand];
    if (!name) return undefined;
    let counters = this.hands.get(name);
    if (!counters) {
      counters = { expected: 0, hit: 0, late: 0 };
      this.hands.set(name, counters);
    }
    return counters;
  }
}
