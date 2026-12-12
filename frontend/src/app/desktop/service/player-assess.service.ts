import { Injectable, OnDestroy } from "@angular/core";
import { Note } from "@tonejs/midi/dist/Note";
import { MidiStateEvent } from "../../shared/model/webmidi";
import { CursorService } from "./cursor.service";
import { TakeMistakeLog, TakeMistakes } from "./take-mistakes";


/**
 * The one timing tolerance of the assessment, in seconds: in play-along, a key pressed within ±GOOD_RANGE of a
 * score note's due time hits it (otherwise it is a wrong note, and the note is missed once its window closes); in
 * wait mode, an onset completed more than GOOD_RANGE after it was due is late (playback had to wait).
 */
export const GOOD_RANGE = 250 / 1000

/** Wait mode: how many keys played early are remembered; a new one takes the place of the oldest. */
const EARLY_SLOTS = 8;

/**
 * Wait mode: how many onsets a key played early may be, at most, ahead of the score (a student playing a passage
 * faster than the slowed-down tempo). After that many onsets without its pitch, it is wrong. A key played while
 * the score waits may only be the next onset: the student is not ahead then, and a slip is shown sooner.
 */
const EARLY_ONSETS = 4;

/** A key played early that no onset took when a loop pass ended (see carryEarlyKeys()). */
export interface CarriedEarlyKey {
  midi: number;
  token: number;
  measure: number | undefined;
}

/** A key that matched no note due, maybe the next onset played early. */
interface EarlyKey {
  midi: number;
  /** The onset count (earlyOnsets) when it was played: it may be one of the next `reach` onsets. */
  onsets: number;
  /** EARLY_ONSETS, or 1 when it was played while the score waited. */
  reach: number;
  /** Names it to the early listener (see setEarlyListener()). */
  token: number;
  measure: number | undefined;
}

/** How a note of the take went, shown on the score when the pass ends (see timings()). */
export type NoteTiming = 'late' | 'missed';

export interface NoteKey {
  hand: string;
  midi: number;
}

export interface LiveStatus {
  shouldPause: boolean;
  expectations: Map<number, Set<NoteKey>>;
  bad: number | null;
  /**
   * Wait mode: the token of the last wrong note, while it may still be the next onset played early (see
   * setEarlyListener()).
   */
  badToken: number | null;
  /** Notes expected so far. */
  total: number;
  badCount: number;
  late: number;
}

/** What a take is assessed on. Notes are those of the hand(s) the player waits for. */
export interface AssessCounters {
  /** Notes the user was expected to play. */
  expected: number;
  /** Expected notes that were played. */
  hit: number;
  /** Notes played that were not expected (a note played early and matched afterwards is not wrong). */
  wrong: number;
  /** Expected note or chord onsets. */
  onsets: number;
  /**
   * Expected notes played late (orange on the score): those of the onsets completed more than GOOD_RANGE after
   * they were due, which playback had to wait for. A subset of the hit notes.
   */
  waits: number;
}

export interface MeasureCounters extends AssessCounters {
  /** 1-based measure as printed in the score (see PlayerAssessService.measureOf()); MIDI bars before #536's follow-up. */
  measure: number;
}

/** Immutable copy of the counters of the current take. */
export interface AssessSnapshot extends AssessCounters {
  measures: MeasureCounters[];
  /** Keys the user pressed during the take, right or wrong (not sent: it decides whether the take is assessed). */
  played: number;
}

/** A score note due at a transport time, in play-along mode: the user may play it within ±GOOD_RANGE. */
interface TimedExpectation {
  /** Transport seconds, count-in included. */
  time: number;
  note: Note;
  midi: number;
  hand: string;
  measure: number | undefined;
  hit: boolean;
  /** Counted as expected: when played, or once its window closed unplayed (missed). */
  counted: boolean;
}


const emptyCounters = (): AssessCounters => ({ expected: 0, hit: 0, wrong: 0, onsets: 0, waits: 0 });

/**
 * Service responsible for user input assessment
 */
@Injectable({
  providedIn: 'root'
})
export class PlayerAssessService implements OnDestroy {

