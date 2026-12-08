import { TestBed } from '@angular/core/testing';
import type { Note } from '@tonejs/midi/dist/Note';
import type { MidiStateEvent } from '../../shared/model/webmidi';
import { CursorService } from './cursor.service';
import { GOOD_RANGE, PlayerAssessService } from './player-assess.service';

/**
 * The assessment compares what the score expects (learnExpectation, fed by the player as notes become due)
 * with what the user plays (getNewActual, fed by MIDI input). While a due note is unplayed, playback waits.
 */
describe('PlayerAssessService', () => {
  let assess: PlayerAssessService;
  let cursor: { midiTicksToOsmdCursorIndex: Map<number, { osmdIndex: number; osmdMeasure: number }> };
  /** The cursor knows `ticks`: 480 ticks per measure in these fixtures, as the score's mapping places them. */
  const known = (ticks: number) => {
    if (!cursor.midiTicksToOsmdCursorIndex.has(ticks)) {
      cursor.midiTicksToOsmdCursorIndex.set(ticks, { osmdIndex: ticks / 480, osmdMeasure: Math.floor(ticks / 480) });
    }
    return ticks;
  };

  /** A score note at `ticks` (only notes the cursor knows can be expected). */
  const note = (midi: number, ticks = 0) => ({ midi, ticks }) as Note;
  const played = (midi: number, time = 0) => ({ note: midi, time, type: 'down' }) as unknown as MidiStateEvent;

  beforeEach(() => {
    cursor = { midiTicksToOsmdCursorIndex: new Map() };
    [0, 480, 960].forEach(known);
    TestBed.configureTestingModule({ providers: [{ provide: CursorService, useValue: cursor }] });
    assess = TestBed.inject(PlayerAssessService);
    assess.reset();
  });

  describe('expectations', () => {
    it('waits for a due note, and counts the wait as late once', () => {
      const status = assess.learnExpectation(1, 1.5, note(60), 'rh');
      expect(status.shouldPause).toBe(true);
      expect(status.late).toBe(1);
      expect([...status.expectations.get(1)!]).toEqual([{ hand: 'rh', midi: 60 }]);

      assess.learnExpectation(1, 1.5, note(64), 'rh'); // still waiting: not a new wait
      expect(assess.getExpectation().late).toBe(1);
    });

    it('does not expect the same note of the same hand twice', () => {
      assess.learnExpectation(1, 2, note(60), 'rh');
      assess.learnExpectation(1, 2, note(60), 'rh');
      assess.learnExpectation(1, 2, note(60), 'lh'); // other hand: a different expectation
      expect(assess.liveStatus.expectations.get(1)!.size).toBe(2);
    });

    it('ignores notes the cursor cannot show', () => {
      const status = assess.learnExpectation(1, 2, note(60, 123), 'rh');
      expect(status.expectations.size).toBe(0);
      expect(status.shouldPause).toBe(false);
    });
  });

  describe('playing', () => {
    it('a right note satisfies the expectation and resumes playback', () => {
      assess.learnExpectation(1, 2, note(60), 'rh');
      const status = assess.getNewActual(1, played(60))!;
      expect(status.bad).toBeNull();
      expect(status.shouldPause).toBe(false);
      expect(status.badCount).toBe(0);
    });

    it('a chord needs all its notes', () => {
      assess.learnExpectation(1, 2, note(60), 'rh');
      assess.learnExpectation(1, 2, note(64), 'rh');
      expect(assess.getNewActual(1, played(60))!.shouldPause).toBe(true);
      expect(assess.getNewActual(1, played(64))!.shouldPause).toBe(false);
    });

    it('the oldest due notes must be played first', () => {
      assess.learnExpectation(1, 2, note(60), 'rh');
      assess.learnExpectation(2, 3, note(62, 480), 'rh');
      const status = assess.getNewActual(2, played(62))!; // the later note first: wrong
      expect(status.bad).toBe(62);
      expect(status.expectations.size).toBe(2);

      assess.getNewActual(2, played(60));
      assess.getNewActual(2, played(62));
      expect(assess.getExpectation().shouldPause).toBe(false);
    });

    it('a wrong note is counted, reported, and kept as an early note', () => {
      assess.learnExpectation(1, 2, note(60), 'rh');
      const status = assess.getNewActual(1.2, played(61, 1.2))!;
      expect(status.bad).toBe(61);
      expect(status.badCount).toBe(1);
      expect(status.shouldPause).toBe(true);
      expect(status.badToken).not.toBeNull(); // kept: it may be the next onset played early

      assess.getNewActual(1.3, played(60, 1.3));
      expect(assess.liveStatus.bad).toBeNull(); // cleared by the next note
    });

    describe('keys played early', () => {
      let told: [number, boolean][];

      beforeEach(() => {
        told = [];
        assess.setEarlyListener((token, matched) => told.push([token, matched]));
      });

      it('a key played early counts once its note becomes due, and is told matched', () => {
        const { badToken } = assess.getNewActual(0, played(60))!; // nothing expected yet
        const status = assess.learnExpectation(1, 2, note(60), 'rh');
        expect(status.shouldPause).toBe(false);
        expect(told).toEqual([[badToken, true]]);
      });

      it('plays a note of the next onset pressed while the current one is waited for', () => {
        assess.learnExpectation(1, 2, note(60), 'rh');
        assess.getNewActual(0, played(62)); // the next note, before the current one
        assess.getNewActual(0, played(60));
        expect(assess.learnExpectation(5, 6, note(62, 480), 'rh').shouldPause).toBe(false); // however far
      });

      it('plays notes several onsets ahead, in the order played', () => {
        assess.learnExpectation(1, 2, note(60), 'rh');
        for (const midi of [60, 62, 64, 65]) {
          assess.getNewActual(0, played(midi)); // the waited note, then the next three: faster than the tempo
        }
        expect(assess.learnExpectation(2, 3, note(62, 480), 'rh').shouldPause).toBe(false);
        expect(assess.learnExpectation(3, 4, note(64, 960), 'rh').shouldPause).toBe(false);
        expect(assess.learnExpectation(4, 5, note(65, 0), 'rh').shouldPause).toBe(false);
        expect(assess.snapshot().wrong).toBe(0);
      });

      it('in a loop, a key no onset took leaves the pass, and the first onset of the next one may take it', () => {
        assess.learnExpectation(1, 2, note(60), 'rh');
        assess.getNewActual(0, played(60));
        const { badToken } = assess.getNewActual(0, played(60))!; // after the last onset: the next pass's first
        expect(assess.snapshot().wrong).toBe(1);
        const carried = assess.carryEarlyKeys();
        expect(carried).toEqual([{ midi: 60, token: badToken, measure: 1 }]);
        expect(assess.snapshot().wrong).toBe(0); // not wrong in the pass that ends
        assess.reset();
        assess.restoreEarlyKeys(carried);
        expect(assess.learnExpectation(1, 2, note(60), 'rh').shouldPause).toBe(false); // played already
        expect(told).toEqual([[badToken, true]]);
        expect(assess.snapshot().wrong).toBe(0);
      });

      it('a key carried to the next pass is wrong when its first onset comes without it', () => {
        const { badToken } = assess.getNewActual(0, played(62))!;
        const carried = assess.carryEarlyKeys();
        assess.reset();
        assess.restoreEarlyKeys(carried);
        expect(assess.snapshot().wrong).toBe(1); // wrong in the new pass until an onset takes it
        assess.learnExpectation(1, 2, note(60), 'rh');
        assess.getNewActual(0, played(60));
        expect(told).toEqual([]);
        assess.learnExpectation(2, 3, note(62, 480), 'rh'); // only the first onset could have taken it
        expect(told).toEqual([[badToken, false]]);
      });

      it('a key is wrong once EARLY_ONSETS onsets came without its pitch', () => {
        const { badToken } = assess.getNewActual(0, played(70))!;
        [60, 62, 64].forEach((midi, i) => {
          assess.learnExpectation(i + 1, i + 2, note(midi), 'rh');
          assess.getNewActual(0, played(midi));
        });
        expect(told).toEqual([]); // offered to each note of the next onsets
        assess.learnExpectation(4, 5, note(65, 480), 'rh');
        expect(told).toEqual([]); // the fourth
        assess.learnExpectation(5, 6, note(67, 960), 'rh');
        expect(told).toEqual([[badToken, false]]);
      });

      it('a key pressed while the score waits is only for the next onset', () => {
        assess.learnExpectation(1, 2, note(60), 'rh');
        const { badToken } = assess.getNewActual(0, played(70))!; // a slip during the wait
        assess.getNewActual(0, played(60));
        assess.learnExpectation(2, 3, note(62, 480), 'rh');
        expect(told).toEqual([]);
        assess.learnExpectation(3, 4, note(70, 960), 'rh');
        expect(told).toEqual([[badToken, false]]); // not taken for a later note of its pitch
        expect(assess.getExpectation().shouldPause).toBe(true);
      });

      it('a key pressed twice is played once: the other press stays wrong', () => {
        const first = assess.getNewActual(0, played(61))!.badToken;
        const second = assess.getNewActual(0, played(61))!.badToken;
        assess.learnExpectation(1, 2, note(61), 'rh');
        expect(told).toEqual([[first, true]]);
        expect(assess.snapshot().wrong).toBe(1); // until a fourth onset comes without it
        expect(told).not.toContainEqual([second, true]);
      });

      it('remembers a bounded number of keys: a new one takes the place of the oldest', () => {
        const tokens = Array.from({ length: 9 }, (_, i) => assess.getNewActual(0, played(70 + i))!.badToken);
        expect(told).toEqual([[tokens[0], false]]);
      });
    });
  });

  describe('play-along (timed expectations)', () => {
    let transport: number;
    /** A score note in the 1-based `measure` (its measure comes from the cursor's mapping of its ticks). */
    const at = (midi: number, measure = 1) => ({ midi, ticks: known((measure - 1) * 480) }) as Note;

    beforeEach(() => {
      transport = 0;
      assess.setClock(() => transport);
    });

    it('a right pitch within ±GOOD_RANGE is a hit, early or late, and not shown on the score', () => {
      assess.expectTimed(2, at(60), 'rh');
      assess.expectTimed(3, at(62), 'rh');
      expect(assess.playTimed(2 - GOOD_RANGE + 0.01, 60)).toEqual({ bad: false });
      expect(assess.playTimed(3 + GOOD_RANGE - 0.01, 62)).toEqual({ bad: false });
      expect(assess.snapshot()).toMatchObject({ expected: 2, hit: 2, wrong: 0, onsets: 2, waits: 0, played: 2 });
      expect(assess.timings()).toEqual([]);
    });

    it('the right pitch outside the window, or a pitch not in the score, is wrong', () => {
      assess.expectTimed(2, at(60, 1), 'rh');
      assess.expectTimed(5, at(64, 3), 'rh');
      expect(assess.playTimed(2 + GOOD_RANGE + 0.01, 60)).toEqual({ bad: true });
      expect(assess.playTimed(5, 61)).toEqual({ bad: true });
      const snapshot = assess.snapshot();
      expect(snapshot).toMatchObject({ hit: 0, wrong: 2, played: 2 });
      // Each wrong note goes to the measure of the score note due nearest to it
      expect(snapshot.measures.map(({ measure, wrong }) => ({ measure, wrong }))).toEqual([
        { measure: 1, wrong: 1 }, { measure: 3, wrong: 1 },
      ]);
    });

    it('a key press matches the closest unplayed note of its pitch, and a second press the next one', () => {
      const second = 1 + GOOD_RANGE; // both within reach of a press between them
      assess.expectTimed(1, at(60), 'rh');
      assess.expectTimed(second, at(60), 'rh');
      const press = 1 + GOOD_RANGE * 0.75; // closer to the second
      expect(assess.playTimed(press, 60)).toEqual({ bad: false }); // the one due second
      expect(assess.playTimed(press, 60)).toEqual({ bad: false }); // then the one due at 1
      expect(assess.playTimed(press, 60)).toEqual({ bad: true }); // none left
      expect(assess.snapshot()).toMatchObject({ expected: 2, hit: 2, wrong: 1 });
    });

    it('a note not played within ±GOOD_RANGE is shown missed', () => {
      const inTime = at(64), missed = at(65);
      assess.expectTimed(4, inTime, 'rh');
      assess.expectTimed(5, missed, 'rh');
      expect(assess.playTimed(4 + GOOD_RANGE - 0.01, 64)).toEqual({ bad: false });
      assess.endTimed();
      expect(assess.snapshot()).toMatchObject({ expected: 2, hit: 1, wrong: 0, waits: 0 });
      expect(assess.timings()).toEqual([{ note: missed, timing: 'missed' }]);
    });

    it('reports no missed note when none was hit (the user just listened), the counters still count them', () => {
      assess.expectTimed(1, at(60), 'rh');
      assess.expectTimed(2, at(62), 'rh');
      assess.playTimed(1, 61); // a wrong key does not make it a played take
      assess.endTimed();
      expect(assess.snapshot()).toMatchObject({ expected: 2, hit: 0, wrong: 1 });
      expect(assess.timings()).toEqual([]);
    });

    it('counts a chord as one onset, both hands included', () => {
      assess.expectTimed(1, at(60), 'rh');
      assess.expectTimed(1, at(48), 'lh');
      assess.playTimed(1, 60);
      assess.playTimed(1, 48);
      expect(assess.snapshot()).toMatchObject({ expected: 2, hit: 2, onsets: 1 });
    });

    it('an unplayed note is missed once its window has closed, in a snapshot taken mid-take', () => {
      assess.expectTimed(1, at(60), 'rh');
      assess.expectTimed(4, at(62), 'rh');
      transport = 1 + GOOD_RANGE - 0.01;
      expect(assess.snapshot()).toMatchObject({ expected: 0, hit: 0 }); // still playable
      transport = 1 + GOOD_RANGE + 0.01;
      expect(assess.snapshot()).toMatchObject({ expected: 1, hit: 0, onsets: 1 });
      expect(assess.snapshot()).toMatchObject({ expected: 1 }); // counted once
    });

    it('the end of the range misses every note still unplayed, open window or not', () => {
      assess.expectTimed(1, at(60), 'rh');
      assess.expectTimed(1 + GOOD_RANGE / 2, at(62), 'rh'); // its window still open at the end
      transport = 1 + GOOD_RANGE / 2;
      assess.playTimed(transport, 60);
      assess.endTimed();
      expect(assess.snapshot()).toMatchObject({ expected: 2, hit: 1 });
    });

    it('sorts the hands scheduled one after the other', () => {
      assess.expectTimed(1, at(72), 'rh');
      assess.expectTimed(3, at(74), 'rh');
      assess.expectTimed(2, at(48), 'lh');
      transport = 2 + GOOD_RANGE + 0.01;
      expect(assess.snapshot()).toMatchObject({ expected: 2 }); // the notes at 1 and 2, not the one at 3
    });

    it('after Pause then Play, the notes before the resume position are not counted', () => {
      assess.expectTimed(1, at(60), 'rh');
      assess.expectTimed(5, at(62), 'rh');
      assess.expectTimed(6, at(64), 'rh');
      assess.beginTimed(5); // the transport resumes at 5 s
      transport = 10;
      expect(assess.snapshot()).toMatchObject({ expected: 2, hit: 0 }); // 5 and 6 missed, 1 dropped
    });

    it('counts the keys played in both modes', () => {
      assess.expectTimed(1, at(60), 'rh');
      assess.playTimed(1, 60);
      assess.learnExpectation(2, 3, note(62), 'rh');
      assess.getNewActual(2, played(62));
      assess.getNewActual(2, played(63));
      expect(assess.snapshot().played).toBe(3);
    });

    it('reset() forgets the timed expectations', () => {
      assess.expectTimed(1, at(60), 'rh');
      assess.playTimed(1, 60);
      assess.reset();
      transport = 10;
      expect(assess.snapshot()).toMatchObject({ expected: 0, hit: 0, played: 0 });
      expect(assess.playTimed(1, 60)).toEqual({ bad: true });
    });
  });

  describe('mistakes, for the coach', () => {
    it('wait mode: a wrong key with the note due closest to it, per hand; a key played early is taken back', () => {
      assess.learnExpectation(1, 2, note(66), 'rh'); // F#4 due
      assess.getNewActual(1, played(65)); // F4: the sharp forgotten
      assess.getNewActual(1, played(66));
      const early = assess.getNewActual(1, played(67))!.badToken; // G4, before its note
      assess.learnExpectation(2, 3, note(67, 480), 'rh'); // the note comes: G4 was played early
      expect(early).not.toBeNull();
      const mistakes = assess.mistakes();
      expect(mistakes.wrongKeys).toEqual([{ played: 'F4', near: 'F#4', count: 1 }]);
      expect(mistakes.hands.right).toMatchObject({ expected: 2, hit: 2 });
      expect(mistakes.timing.early).toBe(1);
    });

    it('play-along: how far from its time each note was hit', () => {
      const at = (midi: number) => ({ midi, ticks: 0 }) as Note;
      assess.expectTimed(2, at(60), 'lh');
      assess.expectTimed(3, at(62), 'lh');
      assess.playTimed(2 + 0.1, 60); // 100 ms late
      assess.playTimed(3 + 0.02, 62);
      const mistakes = assess.mistakes();
      expect(mistakes.timing.meanOffsetMs).toBe(60);
      expect(mistakes.hands.left).toEqual({ expected: 2, hit: 2, late: 1 });
    });
  });

  it('reset() starts a fresh assessment', () => {
    assess.learnExpectation(1, 2, note(60), 'rh');
    assess.getNewActual(1, played(61, 1));
    assess.reset();
    expect(assess.liveStatus).toEqual({
      shouldPause: false, expectations: new Map(), bad: null, badToken: null, total: 0, badCount: 0, late: 0,
    });
  });

  it('releases everything when destroyed', () => {
    assess.learnExpectation(1, 2, note(60), 'rh');
    assess.getNewActual(1, played(61, 1));
    assess.ngOnDestroy();
    expect(assess.liveStatus.expectations.size).toBe(0);
  });

  describe('counters of a take (snapshot)', () => {
    let clock: number;
    /** A score note in the 1-based `measure` (480 ticks per measure in this fixture), `ticks` into it. */
    const inMeasure = (midi: number, measure: number, ticks = 0) => ({ midi, ticks: known((measure - 1) * 480 + (ticks % 480)) }) as Note;

    beforeEach(() => {
      clock = 1_000_000;
      vi.spyOn(assess as unknown as { now(): number }, 'now').mockImplementation(() => clock);
    });

    it('starts empty', () => {
      expect(assess.snapshot()).toEqual({ expected: 0, hit: 0, wrong: 0, onsets: 0, waits: 0, measures: [], played: 0 });
    });

    it('a perfect take: every expected note hit, no wrong note, no wait', () => {
      assess.learnExpectation(1, 2, inMeasure(60, 1), 'rh');
      assess.learnExpectation(1, 2, inMeasure(64, 1), 'rh'); // same onset: a chord
      assess.getNewActual(1, played(60));
      assess.getNewActual(1, played(64));
      assess.learnExpectation(2, 3, inMeasure(62, 2, 480), 'rh');
      assess.getNewActual(2, played(62));

      expect(assess.snapshot()).toEqual({
        expected: 3, hit: 3, wrong: 0, onsets: 2, waits: 0, played: 3,
        measures: [
          { measure: 1, expected: 2, hit: 2, wrong: 0, onsets: 1, waits: 0 },
          { measure: 2, expected: 1, hit: 1, wrong: 0, onsets: 1, waits: 0 },
        ],
      });
      expect(assess.liveStatus.total).toBe(3);
    });

    it('counts measures as printed in the score, not as bars of the MIDI with its repeats played out (#536)', () => {
      // The second time through a repeat: bar 40 of the MIDI, the score's measure 2
      const repeated = { midi: 60, ticks: 40 * 480, bars: 39.5 } as Note;
      cursor.midiTicksToOsmdCursorIndex.set(repeated.ticks, { osmdIndex: 7, osmdMeasure: 1 });
      assess.learnExpectation(1, 2, repeated, 'rh');
      assess.getNewActual(1, played(60));
      expect(assess.snapshot().measures.map(({ measure }) => measure)).toEqual([2]);
    });

    it('a wrong note is counted in the measure being waited for', () => {
      assess.learnExpectation(1, 2, inMeasure(60, 3), 'rh');
      assess.getNewActual(1, played(61, 1));
      assess.getNewActual(1, played(60, 1.1));

      expect(assess.snapshot()).toMatchObject({ expected: 1, hit: 1, wrong: 1 });
      expect(assess.snapshot().measures).toEqual([{ measure: 3, expected: 1, hit: 1, wrong: 1, onsets: 1, waits: 0 }]);
    });

    it('a note played ahead of the score is not wrong once it is matched', () => {
      assess.getNewActual(0.9, played(60, 0.9)); // nothing expected yet: counted wrong for now
      expect(assess.snapshot().wrong).toBe(1);

      assess.learnExpectation(1, 2, inMeasure(60, 1), 'rh');

      expect(assess.snapshot()).toMatchObject({ expected: 1, hit: 1, wrong: 0, onsets: 1, waits: 0 });
    });

    it('an onset completed after GOOD_RANGE is a wait; a quick one is not', () => {
      assess.learnExpectation(1, 2, inMeasure(60, 1), 'rh');
      clock += GOOD_RANGE * 1000 - 1;
      assess.getNewActual(1, played(60));
      assess.learnExpectation(2, 3, inMeasure(62, 2, 480), 'rh');
      clock += GOOD_RANGE * 1000 + 1;
      assess.getNewActual(2, played(62));

      expect(assess.snapshot()).toMatchObject({ onsets: 2, waits: 1 });
      expect(assess.snapshot().measures.map((m) => m.waits)).toEqual([0, 1]);
      // The notes of the onset waited for are shown late
      expect(assess.timings().map(({ note, timing }) => [note.midi, timing])).toEqual([[62, 'late']]);
    });

    it('a chord waited for counts each of its notes as a wait', () => {
      assess.learnExpectation(1, 2, inMeasure(60, 1), 'rh');
      assess.learnExpectation(1, 2, inMeasure(64, 1), 'rh');
      clock += GOOD_RANGE * 1000 + 1;
      assess.getNewActual(1, played(60));
      assess.getNewActual(1, played(64));

      expect(assess.snapshot()).toMatchObject({ expected: 2, hit: 2, onsets: 1, waits: 2 });
    });

    it('a note still awaited is expected but not hit', () => {
      assess.learnExpectation(1, 2, inMeasure(60, 1), 'rh');
      expect(assess.snapshot()).toMatchObject({ expected: 1, hit: 0, onsets: 1, waits: 0 });
    });

    it('one hand only: the other hand is never expected', () => {
      assess.learnExpectation(1, 2, inMeasure(48, 1), 'lh');
      assess.getNewActual(1, played(48));
      expect(assess.snapshot()).toMatchObject({ expected: 1, hit: 1 });
    });

    it('is a copy, and reset() starts a new take', () => {
      assess.learnExpectation(1, 2, inMeasure(60, 1), 'rh');
      const before = assess.snapshot();
      assess.getNewActual(1, played(60));
      expect(before.hit).toBe(0);

      assess.reset();
      expect(assess.snapshot()).toEqual({ expected: 0, hit: 0, wrong: 0, onsets: 0, waits: 0, measures: [], played: 0 });
    });
  });
});
