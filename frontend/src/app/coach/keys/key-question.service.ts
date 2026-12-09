import { Injectable, NgZone, OnDestroy, inject } from '@angular/core';
import { MidiServiceService } from '../../shared/services/midi-service.service';
import { PlayerAudioService } from '../../desktop/service/player-audio.service';
import { PlayerControlService } from '../../desktop/service/player-control.service';
import { ToolError, type ToolArgs } from '../tools/tool';
import { pollUntil } from '../tools/wait';
import { PlayerTools } from '../tools/player-tools';
import { AnswerCollector, checkAnswer, type CheckMatch, type Expect } from './answer-collector';
import { keyName, parseKey, pitchClassName } from './key-names';
import { KeyQuestionView, type QuestionView } from './key-question-view';

/** The A that announces a question, like a tuning fork. */
const ARRIVAL_KEY = 69;
const ARRIVAL_VELOCITY = 50;
/** How long the verdict stays on the card once the answer is complete. */
const VERDICT_MS = 1500;
const TICK_MS = 50;
/** The lowest A of the piano: "I don't know", from the keys (unless the question itself is about that key). */
export const GIVE_UP_KEY = 21;
/** The reminder line on the card: the question itself is in the chat. */
export const REMINDER_MAX = 80;
/** A series: at most this many items, and the pause between two of them (the verdict shows). */
export const SERIES_MAX = 12;
const SERIES_GAP_MS = 700;

/** One item of a series: what the tablet shows, and the expected keys. */
interface SeriesItem {
  label: string;
  keys: number[];
}

interface Pending {
  id: string;
  collector: AnswerCollector;
  check: { keys: number[]; match: CheckMatch } | null;
  playFirst: number[][];
  /** The lowest A means I don't know, unless the question involves it. */
  giveUpKey: boolean;
  bpm: number;
  /** When the student may answer (after playFirst), performance.now() ms. */
  listenFrom: number;
  result: Record<string, unknown> | null;
  /** A series (drill): its items, the one being answered, the answers so far; empty for one question. */
  series: SeriesItem[];
  index: number;
  answers: Record<string, unknown>[];
  newCollector: () => AnswerCollector;
  stopListening: () => void;
  timer: ReturnType<typeof setInterval>;
}

/**
 * The coach's questions answered at the piano keyboard (ask_at_keyboard, docs/coach-key-questions.md). The question
 * is asked in the chat; the tab only listens: it lights the hint keys and those played, reports the keys as played,
 * and the teacher judges them. The lowest A means I don't know. One question at a time; an unfinished one can be
 * waited for again by its id. Answers are not saved.
 */
@Injectable({ providedIn: 'root' })
export class KeyQuestionService implements OnDestroy {
  private readonly midi = inject(MidiServiceService);
  private readonly audio = inject(PlayerAudioService);
  private readonly control = inject(PlayerControlService);
  private readonly player = inject(PlayerTools);
  private readonly zone = inject(NgZone);

  private readonly ui = inject(KeyQuestionView);
  /** The card on screen, null when no question is shown. */
  readonly view = this.ui.view;

  constructor() {
    this.ui.connect({ giveUp: () => this.giveUp(), replay: () => this.replay() });
  }
  private pending: Pending | null = null;
  private seq = 0;
  private closeTimer?: ReturnType<typeof setTimeout>;

  async ask(args: ToolArgs): Promise<unknown> {
    const timeoutMs = (args['timeoutSeconds'] == null ? 30 : Number(args['timeoutSeconds'])) * 1000;
    if (args['questionId'] != null) {
      return this.wait(String(args['questionId']), timeoutMs);
    }
    if (this.pending && !this.pending.result) {
      throw new ToolError('BUSY', 'A question is still waiting for its answer: wait for it with its questionId.');
    }
    if (!this.midi.inputDeviceName()) {
      throw new ToolError('NO_MIDI_INPUT', 'No MIDI keyboard is connected: ask the student in the chat instead.');
    }
    const question = this.parse(args);
    if (question.playFirst.length > 0 && !this.audio.canPlayKeys()) {
      throw new ToolError('AUDIO_LOCKED', 'The browser needs one click before sound: ask the student to press Start playback in PianoML.');
    }
    // A question stops the music itself: one call instead of stop, then ask
    if (this.control.state().playing) {
      await this.player.stop();
    }
    this.start(question);
    return this.wait(this.pending!.id, timeoutMs);
  }

