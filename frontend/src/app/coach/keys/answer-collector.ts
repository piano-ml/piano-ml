import { pitchClassName } from './key-names';

/** When an answer at the keyboard is complete (see ask_at_keyboard in docs/coach-key-questions.md). */
export type Expect = 'note' | 'chord' | 'notes' | 'any';
export type CheckMatch = 'exact' | 'pitchClass' | 'ordered';

/** Keys pressed within this many ms of the first of a group are played together. */
export const GROUP_MS = 80;
/** A chord answer is complete this long after its first key, released or not. */
export const CHORD_MS = 1500;

/** A group of keys played together, from the first key of the answer. */
export interface PlayedGroup {
  keys: number[];
  atMs: number;
  /** From the press to the release of the group's first key; null while it is still held. */
  heldMs: number | null;
}

interface OpenGroup {
  keys: number[];
  at: number;
  first: number;
  releasedAt: number | null;
}

/**
 * Collects the keys of an answer, as they are pressed and released (times in ms), and says when it is complete:
 * `note` and `any` on the first key; `chord` once the keys of the first group (with those added while it is held)
 * are all released, or CHORD_MS after it began; `notes` after `count` groups, or `silenceMs` after the last key.
 */
export class AnswerCollector {
  private readonly groups: OpenGroup[] = [];
  private readonly held = new Set<number>();
  private lastDown = -Infinity;
  private done = false;

  constructor(private readonly expect: Expect, private readonly count?: number, private readonly silenceMs = 1500) {}

  get complete(): boolean {
    return this.done;
  }

  get started(): boolean {
    return this.groups.length > 0;
  }

  /** The time of the first key, or null before any. */
  get firstKeyAt(): number | null {
    return this.groups.length ? this.groups[0].at : null;
  }

  down(midi: number, at: number): boolean {
    if (this.done) return true;
    this.held.add(midi);
    this.lastDown = at;
    const last = this.groups[this.groups.length - 1];
    const joinsChord = this.expect === 'chord' && last !== undefined && (this.held.size > 1 || at - last.at <= GROUP_MS);
    if (last && (at - last.at <= GROUP_MS || joinsChord)) {
      if (!last.keys.includes(midi)) last.keys.push(midi);
    } else {
      this.groups.push({ keys: [midi], at, first: midi, releasedAt: null });
    }
    if (this.expect === 'note' || this.expect === 'any') this.done = true;
    return this.tick(at);
  }

  up(midi: number, at: number): boolean {
    this.held.delete(midi);
    for (const group of this.groups) {
      if (group.first === midi && group.releasedAt === null) group.releasedAt = at;
    }
    if (!this.done && this.expect === 'chord' && this.groups.length > 0 && this.held.size === 0) {
      this.done = true;
    }
    return this.tick(at);
  }

  /** The time is `now`: completes an answer by its time limits. */
  tick(now: number): boolean {
    if (this.done || this.groups.length === 0) return this.done;
    const last = this.groups[this.groups.length - 1];
    if (this.expect === 'chord' && now - this.groups[0].at >= CHORD_MS) {
      this.done = true;
    } else if (this.expect === 'notes') {
      const closed = now - last.at > GROUP_MS;
      this.done = this.count !== undefined
        ? this.groups.length >= this.count && closed
        : now - this.lastDown >= this.silenceMs;
    }
    return this.done;
  }

  played(): PlayedGroup[] {
    const start = this.firstKeyAt ?? 0;
    const groups = this.expect === 'chord' ? this.groups.slice(0, 1) : this.groups;
    const limited = this.expect === 'notes' && this.count !== undefined ? groups.slice(0, this.count) : groups;
    return limited.map(group => ({
      keys: [...group.keys].sort((a, b) => a - b),
      atMs: Math.round(group.at - start),
      heldMs: group.releasedAt === null ? null : Math.round(group.releasedAt - group.at),
    }));
  }
}

/** Whether `played` answers `expected` (MIDI numbers) under `match`. */
export function checkAnswer(played: PlayedGroup[], expected: number[], match: CheckMatch): boolean {
  const keys = played.flatMap(group => group.keys);
  if (match === 'ordered') {
    return keys.length === expected.length && keys.every((key, i) => key === expected[i]);
  }
  const name = match === 'pitchClass' ? pitchClassName : (midi: number) => String(midi);
  const want = new Set(expected.map(name));
  const got = new Set(keys.map(name));
  return want.size === got.size && [...want].every(key => got.has(key));
}
