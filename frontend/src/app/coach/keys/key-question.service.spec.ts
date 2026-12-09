import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MidiServiceService } from '../../shared/services/midi-service.service';
import { PlayerAudioService } from '../../desktop/service/player-audio.service';
import { PlayerControlService } from '../../desktop/service/player-control.service';
import type { MidiStateEvent } from '../../shared/model/webmidi';
import { KeyQuestionService } from './key-question.service';
import { PlayerTools } from '../tools/player-tools';

/** ask_at_keyboard in the tab: the question card, the keys heard, the answer reported (docs/coach-key-questions.md). */
describe('KeyQuestionService', () => {
  let questions: KeyQuestionService;
  let listener: ((event: MidiStateEvent) => void) | null;
  let audio: { canPlayKeys: ReturnType<typeof vi.fn>; playKeys: ReturnType<typeof vi.fn> };
  let stop: ReturnType<typeof vi.fn>;
  let playing: boolean;
  const device = signal('Digital piano');
  let now: number;

  const key = (type: 'down' | 'up', note: number) => listener!({ type, note, time: 0, timeStamp: now } as MidiStateEvent);
  const press = (note: number, at: number) => { now = at; key('down', note); };
  const release = (note: number, at: number) => { now = at; key('up', note); };

  beforeEach(() => {
    listener = null;
    playing = false;
    device.set('Digital piano');
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    audio = { canPlayKeys: vi.fn(() => true), playKeys: vi.fn(() => ({ played: true, durationMs: 0 })) };
    stop = vi.fn(async () => { playing = false; });
    TestBed.configureTestingModule({
      providers: [
        { provide: MidiServiceService, useValue: { inputDeviceName: device, addNoteListener: (l: (e: MidiStateEvent) => void) => { listener = l; return () => { listener = null; }; } } },
        { provide: PlayerAudioService, useValue: audio },
        { provide: PlayerControlService, useValue: { state: () => ({ playing }) } },
        { provide: PlayerTools, useValue: { stop } },
      ],
    });
    questions = TestBed.inject(KeyQuestionService);
  });

  afterEach(() => questions.ngOnDestroy());

  it('shows the question, announces it with an A, and reports the chord played, checked', async () => {
    const answer = questions.ask({ prompt: 'Play the D major chord', expect: 'chord', checkKeys: 'D4+F#4+A4', checkMatch: 'pitchClass', timeoutSeconds: 5 });
    expect(questions.view()).toMatchObject({ prompt: 'Play the D major chord', verdict: undefined, canReplay: false });
    expect(audio.playKeys).toHaveBeenCalledWith([[69]], 120, 50);
    press(62, 3000);
    press(66, 3010);
    press(69, 3020);
    expect(questions.view()!.played).toEqual(['D4', 'F#4', 'A4']);
    release(62, 3500);
    release(66, 3500);
    release(69, 3500);
    expect(await answer).toEqual({
      questionId: 'q1', answered: true, gaveUp: false,
      played: [{ keys: ['D4', 'F#4', 'A4'], atMs: 0, heldMs: 500 }],
      summary: 'D4+F#4+A4', pitchClasses: ['D', 'F#', 'A'], firstKeyAfterMs: 2000, correct: true,
    });
    expect(questions.view()!.verdict).toBe(true);
    expect(listener).toBeNull(); // stops listening once answered
  });

  it('not answered in time: answered false, then waited for again by its id', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] });
    try {
      const first = questions.ask({ prompt: 'Find middle C', expect: 'note', timeoutSeconds: 5 });
      await vi.advanceTimersByTimeAsync(5200);
      expect(await first).toEqual({ questionId: 'q1', answered: false });
      expect(questions.view()).not.toBeNull(); // still asked

      const again = questions.ask({ questionId: 'q1', timeoutSeconds: 5 });
      press(60, 9000);
      await vi.advanceTimersByTimeAsync(300);
      expect(await again).toMatchObject({ questionId: 'q1', answered: true, summary: 'C4', correct: null });
      await expect(questions.ask({ questionId: 'q9' })).rejects.toMatchObject({ code: 'QUESTION_NOT_FOUND' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('plays the notes to play back first, with Hear it again, and ignores keys during them', async () => {
    audio.playKeys.mockReturnValue({ played: true, durationMs: 1500 });
    const answer = questions.ask({ prompt: 'Play back what you hear', playFirst: 'C4 G4', bpm: 80, expect: 'notes', count: 2, timeoutSeconds: 5 });
    expect(audio.playKeys).toHaveBeenCalledWith([[60], [67]], 80);
    expect(questions.view()!.canReplay).toBe(true);
    press(60, 1200); // during the playback: playing along, not answering
    press(60, 3000);
    press(67, 3400);
    now = 3600;
    await new Promise(resolve => setTimeout(resolve, 120)); // the 50 ms tick closes the last group
    expect(await answer).toMatchObject({ summary: 'C4 G4', firstKeyAfterMs: 500 });
  });

  it("I don't know ends the question at once", async () => {
    const answer = questions.ask({ prompt: 'Which key is a fifth above D?', expect: 'note', timeoutSeconds: 5 });
    questions.giveUp();
    expect(await answer).toEqual({ questionId: 'q1', answered: true, gaveUp: true, played: [] });
  });

  it('the lowest A means I don\'t know, unless the question is about that key; no prompt is needed', async () => {
    const first = questions.ask({ expect: 'notes', count: 3, timeoutSeconds: 5 }); // asked in the chat
    expect(questions.view()!.prompt).toBe('');
    press(60, 2000);
    press(21, 2500);
    expect(await first).toEqual({ questionId: 'q1', answered: true, gaveUp: true, played: [] });

    const second = questions.ask({ expect: 'note', checkKeys: 'A0', timeoutSeconds: 5 });
    press(21, 4000);
    expect(await second).toMatchObject({ questionId: 'q2', gaveUp: false, summary: 'A0', correct: true });
  });

  it('stops the playback itself: one call, not stop then ask', async () => {
    playing = true;
    const answer = questions.ask({ expect: 'note', timeoutSeconds: 5 });
    await Promise.resolve();
    expect(stop).toHaveBeenCalled();
    press(64, 3000);
    expect(await answer).toMatchObject({ answered: true, summary: 'E4' });
  });

  it('a series: each item checked on the tablet in turn, every answer returned at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] });
    try {
      const drill = questions.ask({ series: 'D = D4 | F# = F#4 | A = A4', timeoutSeconds: 30 });
      expect(questions.view()!.prompt).toBe('D  1/3');
      press(74, 2000); // D5: any octave by default
      await vi.advanceTimersByTimeAsync(800);
      expect(questions.view()!.prompt).toBe('F#  2/3');
      press(65, 3500); // F: wrong
      await vi.advanceTimersByTimeAsync(800);
      press(69, 5000);
      await vi.advanceTimersByTimeAsync(400); // the wait looks every 200 ms
      expect(await drill).toMatchObject({
        answered: true, gaveUp: false, correctCount: 2, total: 3,
        series: [
          { label: 'D', expected: 'D4', played: 'D5', correct: true },
          { label: 'F#', expected: 'F#4', played: 'F4', correct: false },
          { label: 'A', expected: 'A4', played: 'A4', correct: true },
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a hint ladder: wrong, hear the difference, a narrower keyboard with a lit key, then the same from another key', async () => {
    const chord = async (keys: number[], at: number) => {
      keys.forEach((k, i) => press(k, at + i * 10));
      keys.forEach(k => release(k, at + 400));
    };
    // Diagnose: the answer comes back as played, judged
    let answer = questions.ask({ expect: 'chord', checkKeys: 'D4+F#4+A4', checkMatch: 'pitchClass', timeoutSeconds: 5 });
    await chord([62, 65, 69], 2000);
    expect(await answer).toMatchObject({ summary: 'D4+F4+A4', correct: false });

    // Hear the difference: theirs, then the right one; keys during the playback are not the answer; Hear it again
    audio.playKeys.mockReturnValue({ played: true, durationMs: 1500 });
    now = 3000;
    answer = questions.ask({ playFirst: 'D4+F4+A4 D4+F#4+A4', expect: 'chord', checkKeys: 'D4+F#4+A4', timeoutSeconds: 5 });
    expect(audio.playKeys).toHaveBeenLastCalledWith([[62, 65, 69], [62, 66, 69]], 80);
    now = 4600;
    questions.replay();
    await chord([62, 65, 69], 5000); // during the second playback: ignored
    await chord([62, 66, 69], 6200);
    expect(await answer).toMatchObject({ summary: 'D4+F#4+A4', correct: true });

    // A smaller question: the keyboard narrowed, a key lit, and still shown when lit or played outside it
    now = 7000;
    answer = questions.ask({ from: 'C4', to: 'C5', highlight: 'D4', expect: 'note', checkKeys: 'F#4', timeoutSeconds: 5 });
    expect(questions.view()).toMatchObject({ lowest: 'C4', highest: 'C5', hint: ['D4'] });
    press(54, 9000); // F#3, below the keyboard shown
    expect(questions.view()).toMatchObject({ lowest: 'C3', highest: 'C5', played: ['F#3'] });
    expect(await answer).toMatchObject({ summary: 'F#3', correct: false });
    now = 10000;
    answer = questions.ask({ from: 'C4', to: 'C5', highlight: 'G3', expect: 'note', timeoutSeconds: 5 });
    expect(questions.view()).toMatchObject({ lowest: 'C3', highest: 'C5' });
    press(21, 11000); // the lowest A: I don't know
    expect(await answer).toMatchObject({ gaveUp: true });

    // The same from another key
    now = 12000;
    answer = questions.ask({ expect: 'chord', checkKeys: 'G4+B4+D5', checkMatch: 'pitchClass', timeoutSeconds: 5 });
    await chord([67, 71, 74], 13000);
    expect(await answer).toMatchObject({ summary: 'G4+B4+D5', correct: true });
  });

  it('refuses without a keyboard, a second question, a bad key, and playFirst before sound', async () => {
    device.set('');
    await expect(questions.ask({ prompt: 'x' })).rejects.toMatchObject({ code: 'NO_MIDI_INPUT' });
    device.set('Digital piano');
    await expect(questions.ask({ prompt: 'x', highlight: 'H4' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(questions.ask({ prompt: 'x', expect: 'note', count: 2 })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    audio.canPlayKeys.mockReturnValue(false); // no MIDI output, and the browser has not allowed sound yet
    await expect(questions.ask({ prompt: 'x', playFirst: 'C4' })).rejects.toMatchObject({ code: 'AUDIO_LOCKED' });
    audio.canPlayKeys.mockReturnValue(true);
    void questions.ask({ prompt: 'first', timeoutSeconds: 5 });
    await expect(questions.ask({ prompt: 'second' })).rejects.toMatchObject({ code: 'BUSY' });
  });
});