  /** The student pressed I don't know (or Esc). */
  giveUp(): void {
    const pending = this.pending;
    if (pending && !pending.result) {
      if (pending.series.length > 0) {
        this.finishSeries(pending, true);
      } else {
        this.finish(pending, { gaveUp: true });
      }
    }
  }

  /** Hear it again: the notes played before the question. */
  replay(): void {
    const pending = this.pending;
    if (pending && !pending.result && pending.playFirst.length > 0) {
      const { durationMs } = this.audio.playKeys(pending.playFirst, pending.bpm);
      pending.listenFrom = Math.max(pending.listenFrom, performance.now() + durationMs);
    }
  }

  ngOnDestroy(): void {
    this.pending?.stopListening();
    if (this.pending) clearInterval(this.pending.timer);
    clearTimeout(this.closeTimer);
  }

  /**
   * The arguments, in the notation the answers come back in: keys separated by spaces, the keys of a chord joined
   * with + ("C4 E4+G4" is C4, then E4 and G4 together).
   */
  private parse(args: ToolArgs) {
    const groups = (text: unknown, what: string): number[][] => String(text ?? '').trim().split(/\s+/).filter(Boolean)
      .map(group => group.split('+').map(name => {
        const midi = parseKey(name);
        if (midi === null) throw new ToolError('INVALID_ARGUMENT', `${what}: '${name}' is not a key name like C4, F#3 or Bb2.`);
        return midi;
      }));
    const one = (text: unknown, what: string): number | null => text == null ? null : groups(text, what).flat()[0] ?? null;
    // A drill answers one key per item unless told otherwise; a question waits for the notes and a pause
    const expect = (args['expect'] ?? (args['series'] ? 'note' : 'notes')) as Expect;
    if (args['count'] != null && expect !== 'notes') {
      throw new ToolError('INVALID_ARGUMENT', "count goes with expect 'notes' only.");
    }
    const lowest = one(args['from'], 'from');
    const highest = one(args['to'], 'to');
    if (lowest !== null && highest !== null && highest - lowest < 12) {
      throw new ToolError('INVALID_ARGUMENT', 'from and to must span at least an octave.');
    }
    const checkKeys = groups(args['checkKeys'], 'checkKeys').flat();
    const series = String(args['series'] ?? '').split('|').map(item => item.trim()).filter(Boolean).map(item => {
      const [label, keys] = item.includes('=') ? item.split('=', 2).map(part => part.trim()) : [item, item];
      return { label: label.slice(0, 40), keys: groups(keys, 'series').flat() };
    });
    if (series.length > SERIES_MAX) {
      throw new ToolError('INVALID_ARGUMENT', `A series has at most ${SERIES_MAX} items.`);
    }
    return {
      series,
      prompt: String(args['prompt'] ?? '').trim(),
      expect,
      count: args['count'] == null ? undefined : Number(args['count']),
      silenceMs: args['silenceMs'] == null ? 1500 : Number(args['silenceMs']),
      highlight: groups(args['highlight'], 'highlight').flat(),
      lowest,
      highest,
      check: checkKeys.length > 0 ? { keys: checkKeys, match: (args['checkMatch'] ?? 'exact') as CheckMatch } : null,
      // A drill ("find these notes") takes any octave unless told otherwise
      match: (args['checkMatch'] ?? (series.length > 0 ? 'pitchClass' : 'exact')) as CheckMatch,
      playFirst: groups(args['playFirst'], 'playFirst'),
      bpm: args['bpm'] == null ? 80 : Number(args['bpm']),
    };
  }

