import { TakeMistakeLog, TIMING_TOLERANCE_MS } from './take-mistakes';

describe('TakeMistakeLog', () => {
  let log: TakeMistakeLog;

  beforeEach(() => {
    log = new TakeMistakeLog();
  });

  it('counts each hand apart, and leaves out a hand with nothing expected', () => {
    log.expected('rh');
    log.expected('rh');
    log.expected('lh');
    log.hit('rh');
    log.late(['lh']);
    expect(log.summary().hands).toEqual({ right: { expected: 2, hit: 1, late: 0 }, left: { expected: 1, hit: 0, late: 1 } });
    log.reset();
    log.expected('rh');
    expect(Object.keys(log.summary().hands)).toEqual(['right']);
  });

  it('groups the wrong keys by key and closest note due, the most frequent first', () => {
    for (let i = 0; i < 3; i++) log.wrongKey(65, [66, 69]); // F4 instead of F#4: the key signature
    log.wrongKey(60, [72]); // C4 for C5: an octave
    log.wrongKey(61, []); // between the notes
    expect(log.summary().wrongKeys).toEqual([
      { played: 'F4', near: 'F#4', count: 3 },
      { played: 'C4', near: 'C5', count: 1 },
      { played: 'C#4', near: null, count: 1 },
    ]);
  });

  it('takes a wrong key back when it turns out played early, and counts it early', () => {
    log.wrongKey(64, [62], 7);
    log.retract(7);
    log.playedEarly();
    const summary = log.summary();
    expect(summary.wrongKeys).toEqual([]);
    expect(summary.timing.early).toBe(1);
  });

  it('in play-along, tells early and late notes apart beyond the tolerance, with the mean offset', () => {
    log.expected('rh');
    log.expected('rh');
    log.expected('rh');
    log.hit('rh', -(TIMING_TOLERANCE_MS + 20)); // early
    log.hit('rh', TIMING_TOLERANCE_MS + 40); // late
    log.hit('rh', 10); // in time
    const { timing, hands } = log.summary();
    expect(timing).toEqual({ early: 1, late: 1, meanOffsetMs: Math.round((-80 + 100 + 10) / 3) });
    expect(hands.right!.late).toBe(1);
  });

  it('in wait mode, has no mean offset', () => {
    log.expected('lh');
    log.hit('lh');
    expect(log.summary().timing.meanOffsetMs).toBeNull();
  });
});
