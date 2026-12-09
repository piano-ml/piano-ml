# Socratic questions at the keyboard (coach design)

Status: implemented in PR #548 (part of the AI coach, issue #414). Decisions: answers are not saved; the card shows on any page; an A (A4, like a tuning fork) announces a question; the question is asked in the chat, not repeated in PianoML; the lowest A of the piano means "I don't know".

## 1. Why

A good piano teacher rarely gives the answer. They ask "Which key is a fifth above D?", "Play the chord this measure starts with", "Sing back... no, play back what you hear", and the student finds it **with their hands**. Typing "A" in a chat proves less than finding the A on the keys. At the piano, typing is also what breaks the practice.

Today the coach can only listen through a take of a score: `play`, then `wait_for_take_end`. It cannot ask a free question and hear the answer on the keys. This design adds **one generic primitive**: the teacher asks, the tab shows the question, the student answers on the keyboard, and the teacher gets back exactly what was played.

## 2. Principles

- **The app listens and reports; the teacher judges.** The tab returns the keys as played, in order, grouped into chords, with timing. Deciding whether "E♭" and "D♯" are the same answer, or whether a wrong answer shows a misunderstanding, is teaching, and stays with the assistant. An optional `check` gives the student instant ✓/✗ when the answer is unambiguous.
- **One tool, many exercises.** Note finding, intervals, chords and inversions, scale degrees, key signatures, ear training, reading from the score, rhythm tapping: all are the same shape (prompt, listen, report). No exercise-specific tools.
- **No new server state.** It runs in the browser like the other player tools, through the Remote coach bridge (`player:control`). Answers are not saved to the practice history.
- **Short waits, resumable.** MCP calls are request/response and the bridge caps a wait at 55 s. A question that isn't answered in time returns `answered: false` with its `questionId`; the teacher calls again with that id to keep waiting, without asking again (the `wait_for_take_end` pattern).
- **Two windows, two jobs.** The chat is the conversation: the question, the explanation, the hints. PianoML is the instrument: it shows that it is listening, the hint keys, the keys played and ✓/✗. The question is not written twice. An optional `prompt` of at most 80 characters can remind it beside the keyboard (useful when the PianoML tab is on the music stand and the chat on another device or in voice mode), shown as plain text, never HTML or a link.
- **No mouse, no typing.** The answer is on the keys, and so is "I don't know": the lowest A of the piano (A0), unless the question involves that key.

## 3. The tool: `ask_at_keyboard`

`runsIn: browser`, scope `player:control`, `timeoutSeconds` 55 (bridge wait = `timeoutSeconds` argument + 5).

**Description (for the contract):** "Ask the student a question they answer on their piano keyboard, and hear the answer: the prompt shows in their PianoML tab, they play, and you get the keys as played (in order, chords grouped, with timing). Use it to make them find things with their hands: a note, an interval, a chord, a scale degree, a passage played back by ear. You judge the answer; check only gives instant ✓/✗. Not while playing: stop first. Needs a MIDI keyboard (get_player_state)."

### Arguments

The validators of the contract take flat values only, so keys are written as the answers come back: separated by spaces, the keys of a chord joined with `+` (`"C4 E4+G4"` is C4, then E4 and G4 together).

| Argument | Type | Meaning |
|---|---|---|
| `prompt` | string, 1..80, optional | A short reminder of the question, beside the keyboard. The question itself is asked in the chat. |
| `expect` | `note` \| `chord` \| `notes` \| `any` (default `notes`) | When the answer is complete: `note` on the first key; `chord` when the first group of keys held together is released, or 1.5 s after it; `notes` after `count` keys or groups, or `silenceMs` after the last key; `any` on any key (a "ready?" signal). |
| `count` | integer 1..16 | `notes` only: how many keys or chords make the answer. |
| `silenceMs` | integer 500..5000 (default 1500) | `notes` without `count`: the pause that ends the answer. |
| `playFirst` | string (keys) | Played by the app before listening, one group per beat: ear training, "play back what you hear". A **Hear it again** button replays it. |
| `bpm` | integer 40..160 (default 80) | The pace of `playFirst`. |
| `highlight` | string (keys) | Keys lit on the on-screen keyboard as a hint. |
| `from`, `to` | key names | The part of the keyboard to show (at least an octave). |
| `checkKeys` | string (keys) | Optional expected answer: the tab shows ✓/✗ when the answer completes, and the result says `correct`. |
| `checkMatch` | `exact` \| `pitchClass` \| `ordered` (default `exact`) | `exact`: the same keys, any order. `pitchClass`: the same note names in any octave. `ordered`: the same keys in this order. |
| `series` | string, at most 12 items | A drill run on the tablet: items separated by `|`, each `label = keys` (`"D = D4 | F# = F#4"`). The label shows on the card with the progress (`D  2/5`); each answer is checked at once (✓/✗), the next item follows after 0.7 s, and the result gives every answer in one call. Defaults: `expect: note`, `checkMatch: pitchClass`. |
| `timeoutSeconds` | integer 5..50 (default 30) | How long to wait in this call, `playFirst` included. |
| `questionId` | string | Keep waiting for a question already asked (after `answered: false`); every other argument is then ignored. |