  private cachedOldestKey: number | null = null;

  // Counters of the current take (see snapshot()). Kept beside liveStatus, which drives playback.
  private counters: AssessCounters = emptyCounters();
  private measureCounters = new Map<number, AssessCounters>();
  /** Measure of each pending expectation. */
  private measureOfKey = new WeakMap<NoteKey, number>();
  /** Wait mode: keys that matched no note due, oldest first; the first earlyCount slots are in use. */
  private readonly early: EarlyKey[] = Array.from({ length: EARLY_SLOTS }, () => ({ midi: 0, onsets: 0, reach: 0, token: 0, measure: undefined }));
  private earlyCount = 0;
  private lastEarlyToken = 0;
  /** The onset the early keys were last offered to (its noteTimeStart), and how many were offered so far. */
  private earlyOnset = -Infinity;
  private earlyOnsets = 0;
  private earlyListener: (token: number, matched: boolean) => void = () => undefined;
  /** When each pending onset became due (ms), by its expectation time. */
  private onsetDueAt = new Map<number, { at: number; measure: number | undefined }>();
  private countedOnsets = new Set<number>();
  private lastMeasure: number | undefined;
  private played = 0;
  /** Wait mode: the notes of each pending onset, and those of the onsets the score had to wait for. */
  private onsetNotes = new Map<number, Note[]>();
  /** The hand of each note of onsetNotes, in the same order. */
  private onsetHands = new Map<number, string[]>();
  private lateNotes: Note[] = [];
  /** What went wrong in the take, for the coach (see mistakes()). */
  private readonly mistakeLog = new TakeMistakeLog();

  // Play-along assessment (expectTimed / playTimed): score notes by due time, matched with key presses
  private timed: TimedExpectation[] = [];
  /** expectTimed() appends; the array is sorted by time before the next lookup. */
  private timedSorted = true;
  /** Every expectation before this index has had its window closed and was counted. */
  private settledIndex = 0;
  private countedTimedOnsets = new Set<number>();
  /** Transport seconds, as the synth sounds the notes (Tone's lookahead included). */
  private clock: () => number = () => 0;

  constructor(
    private cursorService: CursorService,
  ) {
  }


  liveStatus: LiveStatus = {
    shouldPause: false,
    expectations: new Map<number, Set<NoteKey>>(),
    bad: null,
    badToken: null,
    total: 0,
    badCount: 0,
    late: 0,
  };

  reset() {
    this.liveStatus = {
      shouldPause: false,
      expectations: new Map<number, Set<NoteKey>>(),
      bad: null,
      badToken: null,
      total: 0,
      badCount: 0,
      late: 0,
    }
    this.cachedOldestKey = null;
    this.counters = emptyCounters();
    this.measureCounters.clear();
    this.measureOfKey = new WeakMap<NoteKey, number>();
    this.earlyCount = 0;
    this.earlyOnset = -Infinity;
    this.earlyOnsets = 0;
    this.onsetDueAt.clear();
    this.countedOnsets.clear();
    this.lastMeasure = undefined;
    this.played = 0;
    this.onsetNotes.clear();
    this.onsetHands.clear();
    this.lateNotes = [];
    this.mistakeLog.reset();
    this.timed = [];
    this.timedSorted = true;
    this.settledIndex = 0;
    this.countedTimedOnsets.clear();
  }

  /**
   * Wait mode: `listener` learns how each wrong note of a token (LiveStatus.badToken) turned out: matched, it was
   * the next onset played early (no longer wrong); not matched, that onset came without it, or a newer key took
   * its slot. Keys still kept when the pass ends are not told: the caller judges them then.
   */
  setEarlyListener(listener: (token: number, matched: boolean) => void): void {
    this.earlyListener = listener;
  }

  /** Where playTimed() and the closing of windows read the time. */
  setClock(clock: () => number): void {
    this.clock = clock;
  }