  private start(question: ReturnType<KeyQuestionService['parse']>): void {
    this.pending?.stopListening();
    if (this.pending) clearInterval(this.pending.timer);
    clearTimeout(this.closeTimer);

    // Ear training starts with the notes to play back; otherwise the A announces the question
    const sound = question.playFirst.length > 0
      ? this.audio.playKeys(question.playFirst, question.bpm)
      : this.audio.playKeys([[ARRIVAL_KEY]], 120, ARRIVAL_VELOCITY);
    const newCollector = () => new AnswerCollector(question.expect, question.count, question.silenceMs);
    const collector = newCollector();
    const series = question.series;
    const id = `q${++this.seq}`;
    const pending: Pending = {
      id, collector, check: series.length > 0 ? { keys: series[0].keys, match: question.match } : question.check, playFirst: question.playFirst, bpm: question.bpm,
      giveUpKey: ![...question.highlight, ...(question.check?.keys ?? []), ...question.playFirst.flat(), ...series.flatMap(item => item.keys)]
        .includes(GIVE_UP_KEY),
      series,
      index: 0,
      answers: [],
      newCollector,
      listenFrom: performance.now() + (question.playFirst.length > 0 ? sound.durationMs : 0),
      result: null,
      stopListening: () => undefined,
      // Outside Angular: a tick every 50 ms must not run change detection; tick() enters the zone to complete
      timer: this.zone.runOutsideAngular(() => setInterval(() => this.tick(pending), TICK_MS)),
    };
    pending.stopListening = this.midi.addNoteListener(event => this.zone.run(() => this.onKey(pending, event.type, event.note, event.timeStamp)));
    this.pending = pending;

    const known = [...question.highlight, ...(question.check?.keys ?? []), ...question.playFirst.flat(), ...series.flatMap(item => item.keys)];
    // A narrowed keyboard (from, to) still shows the hint and answer keys: PianoKeys skips keys outside its range
    const lowest = Math.min(question.lowest ?? 48, ...known.map(octaveStart));
    const highest = Math.max(question.highest ?? 84, ...known.map(octaveEnd));
    this.view.set({
      id, prompt: series.length > 0 ? seriesPrompt(series, 0) : question.prompt.slice(0, REMINDER_MAX), hint: question.highlight.map(keyName), played: [],
      lowest: keyName(lowest), highest: keyName(highest), canReplay: question.playFirst.length > 0, verdict: undefined,
    });
  }

  private onKey(pending: Pending, type: 'down' | 'up', midi: number, timeStamp?: number): void {
    const at = timeStamp ?? performance.now();
    if (pending.result || at < pending.listenFrom) return;
    if (type === 'down' && midi === GIVE_UP_KEY && pending.giveUpKey) {
      this.giveUp();
      return;
    }
    const complete = type === 'down' ? pending.collector.down(midi, at) : pending.collector.up(midi, at);
    this.view.update(view => view && view.id === pending.id
      ? { ...widenTo(view, midi), played: pending.collector.played().flatMap(group => group.keys).map(keyName) }
      : view);
    if (complete) this.complete(pending);
  }

  private tick(pending: Pending): void {
    if (!pending.result && pending.collector.tick(performance.now())) {
      this.zone.run(() => this.complete(pending));
    }
  }

  private complete(pending: Pending): void {
    const played = pending.collector.played();
    const correct = pending.check ? checkAnswer(played, pending.check.keys, pending.check.match) : null;
    const firstKeyAt = pending.collector.firstKeyAt;
    if (pending.series.length > 0) {
      this.nextInSeries(pending, played, correct, firstKeyAt);
      return;
    }
    this.finish(pending, {
      gaveUp: false,
      played: played.map(group => ({ keys: group.keys.map(keyName), atMs: group.atMs, heldMs: group.heldMs })),
      summary: played.map(group => group.keys.map(keyName).join('+')).join(' '),
      pitchClasses: [...new Set(played.flatMap(group => group.keys).sort((a, b) => a % 12 - b % 12).map(pitchClassName))],
      firstKeyAfterMs: firstKeyAt === null ? null : Math.max(0, Math.round(firstKeyAt - pending.listenFrom)),
      correct,
    }, correct);
  }