### Result

```json
{
  "questionId": "q7",
  "answered": true,
  "gaveUp": false,
  "played": [
    { "keys": ["E4", "G4", "C5"], "atMs": 0, "heldMs": 820 },
    { "keys": ["F4"], "atMs": 1310, "heldMs": 240 }
  ],
  "summary": "E4+G4+C5 F4",
  "pitchClasses": ["C", "E", "F", "G"],
  "firstKeyAfterMs": 2140,
  "correct": null
}
```

- `played`: the groups in order. Keys pressed within 80 ms of each other form one group. `atMs` counts from the first key, `heldMs` from press to release of the group's first key.
- `firstKeyAfterMs`: how long the student thought before playing. A teacher reads hesitation too.
- `correct`: `true` or `false` with `check`, else null.
- Not answered in time: `{ "questionId": "q7", "answered": false }`; call again with `questionId`.
- The student pressed the lowest A or **I don't know**: `{ "questionId": "q7", "answered": true, "gaveUp": true, "played": [] }`.

### Errors

- `NO_ACTIVE_PLAYER`: no tab with Remote coach on, as for the other player tools.
- `NO_MIDI_INPUT`: no keyboard connected. Ask in the chat instead, or (phase 2) let them tap the on-screen keyboard.
- `BUSY`: another question is pending (one at a time; asking anew replaces nothing). A question stops the playback itself.
- `QUESTION_NOT_FOUND`: an unknown or finished `questionId`.
- `AUDIO_LOCKED`: `playFirst` before the browser allowed sound; the student presses Start playback.
- `INVALID_ARGUMENT`: a bad key name, `count` without `notes`, and so on.

## 4. In the student's tab

A small card at the bottom of the current page (workbench or not; no score needs to be open). The question is in the chat, so the card is about the instrument only:

```
┌──────────────────────────────────────────────────────┐
│ ● Listening…   a fifth above D?                  ✓   │   ← indicator, optional reminder, verdict
│ ▁▁█▁█▁▁█▁█▁█▁▁  hint keys in blue, played in green   │
│        [ Hear it again ]  [ I don't know ] or the lowest A │
└──────────────────────────────────────────────────────┘
```

- A soft A4 announces it, like a tuning fork (not when `playFirst` plays), so a student reading the chat knows the keys are listened to now.
- Played keys light up as they're played, so the student sees what the teacher will see.
- The lowest A of the piano, the button, or Esc means I don't know.
- It closes when the answer completes (after ✓/✗ for a moment), on I don't know, or when the teacher asks the next question.
- While a question is pending, playback is stopped, so the assessment hears nothing.

## 5. The workflow

```
Teacher (assistant)            PianoML server (bridge)        Student's tab                 Student
       │ asks the question in the chat ─────────────────────────────────────────────────────► reads
       │ get_player_state ───────────► │ ───────────────────────► │  midiInput: connected
       │ ask_at_keyboard(expect,       │                          │
       │   checkKeys?) ──────────────► │ ───────────────────────► │  A4, "Listening…" ───────►  hears
       │                               │                          │  (plays playFirst)          thinks
       │                               │                          │ ◄──── keys ─────────────── plays
       │ ◄──── played, correct ─────── │ ◄─────── answer ──────── │  ✓/✗, card closes
       │ (no answer in 30 s:           │                          │
       │  answered:false ─► ask_at_keyboard(questionId) again)    │
       │                                                          │
       │ judges, then: praise and the next question, or a hint and the same question again
```

### The Socratic loop

1. **Find out where the student is.** One easy question they will get right (confidence first).
2. **Ask one question at a time**, each a small step from the last: D, then a fifth above D, then the D major chord, then its first inversion.
3. **On a wrong answer, never give the answer.** Climb the hint ladder, one step per attempt:
   1. Rephrase, or ask a smaller question ("How many half steps in a fifth?", answered on the keys with `expect: notes`).
   2. Narrow it down with `from` and `to`. The hint and answer keys stay on the keyboard, and a key played outside it widens it to that octave, so every key played shows.
   3. Light the starting key with `highlight`.
   4. Play it with `playFirst` and ask them to play it back.
   5. Only then show it (highlight the answer) and ask them to play it, so the hands still find it.