  /** Play-along mode: the score note `note` is due at transport `time` (seconds, count-in included). */
  expectTimed(time: number, note: Note, hand: string): void {
    const last = this.timed[this.timed.length - 1];
    if (last && time < last.time) {
      this.timedSorted = false; // the second hand is scheduled after the first
    }
    this.timed.push({ time, note, midi: note.midi, hand, measure: this.measureOf(note), hit: false, counted: false });
  }

  /**
   * Playback (re)starts at transport `from`: Play after Pause resumes where the transport stopped, while every
   * note of the range was scheduled again. Notes the user never got to play are dropped, not counted as missed.
   */
  beginTimed(from: number): void {
    this.sortTimed();
    const first = this.lowerBound(from - GOOD_RANGE);
    if (first > 0) {
      this.timed.splice(0, first);
      this.settledIndex = Math.max(0, this.settledIndex - first);
    }
  }

  /** The take reached the end of its range: every note still unplayed is missed, open window or not. */
  endTimed(): void {
    this.sortTimed();
    for (; this.settledIndex < this.timed.length; this.settledIndex++) {
      const expectation = this.timed[this.settledIndex];
      if (!expectation.counted) {
        this.countTimed(expectation);
      }
    }
  }

  /**
   * Play-along mode: the user pressed `pitch` at transport `now`. It hits the closest unplayed score note of that
   * pitch due within ±GOOD_RANGE; otherwise it is a wrong note.
   */
  playTimed(now: number, pitch: number): { bad: boolean } {
    this.settleTimed();
    this.played += 1;
    let best: TimedExpectation | undefined;
    for (let i = this.lowerBound(now - GOOD_RANGE); i < this.timed.length && this.timed[i].time <= now + GOOD_RANGE; i++) {
      const candidate = this.timed[i];
      if (!candidate.hit && candidate.midi === pitch
        && (!best || Math.abs(candidate.time - now) < Math.abs(best.time - now))) {
        best = candidate;
      }
    }
    if (best) {
      if (!best.counted) {
        this.countTimed(best);
      }
      best.hit = true;
      this.count('hit', best.measure, 1);
      this.mistakeLog.hit(best.hand, Math.round((now - best.time) * 1000));
      return { bad: false };
    }
    this.count('wrong', this.nearestTimedMeasure(now) ?? this.lastMeasure, 1);
    this.mistakeLog.wrongKey(pitch, this.timedDueAround(now));
    return { bad: true };
  }

  /** Counts as expected (missed so far) every note whose window has closed. */
  private settleTimed(): void {
    this.sortTimed();
    const now = this.clock();
    for (; this.settledIndex < this.timed.length && this.timed[this.settledIndex].time + GOOD_RANGE < now; this.settledIndex++) {
      const expectation = this.timed[this.settledIndex];
      if (!expectation.counted) {
        this.countTimed(expectation);
      }
    }
  }

  private countTimed(expectation: TimedExpectation): void {
    expectation.counted = true;
    this.mistakeLog.expected(expectation.hand);
    if (expectation.measure !== undefined) {
      this.lastMeasure = expectation.measure;
    }
    this.count('expected', expectation.measure, 1);
    if (!this.countedTimedOnsets.has(expectation.time)) {
      this.countedTimedOnsets.add(expectation.time);
      this.count('onsets', expectation.measure, 1);
    }
  }

  private sortTimed(): void {
    if (!this.timedSorted) {
      this.timed.sort((a, b) => a.time - b.time);
      this.timedSorted = true;
      this.settledIndex = 0; // the counted flags keep the walk from counting twice
    }
  }

  /** Index of the first expectation due at `time` or later (binary search). */
  private lowerBound(time: number): number {
    let lo = 0;
    let hi = this.timed.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.timed[mid].time < time) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /** Measure of the score note due nearest to `time`. */
  /** Play-along: the pitches of the score notes due within ±GOOD_RANGE of `time`. */
  private timedDueAround(time: number): number[] {
    const due: number[] = [];
    for (let i = this.lowerBound(time - GOOD_RANGE); i < this.timed.length && this.timed[i].time <= time + GOOD_RANGE; i++) {
      due.push(this.timed[i].midi);
    }
    return due;
  }

