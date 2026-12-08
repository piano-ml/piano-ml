import { Injectable, NgZone, PLATFORM_ID, inject, OnDestroy } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
// biome-ignore lint/style/useImportType: <explanation>
import * as Midi from '@tonejs/midi';
import type { Note } from '@tonejs/midi/dist/Note';
import type { PlayConfiguration } from '../model/model';
// biome-ignore lint/style/useImportType: <explanation>
import { MidiServiceService } from '../../shared/services/midi-service.service';
import type { MidiStateEvent } from '../../shared/model/webmidi';
import { reducedFraction } from '../model/reduced-fraction';
import type { TimeSignatureEvent } from '@tonejs/midi/dist/Header';
import { getStaveDurationTick } from './midi-maths';
import { ScoreApiInfo } from '../../core/api';
import { Cursor, GraphicalNote, OpenSheetMusicDisplay, Note as OSMDNote, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import { PlayerStateService } from './player-state.service';
import { PlayerKeyboardService } from './player-keyboard.service';
import { PlayerAudioService } from './player-audio.service';
import { LiveStatus, NoteTiming, PlayerAssessService } from './player-assess.service';
import { CursorService } from './cursor.service';
import { PracticeSessionRecorder } from './practice-session-recorder.service';
import { PlayGuideService } from './play-guide.service';
import { handModeOfNote, isListening } from '../model/hand-mode';
import type { CarriedEarlyKey } from './player-assess.service';




const TIME_COUNTER_TIMESTEP = 200

/** Bars of count-in before playback (and before the first awaited note in wait mode). */
export const COUNT_IN_BARS = 2;
/** The count-in bars the metronome dialog offers, and where the choice is kept. */
export const COUNT_IN_MAX_BARS = 4;
export const COUNT_IN_STORAGE_KEY = 'tempo-control-count-in';

/** The count-in chosen in the metronome dialog, COUNT_IN_BARS when none was or storage is unavailable. */
export function readCountInBars(): number {
  try {
    const value = Number(localStorage.getItem(COUNT_IN_STORAGE_KEY) ?? NaN);
    return Number.isInteger(value) && value >= 0 && value <= COUNT_IN_MAX_BARS ? value : COUNT_IN_BARS;
  } catch {
    return COUNT_IN_BARS;
  }
}

/** The colors of the notes played late or missed, on the score when the pass ends (red: wrong notes). */
const TIMING_COLORS: Record<NoteTiming, string> = { late: '#D4A000', missed: '#9CA3AF' };

/** The last of `events` (sorted by ticks) at or before `ticks`, the first one when none is: the one in force then. */
function lastEventAt<T extends { ticks: number }>(events: T[], ticks: number): T {
  let found = events[0];
  for (const event of events) {
    if (event.ticks > ticks) break;
    found = event;
  }
  return found;
}

@Injectable({
  providedIn: 'root'
})
export class PlayerService implements OnDestroy {



  private platformId = inject(PLATFORM_ID);
  private ngZone = inject(NgZone);
  private recorder = inject(PracticeSessionRecorder);
  private guide = inject(PlayGuideService);
  private isBrowser: boolean;
  private timeCounterInterval?: number;
  /** Notes colored on the score (wrong, late, early, missed): the previous pass's, until the count-in of the next one ends. */
  private highlightedBadNotes = new Set<GraphicalNote>();
  /** Wrong notes of the pass in progress: shown when it ends (or is stopped), each with its offset in half tones. */
  private pendingBadNotes = new Map<GraphicalNote, number>();
  /** The notehead of each score note of the pass, found under the cursor when the note became due. */
  private scoreNotes = new Map<Note, GraphicalNote>();
  /** The hand of each notehead played this pass ('lh' or 'rh'): wrong keys are marked on the hands the student plays. */
  private scoreNoteHands = new Map<GraphicalNote, string>();
  private badMessageTimer?: ReturnType<typeof setTimeout>;
  /** Wait mode: wrong notes waiting for their verdict, and that verdict (see judgeLater()). */
  private readonly pendingJudgements = new Map<number, () => void>();
  /** Unsubscribes processMidiEvent from the MIDI service. */
  private removeNoteListener: () => void;
  private cachedTimeSignatureIndices?: Map<Midi.Header, number[]>;
  verticalPixelShiftValue: number = 1;
  lastBar = 0;

  // Expose state via getters
  get osmd() { return this.state.osmd; }
  //get measure() { return this.state.measure; }
  get tick() { return this.state.tick; }
  get message() { return this.state.message; }
  get wrongNotes() { return this.state.wrongNotes.asReadonly(); }
  /** Play is only offered once the sounds are 'ready'. */
  get soundFontState() { return this.audio.soundFontState.asReadonly(); }
  get elapsedTime() { return this.state.elapsedTime; }
  get duration() { return this.state.duration; }
  get isWaiting() { return this.state.isWaiting; }
  /** The count-in beat being heard, null once the music starts or when nothing plays. */
  get beat() { return this.state.beat.asReadonly(); }
  /** Wait mode: playback has waited WAIT_KEYBOARD_DELAY_MS for the student (see PlayerStateService). */
  get waitedLong() { return this.state.waitedLong.asReadonly(); }
  get playConfiguration() { return this.state.playConfiguration; }
  get currentMeasure() { return this.state.currentMeasure; }
  get lastMidiEventTime() { return this.state.lastMidiEventTime; }


  // Setters for state that needs to be modified
  set duration(value: number) { this.state.duration = value; }
  set isWaiting(value: boolean) { this.state.isWaiting = value; }
  set playConfiguration(value: PlayConfiguration) { this.state.playConfiguration = value; }
  set currentMeasure(value: number) { this.state.currentMeasure = value; }
  set lastMidiEventTime(value: number) { this.state.lastMidiEventTime = value; }
  set tick(value: number) { this.state.tick = value; }

  constructor(
    private midiService: MidiServiceService,
    private state: PlayerStateService,
    private keyboard: PlayerKeyboardService,
    private assess: PlayerAssessService,
    private audio: PlayerAudioService,
    private cursorService: CursorService
  ) {
    this.isBrowser = isPlatformBrowser(this.platformId);
    if (this.isBrowser) {
      midiService.setupMidiDeviceListeners();
    }
    this.reset = this.reset.bind(this);

    // A listener, not an effect on the midiEvent signal: an effect runs at the next change detection, which
    // coalesces the notes of a chord arriving in the same frame into the last one and delays every key.
    this.removeNoteListener = midiService.addNoteListener((event) => void this.processMidiEvent(event));
    // The score position the user hears (output latency and calibration included): key presses are scored
    // against what they hear, not against what is being scheduled
    this.assess.setClock(() => this.audio.heardTransportSeconds());
    this.assess.setEarlyListener((token, matched) => this.resolveJudgement(token, matched));
  }

  preconfigurePlayConfiguration(scoreApiInfo: ScoreApiInfo, playConfiguration: PlayConfiguration, midiAll: Midi.Midi): PlayConfiguration {
    let study_tracks = [0]
    if (scoreApiInfo?.study_tracks && scoreApiInfo?.study_tracks?.length > 0) {
      study_tracks = scoreApiInfo.study_tracks;
    } else if (midiAll.tracks.length == 1) {
      study_tracks = [0];
    } else if (midiAll.tracks.length == 2) {
      study_tracks = [0, 1];
    }
    // A MIDI file without a tempo of its own (120 bpm, the default) plays at the score's tempo. Set every time: a
    // tempo chosen for the previous score must not carry over
    const midiAsDefaultTempo = midiAll.header.tempos.every((t) => t.bpm === 120);
    playConfiguration.tempoFactor = midiAsDefaultTempo && scoreApiInfo?.tempo ? scoreApiInfo.tempo / 120 : 1;
    playConfiguration.delayFactor = 1;

    const metronomeStored = localStorage.getItem('tempo-control-metronome');
    if (metronomeStored !== null) {
      playConfiguration.useMetronome = JSON.parse(metronomeStored);
    }
    playConfiguration.countInBars = readCountInBars();

    const midiSplit = this.splitMidi(midiAll.toJSON(), study_tracks);
    playConfiguration.accompaniment = midiSplit.other;
    playConfiguration.midi = midiSplit.study;

    // The measure count: the 1-based measure of the last note (`bars` is 0-based). Math.ceil(bars) gave one less
    // for a last note on a downbeat (bars 25.0, the final chord of Mozart's K. 525 I, in measure 26), and the
    // workbench's whole-score range, built from this count before the score is rendered, cut that measure off.
    playConfiguration.maxStaveCount = Math.max(0, ...midiSplit.study.tracks.map(track =>
      track.notes.length > 0 ? Math.floor(track.notes[track.notes.length - 1].bars) + 1 : 0
    ));
    // 0 (the first bar) to the count, exclusive: all the measures (calculateStartTime() takes 0 as the first bar)
    playConfiguration.scoreRange[0] = 0;
    playConfiguration.scoreRange[1] = playConfiguration.maxStaveCount;
    this.playConfiguration = playConfiguration;
    this.reset(playConfiguration);
    return playConfiguration;
  }


  /**
   * Splits the MIDI file into the studied tracks and the accompaniment, dropping the tracks without notes.
   * {@code studies} are indexes in {@code json.tracks} as read from the file, empty tracks included (what the import
   * page and midi2pack.sh store in study_tracks): they are resolved before the empty tracks are dropped, since a
   * format 1 file often starts with an empty track and would shift every index by one.
   */
  splitMidi(json: Midi.MidiJSON, studies: number[]): { study: Midi.Midi, other: Midi.Midi } {
    // Position of each track with notes in the file
    const fileIndexes = json.tracks.map((_, idx) => idx).filter(idx => json.tracks[idx].notes.length > 0);
    const filteredTracks = fileIndexes.map(idx => json.tracks[idx]);

    // If studies.length === 1, include all tracks with the same instrument name
    if (studies.length === 1 && json.tracks[studies[0]]) {
      const studyTrackInstrument = json.tracks[studies[0]].instrument.name;
      studies = fileIndexes.filter(idx => json.tracks[idx].instrument.name === studyTrackInstrument);
    }
    // From file indexes to positions among the tracks with notes
    const studiesSet = new Set(studies.map(idx => fileIndexes.indexOf(idx)).filter(pos => pos >= 0));

    const normalizedJson: Midi.MidiJSON = {
      ...json,
      tracks: filteredTracks
    };

    const midiAll = new Midi.Midi();
    midiAll.fromJSON(normalizedJson)
    this.duration = midiAll.duration;
    if (midiAll.header.timeSignatures.length === 0) {
      midiAll.header.timeSignatures.push({ ticks: 0, timeSignature: [4, 4] });
      // update() computes the signature's `measures`: without it every note's `bars` is NaN
      // (and so are maxStaveCount, the score range and the playback end time)
      midiAll.header.update();
    }

    const allTracks = midiAll.tracks;

    const midiStudiedTracks = allTracks.filter((track, idx) => {
      return studiesSet.has(idx);
    });

    const midiOtherTracks = allTracks.filter((track, idx) => {
      return !studiesSet.has(idx);
    });

    const midiStudied = midiAll.clone();
    midiStudied.tracks = midiStudiedTracks;

    midiAll.tracks = midiOtherTracks;
    return { study: midiStudied, other: midiAll };
  }



  private setupTimeCounter() {
    // Nettoyer l'ancien interval s'il existe
    if (this.timeCounterInterval) {
      clearInterval(this.timeCounterInterval);
    }

    // Initialize the time counter
    this.elapsedTime.next(0);

    if (!this.isBrowser) {
      return;
    }

    // Create an interval that checks the transport state every TIME_COUNTER_TIMESTEP ms. Outside the Angular zone:
    // in the zone, each tick ran change detection app-wide, 5 times a second, even when the time did not change
    // (play-along). The async pipe showing the time marks the view itself when it does.
    this.timeCounterInterval = this.ngZone.runOutsideAngular(() => window.setInterval(() => {
      if (this.audio.isPlaying() && (this.playConfiguration.waitForLeftHand || this.playConfiguration.waitForRightHand)) {
        const currentTime = this.elapsedTime.value + TIME_COUNTER_TIMESTEP;
        this.elapsedTime.next(currentTime);
      }
    }, TIME_COUNTER_TIMESTEP));
  }

  setup() {
    this.setupTimeCounter();
  }

  async initSoundFont() {
    await this.audio.initSoundFont();
  }

  releaseScoreSession(): void {
    // Before the assessment is reset: the recorder reads the counters of the take in progress
    this.recorder.setItem(null);
    this.audio.resetSession();
    this.midiService.resetSessionOutputs();
    this.unHighlightBadNote();
    this.keyboard.removeAllNotesFromKeyboard();
    this.cursorService.resetSession();
    this.dropPendingJudgements(); // the assessment forgets the keys they wait for
    this.assess.reset();
    this.state.resetSession();
    this.verticalPixelShiftValue = 1;
    this.lastBar = 0;
  }

  pause() {
    this.isWaiting = false;
    this.audio.pause();
    this.state.beat.set(null);
    this.guide.allOff();
    this.recorder.takeEnded(false);
    this.judgePendingNow();
    this.revealBadNotes(); // stopped: the wrong notes of what was played
  }

  async reset(playConfiguration: PlayConfiguration) {
    this.playConfiguration = playConfiguration;
    this.state.invalidateTimeFactorCache(); // Invalidate cache when playConfiguration changes
    this.audio.stop();
    this.state.beat.set(null);
    this.isWaiting = false;
    this.recorder.takeEnded(false); // a take still open is cut short (no-op after a pause or the end)
    this.dropPendingJudgements(); // the assessment forgets the keys they wait for
    this.assess.reset();
    this.lastMidiEventTime = -1;
    this.keyboard.removeAllNotesFromKeyboard();
    this.cursorService.reset(playConfiguration.scoreRange[0]);
  }

  resetLight(playConfiguration: PlayConfiguration) {
    this.playConfiguration = playConfiguration;
    this.state.invalidateTimeFactorCache(); // Invalidate cache when playConfiguration changes
    this.unHighlightBadNote();
    this.lastMidiEventTime = -1;
    this.cursorService.reset(playConfiguration.scoreRange[0]);
  }

  /**
   * Plays the range from where the transport is. `nextLoopPass`: a loop going back by itself, whose last pass's
   * marks stay on the score during the count-in; on Play, the previous take is all gone at once (see beginTake()).
   */
  async play(playConfigurations: PlayConfiguration, nextLoopPass = false) {
    this.beginTake(nextLoopPass);
    this.recorder.takeStarted(playConfigurations);
    let midiStartTime = this.calculateStartTime();
    let midiEndTime = this.calculateEndTime();

    this.playConfiguration = playConfigurations;
    // The MIDI of a score with repeats is longer than its notated measure count (the repeats are expanded in
    // the file): the notated end boundary stops the playback at the end of the last repeat (Watson's "Je te
    // laisserai des mots" stopped at m89 of 100, its whole ending dropped). When the range plays through the
    // end of the score, the actual end of the MIDI content decides; a range stopping earlier keeps its boundary.
    midiEndTime = Math.max(midiEndTime, this.midiContentEndSeconds());
    this.playConfiguration.maxPerformanceStaveCount = this.cursorService.maxMidiMeasure;
    this.state.invalidateTimeFactorCache(); // Invalidate cache when playConfiguration changes

    // In the meter and the tempo of the first bar played, not those of the score's first bar (a pickup in 1/4
    // counted 1/4 bars in, #489)
    const header = this.playConfiguration.midi!.header;
    const rangeStartTicks = this.rangeTicks().start;
    const offset = this.audio.startCountIn(
      this.playConfiguration.countInBars ?? COUNT_IN_BARS,
      lastEventAt(header.timeSignatures, rangeStartTicks),
      lastEventAt(header.tempos, rangeStartTicks).bpm * this.playConfiguration.tempoFactor
    );
    // In a loop, the last pass's marks stay on the score during the count-in, and go when the playing starts again,
    // with the count-in indicator; at the latest with the first note (see handleNoteStart())
    if (offset > 0) {
      this.audio.schedule((time) => this.audio.scheduleDraw(() => this.endCountIn(), time), offset);
    } else {
      this.endCountIn();
    }
    // The notes are cut at the end of the range, in the score's time: with the count-in added, the notes of the
    // count-in's length after it were played too, the next bar's first one awaited before a loop went back (#489).
    // Only the end of the pass comes after the count-in.
    this.audio.scheduleAccompanimentTracks(
      this.playConfiguration.accompaniment!,
      midiStartTime,
      midiEndTime,
      this.state.getTimeFactor(),
      offset
    );

    this.scheduleRightHand(this.playConfiguration.midi!.tracks[0], midiStartTime, midiEndTime, offset);
    if (this.playConfiguration.midi!.tracks.length > 1) {
      this.scheduleLeftHand(this.playConfiguration.midi!.tracks[1], midiStartTime, midiEndTime, offset);
    }

    // The notes go on the transport a few seconds ahead of it, from where it (re)starts
    this.audio.startRollingSchedule();
    // Play after Pause resumes the transport where it stopped: the notes before it will never be played
    this.assess.beginTimed(this.audio.getTransportSeconds());

    // Delegate end scheduling
    this.audio.scheduleEnd(midiEndTime - midiStartTime + offset, () => {
      this.message.set('END');
      setTimeout(() => {
        this.message.set('');
      }, 100);
      this.playConfiguration.currentStave = this.playConfiguration.scoreRange[0];
      this.state.beat.set(null);

      // The take reached the end of its range; recorded before reset() clears the assessment
      this.assess.endTimed();
      // In a loop, a key played early after the last onset is the first onset of the next pass, as through a repeat
      const carried = this.playConfiguration.isLoop ? this.carryEarlyKeys() : null;
      this.judgePendingNow();
      this.revealBadNotes();
      this.recorder.takeEnded(true);
      this.reset(this.playConfiguration);
      if (this.playConfiguration.isLoop) {
        this.play(this.playConfiguration, true); // resets the assessment at once, before its first await
        if (carried) {
          this.restoreEarlyKeys(carried);
        }
      }
      this.lastMidiEventTime = -1;
    });

    // Last, once everything is scheduled: started earlier, the transport could pass the first click meanwhile
    await this.audio.start();
  }



  /**
   * A take starts: the previous one's state goes at once, before anything is scheduled (its assessment, its wrong
   * notes and their count, the keys lit, the judgements still waiting). On Play its marks on the score and the BAD
   * message go too; between the passes of a loop the marks stay for the count-in (see endCountIn()).
   */
  private beginTake(nextLoopPass: boolean) {
    this.isWaiting = false;
    this.dropPendingJudgements(); // none after a stop or the end, which judge them
    this.audio.clearSchedule();
    this.state.beat.set(null);
    this.pendingBadNotes.clear(); // the new pass collects its own
    this.scoreNotes.clear();
    this.scoreNoteHands.clear();
    this.state.wrongNotes.set(0);
    this.keyboard.removeAllNotesFromKeyboard();
    this.recorder.takeEnded(false);
    this.assess.reset();
    if (!nextLoopPass) {
      clearTimeout(this.badMessageTimer);
      this.message.set('');
      this.unHighlightBadNote();
    }
  }

  /**
   * The count-in is over: its indicator and the marks of the loop's last pass go. Scheduled at its end, a transport
   * event that a wait for the first note can hold back (see PlayerAudioService.untilWaitPause()), so the first note
   * does it too: the marks never stay while the student plays.
   */
  private endCountIn() {
    this.unHighlightBadNote();
    this.state.beat.set(null);
  }

  private scheduleLeftHand(midi: Midi.Track, startTime: number, midiEndTime: number, offset: number) {
    this.audio.scheduleHandTrack(
      'lh',
      midi,
      startTime,
      midiEndTime,
      offset,
      this.state.getTimeFactor(),
      {
        onNoteStart: (time, note, liveStatus) => this.handleNoteStart('lh', time, note, liveStatus),
        onNoteEnd: (time, note, liveStatus) => this.handleNoteEnd('lh', time, note, liveStatus)
      }
    );
  }

  private scheduleRightHand(midi: Midi.Track, startTime: number, midiEndTime: number, offset: number) {
    this.audio.scheduleHandTrack(
      'rh',
      midi,
      startTime,
      midiEndTime,
      offset,
      this.state.getTimeFactor(),
      {
        onNoteStart: (time, note, liveStatus) => this.handleNoteStart('rh', time, note, liveStatus),
        onNoteEnd: (time, note, liveStatus) => this.handleNoteEnd('rh', time, note, liveStatus)
      }
    );
  }


  private async processMidiEvent(midiEvent: MidiStateEvent) {
    if (midiEvent.type === 'down') {
      // Before any mode check: a key played along the score also makes the session a MIDI one
      this.recorder.noteOn();
    }
    if (!this.playConfiguration) {
      return
    }
    if (!this.playConfiguration.waitForLeftHand && !this.playConfiguration.waitForRightHand) {
      // Play-along: each key press is matched with the score notes due around that time
      if (midiEvent.type === 'down' && this.audio.isPlaying()) {
        // When the key was played (the MIDI message's timestamp), on the clock of what the user heard then
        const { bad } = this.assess.playTimed(this.audio.heardTransportSeconds(midiEvent.timeStamp), midiEvent.note);
        if (bad) {
          this.showWrongNote(midiEvent.note);
        }
      }
      return
    }

    if (midiEvent.type === 'down') {
      const liveStatus = this.assess.getNewActual(this.audio.getTransportSeconds(), midiEvent);
      if (liveStatus === null) {
        return;
      }
      if (!liveStatus.shouldPause && this.isWaiting) {
        // Synchronously, in the MIDI listener: the music goes on with the key. start() and its awaits only when
        // something has to be started first.
        this.isWaiting = false;
        if (!this.audio.resumeNow()) {
          await this.audio.start();
        }
      }
      if (liveStatus.bad !== null && liveStatus.badToken !== null) {
        this.judgeLater(liveStatus.bad, liveStatus.badToken);
      } else if (liveStatus.bad !== null) {
        this.showWrongNote(liveStatus.bad);
      } else {
        this.keyboard.removeMidiPitchFromKeyboard(midiEvent.note);
      }
      this.lightExpectedNotesOnKeyboard(liveStatus);
    }
  }

  /**
   * Wait mode: a key that matches no note due may be the next onset played early. It is only wrong once the
   * assessment says that onset came without it (see setEarlyListener()), or when the pass ends: BAD is shown then,
   * and the score note it is marked on is the one under the cursor when the key was played.
   */
  private judgeLater(pitch: number, token: number) {
    const badNote = this.findBadNote(pitch);
    this.pendingJudgements.set(token, () => this.showWrongNote(pitch, badNote));
  }

  /** A key judged later turned out right (`matched`: played early) or wrong (BAD). */
  private resolveJudgement(token: number, matched: boolean) {
    const judge = this.pendingJudgements.get(token);
    this.pendingJudgements.delete(token);
    if (judge && !matched) {
      judge();
    }
  }

  /** The pass ends or is stopped: the wrong notes not judged yet are judged now, before they are shown. */
  private judgePendingNow() {
    const judges = [...this.pendingJudgements.values()];
    this.dropPendingJudgements();
    judges.forEach((judge) => judge());
  }

  private dropPendingJudgements() {
    this.pendingJudgements.clear();
  }

  /** A loop pass ends: the keys played early that no onset took yet leave it, with their judgements (#488). */
  private carryEarlyKeys(): { keys: CarriedEarlyKey[]; judges: Map<number, () => void> } {
    const keys = this.assess.carryEarlyKeys();
    const judges = new Map<number, () => void>();
    for (const { token } of keys) {
      const judge = this.pendingJudgements.get(token);
      this.pendingJudgements.delete(token);
      if (judge) {
        judges.set(token, judge);
      }
    }
    return { keys, judges };
  }

  /** The next pass of the loop started: the keys carried may be its first onset. */
  private restoreEarlyKeys({ keys, judges }: { keys: CarriedEarlyKey[]; judges: Map<number, () => void> }) {
    this.assess.restoreEarlyKeys(keys);
    judges.forEach((judge, token) => this.pendingJudgements.set(token, judge));
  }

  /**
   * A wrong note, in both modes: BAD and the count at once, the note on the score only when the pass ends (see
   * revealBadNotes()), not to distract while playing. The on-screen keyboard never lights the keys the user plays,
   * right or wrong.
   */
  private showWrongNote(pitch: number, badNote = this.findBadNote(pitch)) {
    if (badNote) {
      this.pendingBadNotes.set(badNote.note, badNote.delta);
    }
    this.message.set("BAD");
    clearTimeout(this.badMessageTimer);
    this.badMessageTimer = setTimeout(() => this.message.set(""), 1000);
    this.state.wrongNotes.update((count) => count + 1);
  }

  /**
   * The score note under the cursor closest to `pitch`, of a hand the student plays, and how far from it the key
   * was (half tones). The other hand's notes are left alone: waiting for the right hand, a key was marked on a
   * left-hand note under the cursor (the cursor follows the other hand between the awaited onsets). None when no
   * note of such a hand is under the cursor: the key is still counted wrong.
   */
  private findBadNote(pitch: number): { note: GraphicalNote; delta: number } | undefined {
    const cursor = this.cursorService.cursor;
    if (!cursor) return undefined;
    const osmdNotes = (cursor.GNotesUnderCursor() as GraphicalNote[]).filter((note) => this.isStudentNote(note));
    let firstSourceNote: any;
    let closest: GraphicalNote | undefined;
    let closestDiff = Number.POSITIVE_INFINITY;
    const targetPitch = pitch - 12;

    for (const note of osmdNotes) {
      const sourceNote = (note as any)?.sourceNote;
      if (!sourceNote) {
        continue;
      }
      if (!firstSourceNote) {
        firstSourceNote = sourceNote;
      }
      const halfTone = sourceNote.Pitch?.getHalfTone() || 0;
      const diff = Math.abs(halfTone - targetPitch);
      if (diff < closestDiff) {
        closest = note;
        closestDiff = diff;
      }
    }

    if (!closest || firstSourceNote?.TremoloInfo != null) return undefined; // tremolo notes are not marked
    return { note: closest, delta: closest.sourceNote.halfTone - pitch + 12 };
  }

  /** Whether the student plays the hand of `note` (any hand while listening: the student may play along). */
  private isStudentNote(note: GraphicalNote): boolean {
    if (isListening(this.playConfiguration)) return true;
    const hand = this.scoreNoteHands.get(note);
    return hand !== undefined && handModeOfNote(this.playConfiguration, hand) !== 'app';
  }

  /** The notehead under the cursor that sounds `note` of `hand`, for timings() and findBadNote(). */
  private rememberScoreNote(note: Note, hand: string) {
    const graphical = (this.cursorService.cursor?.GNotesUnderCursor() as GraphicalNote[] | undefined)
      ?.find((g) => g.sourceNote?.halfTone === note.midi - 12);
    if (graphical) {
      this.scoreNotes.set(note, graphical);
      this.scoreNoteHands.set(graphical, hand);
    }
  }

  /**
   * The pass ended or was stopped: its notes played late (orange) or missed (gray), then its wrong
   * notes in red, each moved by how far off the key was.
   */
  private revealBadNotes() {
    for (const { note, timing } of this.assess.timings()) {
      const graphical = this.scoreNotes.get(note);
      if (graphical) {
        this.highlight(graphical, TIMING_COLORS[timing], 0);
      }
    }
    for (const [note, delta] of this.pendingBadNotes) {
      this.highlight(note, '#FF0000', delta);
    }
    this.pendingBadNotes.clear();
  }

  private highlight(note: GraphicalNote, color: string, delta: number) {
    try {
      note.setColor(color, {});
      (note as VexFlowGraphicalNote).getSVGGElement().style.transform = delta ? `translateY(${delta * this.verticalPixelShiftValue}px)` : '';
      this.highlightedBadNotes.add(note);
    } catch {
      // a note no longer rendered
    }
  }

  private unHighlightBadNote() {
    if (this.highlightedBadNotes.size === 0) return;

    for (const graphicalNote of this.highlightedBadNotes) {
      try {
        graphicalNote.setColor("black", {});
        (graphicalNote as VexFlowGraphicalNote).getSVGGElement().style.transform = "";
      } catch (e) {
        // Ignore errors
      }
    }

    this.highlightedBadNotes.clear();
  }



  /**
   * A note becomes due, in the transport callback: the pause decision is taken here, at once. The cursor and the
   * key lights go through Tone.Draw, at the frame the note sounds.
   */
  private handleNoteStart(hand: string, time: number, note: Note, liveStatus?: LiveStatus) {
    const pause = !!liveStatus?.shouldPause;
    if (pause) {
      this.isWaiting = true;
      this.audio.pauseForWait(time);
    }
    this.recorder.activity();
    this.audio.scheduleDraw(() => {
      this.endCountIn(); // no-op once done: the marks are only drawn when a pass ends or stops
      if (pause) {
        this.lightExpectedNotesOnKeyboard(liveStatus!);
      }
      this.cursorMayBeAdvance(note);
      this.rememberScoreNote(note, hand);
      this.keyboard.lightNoteOnKeyboard(hand, note);
    }, time);
  }

  private handleNoteEnd(hand: string, time: number, note: Note, liveStatus?: LiveStatus) {
    const pause = !!liveStatus?.shouldPause;
    if (pause) {
      this.isWaiting = true;
      this.audio.pauseForWait(time);
    }
    this.audio.scheduleDraw(() => {
      this.keyboard.removeMidiNoteFromKeyboard(note);
      if (pause) {
        this.lightExpectedNotesOnKeyboard(liveStatus!);
      }
    }, time);
  }

  private lightExpectedNotesOnKeyboard(liveStatus: LiveStatus) {
    if (liveStatus.expectations.size === 0) return;

    // Find oldest key using Math.min instead of looping
    const oldestKey = Math.min(...liveStatus.expectations.keys());
    const oldestValue = liveStatus.expectations.get(oldestKey);

    if (oldestValue) {
      for (const noteKey of oldestValue) {
        this.keyboard.lightNoteOnKeyboard(noteKey.hand, { midi: noteKey.midi, velocity: 255 } as Note);
      }
    }
  }

  async setOsmd(osmd: OpenSheetMusicDisplay): Promise<void> {
    this.state.osmd = osmd;
    // half tone pixel shift calculation
    this.verticalPixelShiftValue = this.state.osmd!.EngravingRules.StaffDistance / 2;
    // The cursor service keeps the cursor in view itself, scrolling only near the edges: OSMD's follow scrolled on
    // every step
    if (osmd.FollowCursor) {
      this.cursorService.follow = true;
      osmd.FollowCursor = false;
    }
    await this.cursorService.setup(osmd.cursor, this.playConfiguration.midi!);
  }

  tiltCursor(cursor: Cursor) {
    this.cursorService.tiltCursor(cursor);
  }



  private cursorMayBeAdvance(note: Note) {
    if (note.ticks > this.lastMidiEventTime) {
      this.cursorService.nextNote(note);
      this.lastMidiEventTime = note.ticks;
      return;
    }

  }

  public getAssess(): PlayerAssessService {
    return this.assess;
  }


  /** The 0-based index of the first bar played: scoreRange[0] is 1-based, 0 also meaning the first bar. */
  private firstMeasureIndex(): number {
    return Math.max(this.playConfiguration.scoreRange[0] - 1, 0);
  }

  private calculateStartTime() {
    return this.secondsAtTicks(this.rangeTicks().start);
  }

  private calculateEndTime() {
    return this.secondsAtTicks(this.rangeTicks().end);
  }

  /**
   * The selected measures in the MIDI, in ticks. The slider shows the written measures and the MIDI plays the
   * repeats out: the score's mapping says where they are played (see CursorService.rangeTicks(), #536). Before the
   * score is mapped, as many MIDI bars as the range has, from its first one, each in its own meter (counted from
   * the score's first bar, with a pickup in 1/4 a loop on a 3/4 bar lasted one beat, #489).
   */
  private rangeTicks(): { start: number; end: number } {
    const [start, end] = this.playConfiguration.scoreRange;
    const first = this.firstMeasureIndex();
    const mapped = this.cursorService.rangeTicks(first, Math.max(first, end - 2));
    if (mapped) return mapped;
    const header = this.playConfiguration.midi!.header;
    return { start: this.ticksAtMeasure(first, header), end: this.ticksAtMeasure(first + end - start, header) };
  }

  /** Seconds at MIDI `ticks` (timeFactor applied). */
  private secondsAtTicks(ticks: number): number {
    return this.playConfiguration.midi!.header.ticksToSeconds(ticks) * this.state.getTimeFactor();
  }

  /**
   * Where the MIDI content actually ends, in seconds (timeFactor applied): the end of its last note, the study
   * tracks and the accompaniment alike. 0 unless the selected range plays through the end of the score, so that
   * calculateEndTime()'s notated boundary stays for a range stopping earlier. The notated count comes from the
   * rendered score; before it is known, only the whole-score default range (which starts at 0) qualifies.
   */
  private midiContentEndSeconds(): number {
    const notated = this.cursorService.osmdMeasureCount;
    const rangeEndsTheScore = notated > 0
      ? this.playConfiguration.scoreRange[1] - 1 >= notated
      : this.playConfiguration.scoreRange[0] === 0;
    if (!rangeEndsTheScore) return 0;
    let end = 0;
    for (const midi of [this.playConfiguration.midi, this.playConfiguration.accompaniment]) {
      for (const track of midi?.tracks ?? []) {
        for (const note of track.notes) {
          end = Math.max(end, note.time + note.duration);
        }
      }
    }
    return end * this.state.getTimeFactor();
  }


  /** Where the bar of 0-based index `start` starts, in ticks: the bars before it, each in its own meter. */
  private ticksAtMeasure(start: number, midiHeader: Midi.Header): number {
    let timeSig: TimeSignatureEvent | undefined = midiHeader.timeSignatures[0];
    let timeSigIndex = 0;
    let elapsedTicks = 0;
    const timeSignatures = midiHeader.timeSignatures;
    const tsLength = timeSignatures.length;

    for (let i = 0; i < start; i++) {
      // Find the correct time signature index for current elapsed ticks
      while (
        timeSigIndex + 1 < tsLength
        && timeSignatures[timeSigIndex + 1].ticks <= elapsedTicks
      ) {
        timeSigIndex += 1;
      }

      timeSig = timeSignatures[timeSigIndex] || timeSig;
      const ts = reducedFraction(timeSig?.timeSignature[0] || 4, timeSig?.timeSignature[1] || 4)
      elapsedTicks += getStaveDurationTick(ts, midiHeader.ppq);
    }
    return elapsedTicks;
  }

  ngOnDestroy(): void {
    // Clear time counter interval
    if (this.timeCounterInterval) {
      clearInterval(this.timeCounterInterval);
      this.timeCounterInterval = undefined;
    }

    // Wrong notes: the BAD message timer, those collected and those shown
    clearTimeout(this.badMessageTimer);
    this.pendingBadNotes.clear();
    this.highlightedBadNotes.clear();

    // Stop audio playback and release score-scoped state
    this.releaseScoreSession();

    this.removeNoteListener();
  }

}