4. **On a right answer, ask why**, briefly ("How did you find it?"), then go one step further. Mention a fast answer (`firstKeyAfterMs`) as progress.
5. **Bring it back to the music.** Tie the concept to the piece being practiced: "Measure 5 starts with that chord: find it" (with `get_passage`), then `open_score` and play the passage.

### Exercise shapes (all with the same tool)

| Exercise | Call |
|---|---|
| Find a note | `expect: note`, `checkKeys: "A4"`, `checkMatch: pitchClass` |
| Interval above a note | `highlight: "D4"`, `expect: note` |
| Build a chord or an inversion | `expect: chord`, `checkKeys: "D4+F#4+A4"`, `checkMatch: pitchClass` |
| Scale, up one octave | `expect: notes`, `count: 8`, `checkKeys: "G3 A3 B3 C4 D4 E4 F#4 G4"`, `checkMatch: ordered` |
| Key signature ("which notes are sharp in G major?") | `expect: notes` without `count`, judged by the teacher |
| Ear training: play back | `playFirst: "C4 G4"`, `expect: notes`, `count: 2` |
| Chord quality by ear | `playFirst` a chord; the student plays its root, or it in another key |
| Reading from the score | `get_passage`, then "Play the first chord of measure 5" with `expect: chord` |
| Rhythm | "Tap this rhythm on any key": `expect: notes`, `count: n`, judged on `atMs` |
| Ready? | `expect: any` ("Press a key when your hands are in position") |

## 6. Instructions

As added to `coach/instructions.md` (and the prompts):

```
Questions at the keyboard (ask_at_keyboard, with a MIDI keyboard):
- Teach by asking: ask in the chat, then listen with ask_at_keyboard while I find the notes,
  intervals and chords with my hands, one small step at a time, starting with one I will get
  right. Tell me once that the lowest A means "I don't know". Tie it back to my piece.
- On a wrong answer, never give it away: rephrase or ask a smaller question, then narrow the
  keyboard (from, to), then light a starting key (highlight), then play it for me to play back
  (playFirst), and only then show it. On a right answer, ask me briefly how I found it.
```

## 7. Without a MIDI keyboard

- Phase 1: `NO_MIDI_INPUT`, and the teacher asks in the chat instead (the instructions already cover a missing keyboard).
- Phase 2: the on-screen keyboard accepts taps and clicks while a question is pending, so a tablet without a piano can answer. It's display-only today: this needs pointer input on its keys.

## 8. Implementation plan

1. **Contract:** `ask_at_keyboard` in `openapi/coach-tools.json` (31 tools: update the count in the tests and the spec), `npm run coach:tools`.
2. **Browser:**
   - a `KeyQuestionService` that listens with `MidiService.addNoteListener`, groups keys within 80 ms, decides completion per `expect`, applies `check`, and keeps one pending question with its id;
   - a `QuestionCardComponent` in the layout (any page) with the on-screen keyboard and the two buttons;
   - a public `PlayerAudioService.playKeys(groups, bpm)` for `playFirst` (the synth's `noteOn` is private today);
   - the executor in `tool-registry.ts`, wired the way `wait_for_take_end` is.
3. **Server:** nothing beyond the contract: browser tools go through the bridge.
4. **Instructions:** section 6, synced to the five prompts and the spec, as usual.
5. **Tests:**
   - `KeyQuestionService` (grouping, each `expect`, `check` modes, timeout and resume, I don't know, BUSY while playing);
   - argument validation (key names, `count` with `notes` only);
   - the card (prompt as text, keys lit, buttons);
   - the MCP player tools test with the new tool through the bridge.
6. **Manual:** a lesson with a real assistant and a MIDI keyboard: find the notes of a chord, a hint ladder to the end, ear training with `playFirst`.

Translations: the card has two buttons and an aria label, so three strings in 11 locales.

### A series (drill)

```json
{ "questionId": "q3", "answered": true, "gaveUp": false, "correctCount": 4, "total": 5,
  "series": [ { "label": "D", "expected": "D4", "played": "D5", "correct": true, "firstKeyAfterMs": 900 }, ... ] }
```

Socratic steps adapt to each answer, so they stay one call each. A drill doesn't adapt: running it on the tablet saves one assistant turn (1 to 3 s) per item, and the student keeps a steady pace. I don't know (or the lowest A) during a series ends it, with the answers so far.

### Sound

The A that announces a question and `playFirst` go to the student's MIDI output when there is one, so they come out of the piano, in its sound, with no browser permission needed first (no `AUDIO_LOCKED`); otherwise through the app's synth.

## 9. Decisions

1. Answers are not saved: no theory history.
2. The card shows on any page (it lives in the Remote coach host, in the app root).
3. An A announces each question (A4, soft), except when `playFirst` plays the question itself.