  private nearestTimedMeasure(time: number): number | undefined {
    const next = this.lowerBound(time);
    const after = this.timed[next];
    const before = this.timed[next - 1];
    const nearest = !before ? after : !after ? before : (after.time - time < time - before.time ? after : before);
    return nearest?.measure;
  }

  learnExpectation(noteTimeStart: number, noteTimeEnd: number, note: Note, hand: string): LiveStatus {
    let setAt = this.liveStatus.expectations.get(noteTimeStart);
    if (!setAt) {
      setAt = new Set<NoteKey>();
      this.liveStatus.expectations.set(noteTimeStart, setAt);
      this.cachedOldestKey = null; // invalidate cache when expectations change
    }
    
    let keyExists = false;
    for (const key of setAt) {
      keyExists ||= key.hand === hand && key.midi === note.midi;
    }

    if (!keyExists && this.cursorService.midiTicksToOsmdCursorIndex.get(note.ticks) != null) {
      const noteKey: NoteKey = { hand, midi: note.midi };
      setAt.add(noteKey);
      this.countExpected(noteTimeStart, noteKey, note);
      this.offerEarly(noteTimeStart, note.midi);
    } else {
      if (setAt.size === 0) {
        this.liveStatus.expectations.delete(noteTimeStart);
        this.cachedOldestKey = null; // invalidate cache
      }
    }
    this.checkShouldPause();
    return this.liveStatus;
  }

  getExpectation(): LiveStatus {
    this.checkShouldPause();
    return this.liveStatus;
  }

  getNewActual(audioTime: number, midiEvent: MidiStateEvent): LiveStatus | null {
    this.played += 1;
    this.liveStatus.bad = null;
    this.liveStatus.badToken = null;
    const due = this.duePitches();
    if (!this.maybeRemovePitchFromExpectations(midiEvent.note)) {
      this.liveStatus.bad = midiEvent.note;
      this.liveStatus.badCount += 1;
      const wrongMeasure = this.pendingMeasure();
      this.count('wrong', wrongMeasure, 1);
      this.liveStatus.badToken = this.rememberEarly(midiEvent.note, wrongMeasure);
      this.mistakeLog.wrongKey(midiEvent.note, due, this.liveStatus.badToken);
    }
    this.checkShouldPause();
    return this.liveStatus;
  }

  /**
   * The notes of the take missed once their window closed (play-along); in wait mode, the notes of the onsets the
   * score had to wait for, as late. When no note at all was hit (the user just listened), nothing is reported as
   * missed: a score painted all gray says nothing.
   */
  timings(): { note: Note; timing: NoteTiming }[] {
    const timings = this.lateNotes.map((note) => ({ note, timing: 'late' as NoteTiming }));
    const anyHit = this.timed.some((expectation) => expectation.hit);
    for (const expectation of this.timed) {
      if (!expectation.hit && expectation.counted && anyHit) {
        timings.push({ note: expectation.note, timing: 'missed' });
      }
    }
    return timings;
  }

  /**
   * 1-based measure of a score note as printed in the score: the measure of the cursor step its onset was mapped
   * to, as the slider, configure_practice and get_passage count them. The MIDI's own bars were counted before,
   * with the repeats played out and the pickups and endings as bars of their own: on a score with repeats, the
   * weak measures of a session were not the measures of the score (#536). Undefined for a note the cursor does
   * not show (it counts in the totals only).
   */
  private measureOf(note: Note): number | undefined {
    const link = this.cursorService.midiTicksToOsmdCursorIndex.get(note.ticks);
    return link ? link.osmdMeasure + 1 : undefined;
  }

  /** What went wrong in the current take: per hand, the wrong keys, early or late (see TakeMistakes). */
  mistakes(): TakeMistakes {
    this.settleTimed();
    return this.mistakeLog.summary();
  }

  /** Wait mode: the pitches of the oldest onset still due. */
  private duePitches(): number[] {
    if (this.liveStatus.expectations.size === 0) return [];
    const oldest = Math.min(...this.liveStatus.expectations.keys());
    return Array.from(this.liveStatus.expectations.get(oldest) ?? [], (key) => key.midi);
  }