  /**
   * A drill: each answer is checked on the tablet (✓ or ✗), the next item follows after a short pause, and the
   * teacher gets every answer at once, without a turn between them.
   */
  private nextInSeries(pending: Pending, played: ReturnType<AnswerCollector['played']>, correct: boolean | null,
                       firstKeyAt: number | null): void {
    const item = pending.series[pending.index];
    pending.answers.push({
      label: item.label,
      expected: item.keys.map(keyName).join('+'),
      played: played.map(group => group.keys.map(keyName).join('+')).join(' '),
      correct,
      firstKeyAfterMs: firstKeyAt === null ? null : Math.max(0, Math.round(firstKeyAt - pending.listenFrom)),
    });
    this.view.update(view => view && view.id === pending.id ? { ...view, verdict: correct } : view);
    if (pending.index + 1 >= pending.series.length) {
      this.finishSeries(pending, false);
      return;
    }
    pending.index += 1;
    pending.collector = pending.newCollector();
    pending.check = { keys: pending.series[pending.index].keys, match: pending.check!.match };
    pending.listenFrom = performance.now() + SERIES_GAP_MS;
    setTimeout(() => this.view.update(view => view && view.id === pending.id && !pending.result
      ? { ...view, prompt: seriesPrompt(pending.series, pending.index), played: [], verdict: undefined }
      : view), SERIES_GAP_MS);
  }

  private finishSeries(pending: Pending, gaveUp: boolean): void {
    const correctCount = pending.answers.filter(answer => answer['correct'] === true).length;
    this.finish(pending, { gaveUp, series: pending.answers, correctCount, total: pending.series.length },
      gaveUp ? null : correctCount === pending.series.length);
  }

  private finish(pending: Pending, answer: Record<string, unknown>, verdict: boolean | null = null): void {
    pending.stopListening();
    clearInterval(pending.timer);
    pending.result = { questionId: pending.id, answered: true, played: [], ...answer };
    this.view.update(view => view && view.id === pending.id ? { ...view, verdict } : view);
    this.closeTimer = setTimeout(() => this.view.update(view => view?.id === pending.id ? null : view),
      answer['gaveUp'] ? 0 : VERDICT_MS);
  }

  private async wait(id: string, timeoutMs: number): Promise<unknown> {
    const pending = this.pending;
    if (!pending || pending.id !== id) {
      throw new ToolError('QUESTION_NOT_FOUND', 'No question with this id: ask a new one.');
    }
    const answered = await pollUntil(() => pending.result !== null, timeoutMs);
    return answered ? pending.result : { questionId: id, answered: false };
  }
}

/** The octave of a key, from C to B, within the piano (A0 to C8). */
const octaveStart = (midi: number) => Math.max(21, midi - (midi % 12));
const octaveEnd = (midi: number) => Math.min(108, midi - (midi % 12) + 11);

/** The keyboard on the card, grown to the octave of a key played outside it, so that every key played shows. */
function widenTo(view: QuestionView, midi: number): QuestionView {
  const lowest = parseKey(view.lowest)!;
  const highest = parseKey(view.highest)!;
  if (midi >= lowest && midi <= highest) return view;
  return { ...view, lowest: keyName(Math.min(lowest, octaveStart(midi))), highest: keyName(Math.max(highest, octaveEnd(midi))) };
}

/** What the tablet shows for an item of a series: its label and where the student is ("D  2/5"). */
function seriesPrompt(series: SeriesItem[], index: number): string {
  return `${series[index].label}  ${index + 1}/${series.length}`;
}
