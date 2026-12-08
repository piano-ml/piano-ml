import { Injectable, inject } from '@angular/core';
import { PlayerControlService, type Hands, type HandsMode, type LastTake, type PlayerState, type WorkbenchHandle } from '../../desktop/service/player-control.service';
import { type ToolArgs, ToolError } from './tool';
import { pollUntil, sleep } from './wait';

/** Time for the recorder to publish the take that a stop just ended. */
const AFTER_STOP_MS = 300;

/**
 * The player tools (coach, issue #414): get_player_state, configure_practice, play, stop, wait_for_take_end,
 * get_current_session. They act through the workbench's remote control only.
 */
@Injectable({ providedIn: 'root' })
export class PlayerTools {
  private readonly control = inject(PlayerControlService);
  /** The state as last reported to the coach: the other tools answer with what changed since. */
  private reported: PlayerState | null = null;

  getPlayerState(): unknown {
    return this.report(true);
  }

  /**
   * The state for the coach: in full (get_player_state, or the first time), otherwise only the fields that changed
   * since the last report, playing always. A lesson calls the player tools dozens of times: the whole state each
   * time, mostly unchanged, filled the assistant's context.
   */
  private report(full = false): Record<string, unknown> {
    const now = this.control.state();
    const before = this.reported;
    this.reported = now;
    if (full || !before) {
      return { ...now };
    }
    const changed: Record<string, unknown> = { playing: now.playing };
    for (const key of Object.keys(now) as (keyof PlayerState)[]) {
      if (JSON.stringify(now[key]) !== JSON.stringify(before[key])) {
        changed[key] = now[key];
      }
    }
    return changed;
  }

  async configurePractice(args: ToolArgs): Promise<unknown> {
    const handle = this.readyHandle();
    const has = (name: string) => args[name] != null;
    if (has('wholeScore') && (has('fromMeasure') || has('toMeasure'))) {
      throw new ToolError('INVALID_ARGUMENT', 'Give either wholeScore or fromMeasure/toMeasure, not both.');
    }
    if (has('tempoPercent') && has('tempoBpm')) {
      throw new ToolError('INVALID_ARGUMENT', 'Give either tempoPercent or tempoBpm, not both.');
    }
    let state = this.control.state();
    if (has('handsMode') && (has('hands') ? args['hands'] : state.hands) === 'listen') {
      throw new ToolError('INVALID_ARGUMENT', "handsMode needs hands the student plays (left, right or both), not 'listen'.");
    }
    const changesRange = has('fromMeasure') || has('toMeasure') || args['wholeScore'] === true;
    let from = state.range.fromMeasure;
    let to = state.range.toMeasure;
    if (has('fromMeasure') || has('toMeasure')) {
      from = has('fromMeasure') ? Number(args['fromMeasure']) : from;
      to = has('toMeasure') ? Number(args['toMeasure']) : to;
      if (from < 1 || from > to || to > state.measureTotal) {
        throw new ToolError('INVALID_RANGE',
          `The range must be within measures 1 to ${state.measureTotal}, fromMeasure not after toMeasure.`);
      }
    }

    let stoppedPlayback = false;
    if (state.playing && (changesRange || has('loop'))) {
      handle.stop();
      stoppedPlayback = true;
    }
    if (args['wholeScore'] === true) {
      handle.setWholeScore();
    } else if (has('fromMeasure') || has('toMeasure')) {
      handle.setRange(from, to);
    }
    if (has('tempoPercent')) {
      state = this.control.state();
      handle.setTempoBpm(Math.round((state.tempo.originalBpm * Number(args['tempoPercent'])) / 100));
    } else if (has('tempoBpm')) {
      handle.setTempoBpm(Number(args['tempoBpm']));
    }
    if (has('loop')) handle.setLoop(args['loop'] === true);
    if (has('hands') || has('handsMode')) {
      // handsMode alone changes how the current hands are played
      const hands = has('hands') ? args['hands'] as Hands : this.control.state().hands;
      handle.setHands(hands, has('handsMode') ? args['handsMode'] as HandsMode : 'wait');
    }
    if (has('metronome')) handle.setMetronome(args['metronome'] === true);
    if (has('showKeyboard')) handle.setKeyboardVisible(args['showKeyboard'] === true);
    // A take in the same call: configure, play from the start of the range, and maybe wait for its end
    if (args['play'] === true) {
      return this.play({ restart: true, wait: args['wait'], timeoutSeconds: args['timeoutSeconds'] });
    }
    return stoppedPlayback ? { ...this.report(), stoppedPlayback } : this.report();
  }

  async play(args: ToolArgs): Promise<unknown> {
    const handle = this.readyHandle();
    const state = this.control.state();
    if (!state.audioUnlocked) {
      throw new ToolError('AUDIO_LOCKED',
        'The browser needs one click from the student before sound can start. Ask them to press Start playback in the PianoML tab, then call play again.');
    }
    const restart = args['restart'] === true;
    if (!state.playing || restart) {
      await handle.play(restart);
    }
    // play then wait_for_take_end, in one call
    return args['wait'] === true ? this.waitForTakeEnd(args) : this.report();
  }

  async stop(): Promise<unknown> {
    this.readyHandle().stop();
    await sleep(AFTER_STOP_MS);
    return this.report();
  }

  async waitForTakeEnd(args: ToolArgs): Promise<unknown> {
    const timeoutMs = (args['timeoutSeconds'] == null ? 30 : Number(args['timeoutSeconds'])) * 1000;
    const start = this.control.state();
    if (!start.playing) {
      return { ended: true, state: this.report() };
    }
    // A take ended when playback stopped or a new take was recorded: one that started at another time (two takes of
    // a loop can have exactly the same counts, so the counts alone cannot tell them apart)
    const before = start.lastTake;
    const ended = await pollUntil(() => {
      const now = this.control.state();
      return !now.playing || isNewTake(before, now.lastTake);
    }, timeoutMs);
    return { ended, state: this.report() };
  }

  getCurrentSession(): unknown {
    return { session: this.control.currentSession() };
  }

  private readyHandle(): WorkbenchHandle {
    const handle = this.control.handle();
    if (!handle || !handle.isReady()) {
      throw new ToolError('NO_SCORE_LOADED', 'No score or exercise is open. Use open_score or open_exercise first.');
    }
    return handle;
  }
}

/** Whether {@code now} is another take than {@code before}: a different start, or different content. */
function isNewTake(before: LastTake | null, now: LastTake | null): boolean {
  if (now == null) {
    return false;
  }
  if (before == null) {
    return true;
  }
  return now.startedAt !== before.startedAt || JSON.stringify(now) !== JSON.stringify(before);
}
