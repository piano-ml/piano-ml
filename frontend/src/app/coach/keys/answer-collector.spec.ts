import { AnswerCollector, CHORD_MS, GROUP_MS, checkAnswer } from './answer-collector';
import { keyName, parseKey } from './key-names';

describe('key names', () => {
  it('reads scientific pitch with sharps and flats, and refuses the rest', () => {
    expect(parseKey('C4')).toBe(60);
    expect(parseKey('A0')).toBe(21);
    expect(parseKey('Eb4')).toBe(63);
    expect(parseKey('d#4')).toBe(63);
    expect(parseKey('F##3')).toBe(55);
    expect(parseKey('Bbb2')).toBe(45);
    expect(parseKey(' G5 ')).toBe(79);
    for (const bad of ['H4', 'C', 'C44', 'C#b4', 'A-1', 'C9', '']) {
      expect(parseKey(bad), bad).toBeNull();
    }
  });

  it('names keys with sharps', () => {
    expect([60, 61, 70, 21, 108].map(keyName)).toEqual(['C4', 'C#4', 'A#4', 'A0', 'C8']);
  });
});

describe('AnswerCollector', () => {
  it('note and any: complete on the first key', () => {
    for (const mode of ['note', 'any'] as const) {
      const answer = new AnswerCollector(mode);
      expect(answer.down(62, 1000)).toBe(true);
      expect(answer.played()).toEqual([{ keys: [62], atMs: 0, heldMs: null }]);
    }
  });

  it('chord: the keys held together, complete when all are released, even rolled', () => {
    const answer = new AnswerCollector('chord');
    answer.down(64, 1000);
    answer.down(60, 1030);
    expect(answer.down(67, 1200)).toBe(false); // rolled: joins while the others are held
    answer.up(60, 1600);
    answer.up(64, 1610);
    expect(answer.up(67, 1620)).toBe(true);
    expect(answer.played()).toEqual([{ keys: [60, 64, 67], atMs: 0, heldMs: 610 }]);
  });

  it('chord: complete CHORD_MS after it began, keys still held', () => {
    const answer = new AnswerCollector('chord');
    answer.down(60, 0);
    expect(answer.tick(CHORD_MS - 1)).toBe(false);
    expect(answer.tick(CHORD_MS)).toBe(true);
  });

  it('notes with count: groups keys pressed within GROUP_MS, complete once the last group closes', () => {
    const answer = new AnswerCollector('notes', 2);
    answer.down(60, 0);
    answer.up(60, 300);
    answer.down(64, 500);
    expect(answer.down(67, 500 + GROUP_MS)).toBe(false); // same group: a chord as the second answer
    expect(answer.tick(500 + GROUP_MS + 1)).toBe(true);
    expect(answer.played().map(group => group.keys)).toEqual([[60], [64, 67]]);
  });

  it('notes without count: complete after the silence', () => {
    const answer = new AnswerCollector('notes', undefined, 1000);
    answer.down(60, 0);
    answer.down(62, 400);
    expect(answer.tick(1399)).toBe(false);
    expect(answer.tick(1400)).toBe(true);
  });

  it('nothing played: never complete by time', () => {
    expect(new AnswerCollector('notes', undefined, 500).tick(10_000)).toBe(false);
  });
});

describe('checkAnswer', () => {
  const groups = (...keys: number[][]) => keys.map((k, i) => ({ keys: k, atMs: i * 100, heldMs: 50 }));

  it('exact: the same keys in any order; pitchClass: any octave; ordered: in order', () => {
    expect(checkAnswer(groups([60, 64, 67]), [67, 64, 60], 'exact')).toBe(true);
    expect(checkAnswer(groups([60, 64, 67]), [72, 76, 79], 'exact')).toBe(false);
    expect(checkAnswer(groups([60, 64, 67]), [72, 76, 79], 'pitchClass')).toBe(true);
    expect(checkAnswer(groups([60], [62], [64]), [60, 62, 64], 'ordered')).toBe(true);
    expect(checkAnswer(groups([62], [60], [64]), [60, 62, 64], 'ordered')).toBe(false);
  });
});