  /** The counters of the current take: everything since the last reset(). */
  snapshot(): AssessSnapshot {
    this.settleTimed();
    const measures = Array.from(this.measureCounters.entries())
      .sort(([a], [b]) => a - b)
      .map(([measure, counters]) => ({ measure, ...counters }));
    return { ...this.counters, measures, played: this.played };
  }

  /** Wall clock in milliseconds; a method so that specs can drive time. */
  protected now(): number {
    return Date.now();
  }

  private count(counter: keyof AssessCounters, measure: number | undefined, delta: number): void {
    this.counters[counter] = Math.max(0, this.counters[counter] + delta);
    if (measure === undefined) {
      return;
    }
    let counters = this.measureCounters.get(measure);
    if (!counters) {
      counters = emptyCounters();
      this.measureCounters.set(measure, counters);
    }
    counters[counter] = Math.max(0, counters[counter] + delta);
  }

  private countExpected(noteTimeStart: number, noteKey: NoteKey, note: Note): void {
    const measure = this.measureOf(note);
    if (measure !== undefined) {
      this.measureOfKey.set(noteKey, measure);
      this.lastMeasure = measure;
    }
    this.liveStatus.total += 1;
    this.count('expected', measure, 1);
    this.mistakeLog.expected(noteKey.hand);
    const onset = this.onsetNotes.get(noteTimeStart);
    if (onset) {
      onset.push(note);
      this.onsetHands.get(noteTimeStart)?.push(noteKey.hand);
    } else {
      this.onsetNotes.set(noteTimeStart, [note]);
      this.onsetHands.set(noteTimeStart, [noteKey.hand]);
    }
    if (!this.countedOnsets.has(noteTimeStart)) {
      this.countedOnsets.add(noteTimeStart);
      this.onsetDueAt.set(noteTimeStart, { at: this.now(), measure });
      this.count('onsets', measure, 1);
    }
  }

  /** An onset has all its notes: they are late (waits) if that took longer than GOOD_RANGE. */
  private onsetCompleted(noteTimeStart: number): void {
    const due = this.onsetDueAt.get(noteTimeStart);
    if (!due) {
      return;
    }
    this.onsetDueAt.delete(noteTimeStart);
    const notes = this.onsetNotes.get(noteTimeStart) ?? [];
    const hands = this.onsetHands.get(noteTimeStart) ?? [];
    this.onsetNotes.delete(noteTimeStart);
    this.onsetHands.delete(noteTimeStart);
    if (this.now() - due.at > GOOD_RANGE * 1000) {
      this.count('waits', due.measure, notes.length);
      this.lateNotes.push(...notes);
      this.mistakeLog.late(hands);
    }
  }

  /** Measure a wrong note belongs to: the one being waited for, else the last one played. */
  private pendingMeasure(): number | undefined {
    for (const due of this.onsetDueAt.values()) {
      if (due.measure !== undefined) {
        return due.measure;
      }
    }
    return this.lastMeasure;
  }


  maybeRemovePitchFromExpectations(pitch: number): boolean {
    // Use cached oldest key or compute it
    if (this.cachedOldestKey === null && this.liveStatus.expectations.size > 0) {
      this.cachedOldestKey = Math.min(...Array.from(this.liveStatus.expectations.keys()));
    }
    
    if (this.cachedOldestKey === null) return false;

    const oldestValue = this.liveStatus.expectations.get(this.cachedOldestKey);
    if (!oldestValue) return false;

    let foundKey: NoteKey | null = null;
    for (const noteKey of oldestValue) {
      if (noteKey.midi === pitch) {
        foundKey = noteKey;
        break;
      }
    }

    if (foundKey) {
      oldestValue.delete(foundKey);
      this.count('hit', this.measureOfKey.get(foundKey), 1);
      this.mistakeLog.hit(foundKey.hand);
      if (oldestValue.size === 0) {
        this.liveStatus.expectations.delete(this.cachedOldestKey);
        this.onsetCompleted(this.cachedOldestKey);
        this.cachedOldestKey = null; // invalidate cache
      }
      return true;
    }
    return false;
  }

  /** Wait mode: a key that matched no note due is kept, in case it is the next onset played early. */
  private rememberEarly(midi: number, measure: number | undefined): number {
    if (this.earlyCount === EARLY_SLOTS) {
      this.earlyListener(this.early[0].token, false);
      this.removeEarly(0);
    }
    const slot = this.early[this.earlyCount++];
    slot.midi = midi;
    slot.onsets = this.earlyOnsets;
    slot.reach = this.liveStatus.expectations.size > 0 ? 1 : EARLY_ONSETS;
    slot.token = ++this.lastEarlyToken;
    slot.measure = measure;
    return slot.token;
  }

  /**
   * Wait mode: a note of the onset due at `onset` was just expected. The oldest key played early on that pitch
   * plays it, however long ago. The keys offered to their `reach` of onsets already had their chance: they are wrong.
   */
  private offerEarly(onset: number, midi: number): void {
    if (onset !== this.earlyOnset) {
      let kept = 0;
      for (let i = 0; i < this.earlyCount; i++) {
        const key = this.early[i];
        if (this.earlyOnsets - key.onsets >= key.reach) {
          this.earlyListener(key.token, false);
        } else {
          this.early[i] = this.early[kept];
          this.early[kept++] = key;
        }
      }
      this.earlyCount = kept;
      this.earlyOnset = onset;
      this.earlyOnsets++;
    }
    for (let i = 0; i < this.earlyCount; i++) {
      const key = this.early[i];
      if (key.midi === midi && this.maybeRemovePitchFromExpectations(midi)) {
        // Played ahead of the score, not wrong: take back the wrong note counted when it was played
        this.count('wrong', key.measure, -1);
        this.mistakeLog.retract(key.token);
        this.mistakeLog.playedEarly();
        this.removeEarly(i);
        this.earlyListener(key.token, true);
        return;
      }
    }
  }

  /**
   * A loop pass ends: the keys played early that no onset took yet leave it, not counted wrong in its take. In a
   * loop they may be the first onset of the next pass, as through a repeat (see restoreEarlyKeys()).
   */
  carryEarlyKeys(): CarriedEarlyKey[] {
    const keys = this.early.slice(0, this.earlyCount).map(({ midi, token, measure }) => ({ midi, token, measure }));
    for (const key of keys) {
      this.count('wrong', key.measure, -1);
      this.mistakeLog.retract(key.token);
    }
    this.earlyCount = 0;
    return keys;
  }

  /**
   * The next pass of the loop started (after reset()): the keys carried are wrong in its take until its first
   * onset takes them; the early listener is told how each turned out, under its token.
   */
  restoreEarlyKeys(keys: CarriedEarlyKey[]): void {
    for (const key of keys.slice(-EARLY_SLOTS)) {
      const slot = this.early[this.earlyCount++];
      slot.midi = key.midi;
      slot.onsets = this.earlyOnsets;
      slot.reach = 1;
      slot.token = key.token;
      slot.measure = key.measure;
      this.count('wrong', key.measure, 1);
      this.mistakeLog.wrongKey(key.midi, [], key.token);
    }
  }

  /** Frees slot `index`, keeping the others in order (the freed object is reused at the end). */
  private removeEarly(index: number): void {
    const freed = this.early[index];
    for (let i = index + 1; i < this.earlyCount; i++) {
      this.early[i - 1] = this.early[i];
    }
    this.early[--this.earlyCount] = freed;
  }

  checkShouldPause() {
    const previousShouldPause = this.liveStatus.shouldPause;
    this.liveStatus.shouldPause = this.liveStatus.expectations.size > 0;
    if (!previousShouldPause && this.liveStatus.shouldPause) {
      this.liveStatus.late += 1;
    }
  }

  ngOnDestroy(): void {
    // Clear all Maps and Sets to release references
    this.liveStatus.expectations.clear();
    this.earlyCount = 0;
    this.cachedOldestKey = null;
    this.measureCounters.clear();
    this.timed = [];
    this.onsetDueAt.clear();
    this.countedOnsets.clear();
  }

}
