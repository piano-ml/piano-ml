# The PianoML AI coach

PianoML turns the AI assistant a student already uses into a **Socratic piano teacher**. The assistant runs anywhere: an MCP host such as Claude, Le Chat or ChatGPT, on a phone or computer, by chat or by voice. It connects to PianoML through MCP. It reads the student's practice history, reads the music, drives the player in the student's PianoML tab, and asks questions the student **answers on the piano keyboard**.

This page describes what is built, with diagrams: the devices, the engineering, the current state, the logic, the UX and the teaching method. Issue #414; PR #548 for the teacher layer.

**The texts the assistant receives:**

| What | File | Role |
|---|---|---|
| Server instructions | [`backend/src/main/resources/coach/instructions.md`](backend/src/main/resources/coach/instructions.md) | The teaching method, sent at connection; also the preamble of every prompt |
| Prompts | [`openapi/coach-prompts.json`](openapi/coach-prompts.json) | Six ready-made openings: `coach_start`, `review_progress`, `practice_piece`, `warm_up`, `find_new_piece`, `teach_topic` |
| Tools | [`openapi/coach-tools.json`](openapi/coach-tools.json) | The 31 tools: names, descriptions, input schemas, scopes, where they run |

**Specifications and guides:**
- [`docs/coach-external-harness.md`](docs/coach-external-harness.md): the specification (tools in §4, prompts in §5)
- [`docs/coach-key-questions.md`](docs/coach-key-questions.md): questions answered at the keyboard
- [`docs/coach-oauth-design.md`](docs/coach-oauth-design.md): sign-in for hosted assistants
- [`docs/coach-getting-started.md`](docs/coach-getting-started.md): the user guide
- [`docs/coach-mcp-setup.md`](docs/coach-mcp-setup.md): developer setup

---

## Contents

1. [Devices](#1-devices)
2. [Engineering](#2-engineering)
3. [As is](#3-as-is)
4. [Logic](#4-logic)
5. [UX](#5-ux)
6. [Socratic teaching](#6-socratic-teaching)
7. [Remember: 5, 6 and 7](#7-remember-5-6-and-7)
8. [Tests](#8-tests)

---

## 1. Devices

### 1.1 Three devices, one job each

```mermaid
flowchart LR
    subgraph Room["The student's room"]
        direction TB
        Piano["🎹 Digital piano or MIDI keyboard<br/>the student answers by playing<br/>its speakers make the sound"]
        Tablet["📱 Tablet or laptop on the music stand<br/>PianoML in the browser, Remote coach on<br/>score, takes, keys lit, ✓ ✗"]
        Phone["💬 Phone or computer<br/>the AI assistant, chat or voice<br/>the teacher's words"]
    end
    subgraph Cloud["Internet"]
        Host["AI host<br/>Claude, Le Chat, ChatGPT..."]
        API["api.pianoml.org<br/>MCP server + bridge"]
    end
    Piano <-->|"USB or Bluetooth MIDI<br/>keys in, coach sounds out"| Tablet
    Phone <-->|"conversation"| Host
    Host <-->|"MCP over HTTPS"| API
    API <-->|"WebSocket /coach/ws"| Tablet
```

### 1.2 What travels where

```mermaid
flowchart TB
    subgraph Words["Words: phone ↔ assistant"]
        W1["Questions, explanations, hints, praise"]
        W2["Voice mode: hands stay on the keys"]
    end
    subgraph Music["Music: piano ↔ tablet"]
        M1["Keys played → assessment, answers"]
        M2["The announcing A, ear-training notes → piano MIDI out"]
    end
    subgraph Data["Data: assistant ↔ PianoML"]
        D1["History, score, passage, notes"]
        D2["Player commands, take results, answers at the keyboard"]
    end
    Words -.->|"never duplicated on the tablet"| Music
    Data --> Words
    Music --> Data
```

### 1.3 Device requirements

```mermaid
flowchart TD
    Start{"Which device on the music stand?"} -->|"Android tablet, Chrome or Edge"| OK["✅ Web MIDI: PianoML hears the piano"]
    Start -->|"Windows, macOS, Linux, ChromeOS<br/>Chrome or Edge"| OK
    Start -->|"iPad or iPhone, any browser"| KO["❌ No Web MIDI<br/>the coach can talk and drive the player<br/>but cannot hear the keys"]
    Start -->|"Safari on a Mac"| KO
    OK --> Out{"Piano also enabled as a MIDI output?"}
    Out -->|"yes"| Sound1["The coach's notes come out of the piano<br/>no Start playback click needed"]
    Out -->|"no"| Sound2["The coach's notes come from the tablet<br/>one Start playback click first"]
    OK --> Awake["While Remote coach is on: Screen Wake Lock<br/>the tablet does not sleep mid-lesson"]
```

---

## 2. Engineering

### 2.1 Architecture overview

```mermaid
flowchart LR
    Host["MCP host<br/>(the assistant)"]
    subgraph Backend["Spring Boot backend"]
        MCP["/mcp<br/>stateless Streamable HTTP"]
        OAuth["/oauth/* and /.well-known/*<br/>authorization server"]
        Account["/account/grants<br/>/account/coach-notes"]
        Bridge["PlayerBridge<br/>/coach/bridge/ticket, /coach/ws"]
        DB[("PostgreSQL<br/>coach_* tables")]
        S3[("S3<br/>score zips: score.musicxml")]
    end
    subgraph Browser["Student's PianoML tab (Angular)"]
        Remote["Remote coach<br/>RemoteBridgeService"]
        Registry["CoachToolRegistry<br/>browser tools"]
        Workbench["Workbench + player<br/>assessment"]
        Card["Question card"]
    end
    Host -->|"Bearer pml_..."| MCP
    Host -->|"sign in"| OAuth
    MCP --> DB
    MCP --> S3
    MCP --> Bridge
    Bridge <-->|"commands and results"| Remote
    Remote --> Registry
    Registry --> Workbench
    Registry --> Card
    Account --> DB
    OAuth --> DB
```

### 2.2 One MCP call, inside the server

```mermaid
flowchart TD
    A["POST /mcp<br/>tools/call name + arguments"] --> B{"McpSecurityConfig<br/>valid pml_ token?"}
    B -->|"no"| B1["401 + WWW-Authenticate<br/>resource_metadata, scopes"]
    B -->|"yes"| C["GrantPrincipal<br/>user, grant, client name, scopes"]
    C --> D["CoachToolDispatcher"]
    D --> E{"Tool in the contract?<br/>coach-tools.json"}
    E -->|"no"| E1["UNKNOWN_TOOL"]
    E -->|"yes"| F{"Scopes granted?"}
    F -->|"no"| F1["FORBIDDEN_SCOPE"]
    F -->|"yes"| G{"CoachArgumentValidator<br/>schema: types, enums, lengths"}
    G -->|"no"| G1["INVALID_ARGUMENT"]
    G -->|"yes"| H{"CoachRateLimiter<br/>60 calls a minute per grant"}
    H -->|"over"| H1["RATE_LIMITED"]
    H -->|"ok"| I{"runsIn"}
    I -->|"server"| J["Tool handler<br/>GetContextTool, GetPassageTool, ..."]
    I -->|"browser"| K["BrowserToolHandlers<br/>→ PlayerBridge"]
    J --> L["CoachAuditService<br/>name, outcome, duration"]
    K --> L
    L --> M["Result envelope<br/>ok + data, or code + message"]
```

### 2.3 Connecting an assistant by signing in (OAuth)

```mermaid
sequenceDiagram
    autonumber
    participant H as MCP host
    participant API as api.pianoml.org
    participant U as Student (browser)
    H->>API: POST /mcp (no token)
    API-->>H: 401, WWW-Authenticate: resource_metadata=...
    H->>API: GET /.well-known/oauth-protected-resource/mcp
    H->>API: GET /.well-known/oauth-authorization-server
    alt client metadata document
        H->>API: client_id is a URL (fetched, checked)
    else dynamic registration
        H->>API: POST /oauth/register
    end
    H->>U: open /oauth/authorize (PKCE)
    U->>API: log in, consent page /coach/authorize
    Note over U,API: who asks, what it may do<br/>practice:read, scores:read,<br/>player:control, notes:write
    U->>API: Allow (some scopes may be unticked)
    API-->>H: redirect with code
    H->>API: POST /oauth/token (code + verifier)
    API-->>H: access token pml_... + refresh token
    H->>API: POST /mcp, Bearer pml_...
```

### 2.4 Connecting with an access token

```mermaid
sequenceDiagram
    participant U as Student
    participant App as PianoML account page
    participant API as Backend
    participant H as MCP host (Cursor, VS Code...)
    U->>App: New access: name, scopes, expiry
    App->>API: POST /account/grants
    API-->>App: token pml_<grant>_<secret>, shown once
    Note over API: only SHA-256(secret) is stored
    U->>H: paste URL + header Authorization: Bearer pml_...
    H->>API: POST /mcp
```

### 2.5 A browser tool through the bridge, across instances

```mermaid
sequenceDiagram
    autonumber
    participant H as MCP host
    participant I1 as Backend instance A
    participant DB as coach_command / coach_presence
    participant I2 as Backend instance B (holds the socket)
    participant T as PianoML tab
    T->>I2: POST /coach/bridge/ticket (cookie session)
    T->>I2: WebSocket /coach/ws, first message: the ticket
    I2->>DB: coach_presence: tab, instance, last focus
    H->>I1: tools/call ask_at_keyboard
    I1->>DB: insert command (tool, args, PENDING)
    loop every 300 ms while it holds sockets
        I2->>DB: pending commands for my tabs?
    end
    I2->>T: command over the socket
    T->>T: CoachToolRegistry runs it<br/>(KeyQuestionService listens to the keys)
    T->>I2: result
    I2->>DB: command DONE + result
    I1->>DB: waits for the result (timeoutSeconds + 5 s)
    I1-->>H: result envelope
```

### 2.6 How long the bridge waits

```mermaid
flowchart LR
    A["Browser tool call"] --> B{"wait_for_take_end<br/>or ask_at_keyboard<br/>or wait: true?"}
    B -->|"yes"| C["timeoutSeconds argument + 5 s<br/>default 30 + 5"]
    B -->|"no"| D["The tool's timeoutSeconds<br/>from the contract"]
    C --> E["MCP request timeout 70 s"]
    D --> E
```

### 2.7 Data model

```mermaid
erDiagram
    USER ||--o{ COACH_GRANT : "allows"
    USER ||--o{ COACH_NOTE : "is described by"
    USER ||--o{ COACH_PRESENCE : "has tabs"
    USER ||--o{ COACH_COMMAND : "receives"
    COACH_GRANT ||--o{ COACH_AUDIT : "is audited"
    COACH_GRANT ||--o{ COACH_OAUTH_TOKEN : "is refreshed by"
    COACH_OAUTH_CLIENT ||--o{ COACH_OAUTH_REQUEST : "asks"
    COACH_OAUTH_REQUEST ||--o| COACH_OAUTH_CODE : "becomes"
    USER ||--o{ COACH_WS_TICKET : "opens sockets with"
    COACH_GRANT {
        uuid id
        uuid user_id
        string name
        string kind "pat or oauth"
        string secret_hash
        string scopes
        datetime expires_at
        datetime revoked_at
    }
    COACH_NOTE {
        uuid id
        uuid user_id
        string text "at most 500, 50 per user"
        string client_name
        datetime created_at
    }
    COACH_PRESENCE {
        uuid tab_id
        uuid user_id
        string instance
        datetime last_focus_at
    }
    COACH_COMMAND {
        uuid id
        uuid tab_id
        string tool
        string args
        string status
        string result
    }
```

All rows go away with their user (`ON DELETE CASCADE`). Practice sessions and takes live in the existing practice tables; their measure numbers are printed measures for sessions recorded from December 2026 on (see [4.9](#49-measure-numbers-printed-not-midi-bars)).

### 2.8 Frontend services

```mermaid
classDiagram
    class RemoteCoachService {
        state: off, connecting, on, error
        on()
        ask()
    }
    class RemoteBridgeService {
        enable()
        disable()
        audioLocked
    }
    class CoachToolRegistry {
        call(name, args)
    }
    class PlayerTools {
        getPlayerState()
        configurePractice(args)
        play(args)
        stop()
        waitForTakeEnd(args)
        -report(full)
    }
    class SelectionTools {
        openScore()
        openExercise()
        navigate()
    }
    class KeyQuestionService {
        ask(args)
        giveUp()
        replay()
    }
    class AnswerCollector {
        down(midi, at)
        up(midi, at)
        tick(now)
        played()
    }
    class KeyQuestionView {
        view: signal
        connect(actions)
    }
    class QuestionCardComponent
    class ScreenWakeLock {
        set(on)
    }
    class PlayerAssessService {
        snapshot()
        mistakes()
        -measureOf(note)
    }
    class TakeMistakeLog {
        expected()
        hit()
        wrongKey()
        summary()
    }
    class PlayerAudioService {
        playKeys(groups, bpm)
        canPlayKeys()
    }
    RemoteCoachService --> RemoteBridgeService : loads lazily
    RemoteBridgeService --> CoachToolRegistry
    CoachToolRegistry --> PlayerTools
    CoachToolRegistry --> SelectionTools
    CoachToolRegistry --> KeyQuestionService
    KeyQuestionService --> AnswerCollector
    KeyQuestionService --> KeyQuestionView
    KeyQuestionService --> PlayerAudioService
    KeyQuestionService --> PlayerTools : stop
    QuestionCardComponent --> KeyQuestionView
    PlayerAssessService --> TakeMistakeLog
```

### 2.9 What is in the first download

```mermaid
flowchart TB
    subgraph Initial["Initial bundle (~672 kB, unchanged by the coach)"]
        RC["RemoteCoachComponent (app root)"]
        RCS["RemoteCoachService"]
        KQV["KeyQuestionView (signals only)"]
        WL["ScreenWakeLock"]
    end
    subgraph Lazy["Loaded when needed"]
        RB["RemoteBridgeService + tools<br/>when Remote coach is turned on"]
        KQS["KeyQuestionService + AnswerCollector"]
        QC["QuestionCardComponent + pianokeys<br/>@defer, with the first question"]
        WB["Workbench, player, audio engine"]
    end
    RC --> RCS
    RC --> KQV
    RC --> WL
    RCS -.->|"dynamic import"| RB
    RB --> KQS
    KQS --> KQV
    RC -.->|"@defer when a question shows"| QC
    KQS --> WB
```

The card's state is kept apart from the service, in `KeyQuestionView`. A first version imported the card directly in the app root, which pulled the player and its audio into the first download (2.77 MB, build failed).

### 2.10 One contract, many copies

```mermaid
flowchart LR
    Tools["openapi/coach-tools.json"] -->|"Maven resource"| BT["backend classpath<br/>coach/coach-tools.json"]
    Tools -->|"npm run coach:tools"| FT["frontend<br/>tools.generated.json"]
    Tools -.->|"descriptions verbatim"| Spec["docs/coach-external-harness.md §4"]
    Ins["coach/instructions.md"] -->|"server instructions"| MCPI["MCP initialize"]
    Ins -->|"preamble, word for word"| Prompts["openapi/coach-prompts.json<br/>6 prompts"]
    Ins -.->|"PREAMBLE"| Spec5["spec §5"]
    Prompts --> MCPP["MCP prompts/list, prompts/get"]
    Prompts --> GET["GET /coach/prompts<br/>Connect page cards"]
    T1["CoachPromptTest"] -.->|"every prompt = instructions + task"| Prompts
    T2["CoachMcpPracticeToolsTest"] -.->|"MCP tools = contract, 31, no vendor name"| Tools
```

---

## 3. As is

### 3.1 The 31 tools

```mermaid
mindmap
  root((31 tools))
    Context
      get_context
        level, last 3 sessions, notes, tab ready
    practice:read
      get_practice_summary
      get_practice_calendar
      list_practiced_items
      get_item_progress
      get_weak_spots
      get_key_stats
      get_practice_sessions
      get_practice_session
    scores:read
      search_scores
      get_score
      get_score_harmony
      get_passage
      get_score_videos
      list_my_scores
      get_composer
      browse_library
      recommend_scores
    player:control
      get_player_state
      list_exercises
      open_score
      open_exercise
      configure_practice
      play
      stop
      wait_for_take_end
      get_current_session
      navigate
      ask_at_keyboard
    notes:write
      save_coach_note
      delete_coach_note
```

### 3.2 The six prompts

```mermaid
mindmap
  root((Prompts))
    coach_start
      greet, where I stand, one thing today
    review_progress
      days
      review, one encouragement, one goal
    practice_piece
      piece
      weakest passage in short loops
    warm_up
      minutes
      scales and arpeggios for my keys
    find_new_piece
      wish
      three suggestions, open the chosen one
    teach_topic
      topic
      a lesson by questions on the keys
```

Each prompt is [the instructions](backend/src/main/resources/coach/instructions.md), a blank line, then its task: [`openapi/coach-prompts.json`](openapi/coach-prompts.json).

### 3.3 What the assistant receives at connection

```mermaid
pie showData
    title Connect-time context, characters
    "Tool descriptions" : 8462
    "Input schemas" : 10801
    "Tool names and JSON framing" : 1824
    "Instructions" : 4379
```

About 25.5k characters, roughly 6.4k tokens. Results matter more over a lesson: after `get_player_state`, the player tools answer with only what changed, about half a full state per take.

### 3.4 How it was built

```mermaid
timeline
    title PR #548, the teacher layer
    Loops and flow : rules on loop passes, flow vs accuracy, printed measures, ending a session
    One call opening : get_context returns the last 3 sessions, one text for instructions and preamble
    See, know, keep : get_passage, lastTake.mistakes, coach notes, library tools merged
    Printed measures : new sessions count measures as printed
    Trim : Facts section and repeated descriptions removed
    Keyboard questions : design, then ask_at_keyboard, chat speaks and PianoML listens, lowest A
    Three devices : wake lock, sound through the piano, fewer turns, series, compact results, voice and Socratic rules, teach_topic
```

---

## 4. Logic

### 4.1 The Remote coach switch

```mermaid
stateDiagram-v2
    [*] --> Unavailable : no grant with the player scope
    Unavailable --> Off : a player grant exists
    Off --> Confirming : click the switch, or ?remoteCoach=1
    Confirming --> Off : cancel
    Confirming --> Connecting : confirm
    Connecting --> On : socket open, presence written
    Connecting --> Error : refused, network
    Error --> Connecting : retry
    On --> Off : click, reload, log out
    On --> Connecting : socket lost
    state On {
        [*] --> Idle
        Idle --> RunningTool : command
        RunningTool --> Idle : result sent
    }
    note right of On : Screen Wake Lock held<br/>while On or Connecting
```

### 4.2 Opening a lesson

```mermaid
flowchart TD
    A["get_context"] --> B{"Sessions?"}
    B -->|"none"| C["Welcome<br/>ask: what to play, how long playing,<br/>keyboard connected?"]
    C --> C1["recommend_scores or a low grade search"]
    B -->|"some"| D["Greet from where I left off<br/>piece, how long ago, what was assigned"]
    D --> E{"A note says what I learned?"}
    E -->|"yes"| F["One quick question at the keyboard<br/>retrieval"]
    E -->|"no"| G
    F --> G{"Did I ask for something?"}
    G -->|"yes"| H["Do it"]
    G -->|"no"| I["Propose one thing today, ask first"]
    H --> J{"Time to practice?"}
    I --> J
    J -->|"yes"| K["Plan: warm-up, hard part, something enjoyable<br/>sometimes a stale piece"]
```

### 4.3 A take in one call

```mermaid
sequenceDiagram
    participant A as Assistant
    participant T as PianoML tab
    participant P as Piano
    A->>A: says what to play (in the chat)
    A->>T: configure_practice(from, to, tempoPercent, hands, play: true, wait: true)
    T->>T: set range, tempo, hands, play from the range start
    P-->>T: the student plays
    T->>T: assessment, take recorded, mistakes
    T-->>A: ended, state: only what changed + lastTake (+ mistakes)
    A->>A: what went well, then one thing to fix
```

Before: `configure_practice`, then `play`, then `wait_for_take_end`, three assistant turns.

### 4.4 Compact results

```mermaid
flowchart TD
    A["Player tool returns"] --> B{"get_player_state,<br/>or first report?"}
    B -->|"yes"| C["Full PlayerState<br/>becomes the baseline"]
    B -->|"no"| D["Compare every field<br/>with the last report"]
    D --> E["playing, always"]
    D --> F["each field that changed<br/>lastTake when it is a new take"]
    E --> G["Compact answer"]
    F --> G
    G --> H["New baseline"]
```

### 4.5 When a take ends

```mermaid
flowchart TD
    A["wait_for_take_end<br/>or play/configure with wait"] --> B{"Playing?"}
    B -->|"no"| C["ended: true at once"]
    B -->|"yes"| D["Poll every 200 ms"]
    D --> E{"Stopped, or a new lastTake?<br/>(new start time: two loop passes<br/>can have the same counts)"}
    E -->|"yes"| F["ended: true"]
    E -->|"no, time is up"| G["ended: false<br/>call again"]
    F --> H{"Loop on?"}
    H -->|"yes"| I["Playback goes on:<br/>one pass = one take"]
```

### 4.6 A question at the keyboard

```mermaid
stateDiagram-v2
    [*] --> Checking : ask_at_keyboard
    Checking --> Refused : no MIDI input / bad key / BUSY / AUDIO_LOCKED
    Checking --> Stopping : the player is playing
    Stopping --> Announcing
    Checking --> Announcing
    Announcing --> PlayingFirst : playFirst
    Announcing --> Listening : A4 sounds (MIDI out or synth)
    PlayingFirst --> Listening : keys during it ignored
    Listening --> Listening : keys light up on the card
    Listening --> Complete : the answer is complete (expect)
    Listening --> GaveUp : lowest A, button, Esc
    Listening --> Waiting : timeoutSeconds passed
    Waiting --> Listening : ask_at_keyboard(questionId)
    Complete --> Verdict : ✓ ✗ with checkKeys
    Verdict --> [*] : card closes after 1.5 s
    GaveUp --> [*] : gaveUp true
```

### 4.7 When an answer is complete

```mermaid
flowchart TD
    K["Key down at t"] --> G{"Within 80 ms of the last group,<br/>or a chord still held?"}
    G -->|"yes"| J["Joins that group (a chord)"]
    G -->|"no"| N["New group"]
    J --> X{"expect"}
    N --> X
    X -->|"note, any"| D1["Complete on the first key"]
    X -->|"chord"| D2{"All its keys released,<br/>or 1.5 s since it began?"}
    X -->|"notes + count"| D3{"count groups, and the last one closed?"}
    X -->|"notes"| D4{"silenceMs since the last key?"}
    D2 -->|"yes"| R["Result: keys per group, atMs, heldMs,<br/>summary 'E4+G4+C5 F4', pitchClasses,<br/>firstKeyAfterMs, correct"]
    D3 -->|"yes"| R
    D4 -->|"yes"| R
    D1 --> R
```

### 4.8 A series, a drill on the tablet

```mermaid
sequenceDiagram
    participant A as Assistant
    participant T as Tablet
    participant P as Piano
    A->>T: ask_at_keyboard(series: "D = D4 | F# = F#4 | A = A4")
    T->>P: A4 (listening)
    loop each item
        T->>T: card: "D  1/3"
        P-->>T: a key
        T->>T: ✓ or ✗ (any octave by default)
        T->>T: 0.7 s, next item
    end
    T-->>A: correctCount 2/3, every answer, thinking times
    A->>A: one real question about the one that failed
```

### 4.9 Measure numbers: printed, not MIDI bars

```mermaid
flowchart LR
    subgraph Before["Before (history until Dec 2026)"]
        M1["note.bars in the MIDI<br/>repeats played out,<br/>pickups and endings as bars"] --> W1["Measure 30 in history<br/>= somewhere else on the score"]
    end
    subgraph Now["Now"]
        N1["MIDI note ticks"] --> N2["cursor mapping<br/>midiTicksToOsmdCursorIndex"]
        N2 --> N3["osmdMeasure + 1<br/>the printed measure"]
        N3 --> W2["Weak spots, item progress, summary,<br/>slider, configure_practice, get_passage:<br/>the same numbers"]
    end
    R1["Ranges: CursorService.rangeTicks<br/>first pass of the first measure<br/>to the end of the next pass of the last"] --> W2
```

### 4.10 From the keys to `lastTake.mistakes`

```mermaid
flowchart LR
    MIDI["MIDI key"] --> AS["PlayerAssessService<br/>wait mode or play-along"]
    AS -->|"expected, hit, late per hand"| ML["TakeMistakeLog"]
    AS -->|"wrong key + notes due"| ML
    AS -->|"early key taken by its note"| ML
    AS -->|"play-along offset in ms"| ML
    ML --> SUM["summary:<br/>hands, 5 wrong keys with the nearest note,<br/>timing early, late, meanOffsetMs"]
    SUM --> REC["Recorder: lastMistakes<br/>(browser only, never saved)"]
    REC --> LT["PlayerState.lastTake.mistakes"]
    LT --> A["Assistant: F for F# is the key signature,<br/>a neighbour key is a finger"]
```

### 4.11 Reading a passage

```mermaid
flowchart LR
    A["get_passage(slug, from, to ≤ 8 measures)"] --> B["S3: score zip"]
    B --> C["score.musicxml"]
    C --> D["DOM parse<br/>DTD and external entities never loaded"]
    D --> E["Measures in list order<br/>(the player's numbering)"]
    E --> F["Per staff and voice:<br/>F#5-3:h. // A4:h.<br/>G2+D3:h.~"]
    E --> G["Marks: p, tempo, crescendo,<br/>pedal, key, time, repeats, endings"]
    F --> H["measureCount, key, time,<br/>legend, measures"]
    G --> H
```

### 4.12 Coach notes

```mermaid
stateDiagram-v2
    [*] --> Saved : save_coach_note (one fact)
    Saved --> InContext : the 10 newest in get_context
    InContext --> Deleted : delete_coach_note (no longer holds)
    Saved --> Deleted : the student deletes it on the account page
    Saved --> Dropped : over 50 notes, the oldest go
    Saved --> Deleted : account deleted (cascade)
    Deleted --> [*]
    Dropped --> [*]
```

---

## 5. UX

### 5.1 Setting up

```mermaid
journey
    title A student sets up the coach
    section PianoML
      Log in on the tablet: 5: Student
      Connect the piano over MIDI: 3: Student
      Open Connect an AI coach: 4: Student
    section The assistant
      Add PianoML by its address: 3: Student
      Sign in and allow, untick what not to share: 4: Student
    section The lesson
      Turn on Remote coach on the tablet: 4: Student
      Start with a prompt or just talk: 5: Student
```

### 5.2 A lesson across three devices

```mermaid
sequenceDiagram
    actor S as Student
    participant V as Assistant (voice)
    participant T as Tablet
    participant P as Piano
    V->>T: get_context
    V->>S: "Welcome back. Last time, the G major chord. Play it for me."
    V->>T: ask_at_keyboard(expect: chord)
    T->>P: A4
    S->>P: G B D
    T-->>V: G3+B3+D4
    V->>S: "Good. Now from D."
    V->>T: ask_at_keyboard(expect: chord, checkKeys: D4+F#4+A4)
    S->>P: D F A
    T-->>V: ✗ F4 instead of F#4
    V->>T: ask_at_keyboard(playFirst: "D4+F4+A4 D4+F#4+A4")
    V->>S: "Listen to both. Which one is major?"
    S->>P: the second
    V->>S: "Yes. Let's find it in your piece."
    V->>T: configure_practice(5-8, 60 %, right, play, wait)
    S->>P: plays measures 5 to 8
    T-->>V: lastTake, mistakes
    V->>S: "Clean. Again at 75 %."
```

### 5.3 The question card

```mermaid
flowchart TB
    subgraph Card["Bottom of any page"]
        direction TB
        R1["● Listening…   optional reminder (≤ 80 characters)   ✓ / ✗"]
        R2["🎹 on-screen keyboard: hint keys blue, played keys green"]
        R3["[ Hear it again ]   [ I don't know ]   or the lowest A"]
    end
    Q["Question asked in the chat"] -.-> Card
    Card -.->|"no repeated text: the chat speaks,<br/>PianoML listens"| Q
```

### 5.4 Who controls what

```mermaid
flowchart LR
    subgraph Student["Student controls"]
        S1["Remote coach on/off, never on by itself"]
        S2["Which permissions, on the consent page"]
        S3["Revoke an access"]
        S4["Read and delete coach notes"]
        S5["I don't know: lowest A, button, Esc"]
    end
    subgraph Assistant["The assistant may"]
        A1["Read history and the library"]
        A2["Open, configure, play, stop"]
        A3["Ask at the keyboard"]
        A4["Keep notes"]
    end
    S1 --> A2
    S1 --> A3
    S2 --> A1
    S2 --> A4
```

### 5.5 Account page, AI tab

```mermaid
flowchart TD
    A["Account → AI"] --> B["Access for external tools<br/>tokens and connected applications<br/>scopes, last use, Revoke"]
    A --> C["Coach notes<br/>newest first, who wrote it, when<br/>Delete, Delete all"]
    B --> D["Connect an AI coach →<br/>server address, new access,<br/>configurations, prompts"]
```

---

## 6. Socratic teaching

The method is in [the instructions](backend/src/main/resources/coach/instructions.md) (sections *At the piano* and *Teaching by asking*). [`teach_topic`](openapi/coach-prompts.json) starts a lesson built on it.

### 6.1 The arc of a lesson by questions

```mermaid
flowchart LR
    A["1 Diagnose<br/>one easy question I will get right"] --> B["2 Ask one small step"]
    B --> C{"Answer on the keys"}
    C -->|"right"| D["3 How did you find it?"]
    D --> E["4 The same from another key<br/>understood, not remembered"]
    E --> F["5 Secure: a short series"]
    F --> G["6 Back to one real question"]
    G --> H["7 Tie it to the piece"]
    H --> I["8 Save what was learned<br/>as a note"]
    C -->|"wrong"| L["The hint ladder"]
    L --> B
```

### 6.2 The hint ladder: never give the answer away

```mermaid
flowchart TD
    W["Wrong answer"] --> H1["1 Hear the difference<br/>playFirst: what I played, then the right one"]
    H1 -->|"still wrong"| H2["2 A smaller question<br/>how many half steps in a fifth?"]
    H2 -->|"still wrong"| H3["3 Narrow the keyboard<br/>from, to (a key played outside still shows)"]
    H3 -->|"still wrong"| H4["4 Light a starting key<br/>highlight"]
    H4 -->|"still wrong"| H5["5 Play it for me to play back<br/>playFirst"]
    H5 -->|"still wrong"| H6["6 Only then show it<br/>and I still play it"]
    H1 -->|"right"| OK["How did you find it?"]
    H2 -->|"right"| OK
    H3 -->|"right"| OK
    H4 -->|"right"| OK
    H5 -->|"right"| OK
    H6 --> OK
```

### 6.3 A question or a drill?

```mermaid
flowchart TD
    A{"Does the next step depend on the answer?"} -->|"yes"| Q["One ask_at_keyboard<br/>one assistant turn each"]
    A -->|"no: securing, repeating"| S["A series<br/>checked on the tablet,<br/>all answers in one call"]
    Q --> R{"Understood?"}
    R -->|"yes"| S
    R -->|"no"| Q
    S --> T["Back to one real question"]
```

### 6.4 Speaking at the piano (voice)

```mermaid
flowchart LR
    A["A message from the teacher"] --> B["Short plain sentences"]
    B --> C["No tables, lists, markdown"]
    C --> D["One question or one instruction"]
    D --> E["Then stop"]
    E --> F["Say when it is my turn to play"]
    G["What the tablet shows<br/>takes, keys, ✓ ✗"] -.->|"interpret, never read back"| A
```

### 6.5 Retrieval across lessons

```mermaid
sequenceDiagram
    participant A as Assistant
    participant N as Coach notes
    participant T as Tablet
    Note over A: end of lesson 1
    A->>N: save_coach_note("Learned: major vs minor triads, by ear")
    Note over A: days later, lesson 2
    A->>N: get_context → notes
    A->>T: ask_at_keyboard(playFirst: a minor chord, expect: chord)
    Note over A,T: "Major or minor? Play me the other one."
    T-->>A: the answer, and how long it took
    A->>A: remembered → next step, forgotten → review first
```

### 6.6 Feedback after a take

```mermaid
flowchart TD
    T["lastTake"] --> W["What went well, first"]
    W --> M{"lastTake.mistakes"}
    M -->|"wrong key a half step off,<br/>always the same note"| KS["The key signature"]
    M -->|"neighbour keys"| FI["A finger"]
    M -->|"one hand late or wrong"| HA["That hand alone"]
    M -->|"good accuracy, low flow"| LA["Late notes:<br/>shorter range or slower"]
    M -->|"three failed takes in a row"| CH["Practice it differently<br/>dotted rhythms, blocked chords,<br/>from the end backwards, or a break"]
    KS --> O["Change one thing, take again"]
    FI --> O
    HA --> O
    LA --> O
    CH --> O
```

---

## 7. Remember: 5, 6 and 7

> **5. Speak, don't write.** With hands on the keys, the teacher on the third device is best heard in **voice mode**. Short plain sentences, no tables, lists or markdown, one question or instruction then stop, say when to play, and never read back what the tablet shows: interpret it. *In the instructions, section "At the piano".*
>
> **6. The Socratic steps.** Diagnose first with an easy question. On a wrong answer, play both and let the student **hear the difference**, then climb the hint ladder, never giving the answer away. On a right answer, ask how, then **the same from another key**. Secure with a **series**, come back to one real question, tie it to the piece. Open the next lesson with **retrieval** from the last note. `teach_topic` starts such a lesson. *Instructions, section "Teaching by asking"; [`openapi/coach-prompts.json`](openapi/coach-prompts.json).*
>
> **7. No iPad, no iPhone.** Their browsers have **no Web MIDI**: PianoML can't hear the keyboard there. Use an **Android tablet** (like the Redmi) or a **computer** on the music stand. *[The guide](docs/coach-getting-started.md), section "The best setup", and its troubleshooting.*

None of the three has been tried yet with a real assistant on real hardware.

---

## 8. Tests

### 8.1 Where the tests are

```mermaid
mindmap
  root((Coach tests))
    Backend
      MCP
        CoachMcpPracticeToolsTest
        CoachMcpLibraryToolsTest
        CoachToolFrameworkTest
        CoachPromptTest
      Bridge
        CoachMcpPlayerToolsTest
        BridgeTest
        BridgeCrossInstanceTest
      OAuth
        Discovery, Authorization, Token
        Registration, Settings, Disabled
        ClientMetadataFetcher, RedirectUris
        ClientAddress, PublicAddresses
      Grants and notes
        CoachGrantTest
      Passage
        PassageReaderTest
    Frontend
      Keyboard questions
        answer-collector.spec
        key-question.service.spec
      Remote coach
        remote-bridge.service.spec
        remote-coach.component.spec
        wake-lock.spec
        coach-grant-presence.service.spec
      Tools
        player-tools.spec
        selection-tools.spec
        tool-registry.spec
        validate.spec
      Pages
        connect.component.spec
        authorize.component.spec
        coach-grants.component.spec
      Assessment
        player-assess.service.spec
        take-mistakes.spec
        practice-session-recorder.service.spec
        player-control.service.spec
```

### 8.2 What each layer proves

| Area | Tests | What they check |
|---|---|---|
| Contract | `CoachMcpPracticeToolsTest`, `CoachMcpPlayerToolsTest` | MCP `tools/list` equals the contract (31 tools); no argument named user or owner; no vendor name in descriptions or instructions |
| Prompts | `CoachPromptTest` | Six prompts; each is the instructions + a blank line + its task; placeholders declared; no vendor name; public and cacheable |
| Opening | `CoachMcpPracticeToolsTest` | `get_context`: scopes, `recentSessions` equal to `get_practice_sessions`, notes only with `notes:write`, never the email |
| Notes | `CoachMcpPracticeToolsTest`, `CoachGrantTest` | Save, read back, delete; other users' notes untouchable; scope required; REST list newest first, delete one or all, 50 cap |
| Passage | `PassageReaderTest` | Fingering, chords, ties, voices, grace notes, marks, key changes, printed numbers; non-partwise refused; external entity never resolved; tool limits and errors |
| Library | `CoachMcpLibraryToolsTest` | Search, score, harmony, `browse_library` facets, `get_composer` by query or slug |
| OAuth | 12 test classes | Discovery, PKCE, consent, tokens, refresh, revocation, registration, client metadata, redirect URIs, address limits; the scope list includes `notes:write` |
| Bridge | `BridgeTest`, `BridgeCrossInstanceTest`, `CoachMcpPlayerToolsTest` | Tickets, presence, commands across instances, timeouts, every browser tool through the bridge |
| Keyboard questions | `answer-collector.spec`, `key-question.service.spec` | Key names (regex); every `expect`; rolled chords; check modes; timeout and resume; `playFirst` and keys ignored during it; I don't know; lowest A (and A0 as an answer when asked); stops playback itself; series; a whole hint ladder (wrong, hear the difference with Hear it again, narrowed keyboard with a lit key, the same from another key); refusals |
| Player tools | `player-tools.spec` | Compact answers after `get_player_state`; a take in one call (`configure_practice` with play and wait); loops; stop; ranges |
| Assessment | `player-assess.service.spec`, `take-mistakes.spec` | Mistakes per hand, wrong keys with the nearest note, early keys taken back, play-along offset; measures as printed (bar 40 of the MIDI = measure 2) |
| Ranges | `cursor.service.spec`, `player.service.spec` | `rangeTicks` after repeats, inside repeats, second endings, rests; the player uses the mapping |
| Device | `wake-lock.spec` | Held while on, released when off, taken again when the tab is shown, nothing without the API |

### 8.3 How to run them

```bash
# backend: the coach, bridge, OAuth and passage suites (no ./mvnw in this repo)
cd backend && mvn -q -B test -Dtest='Coach*Test,Bridge*Test,OAuth*Test,PassageReaderTest' -Dsurefire.failIfNoSpecifiedTests=false

# frontend: the coach and assessment specs, then everything
cd frontend && npx ng test --watch=false --include='src/app/coach/**/*.spec.ts' --include='src/app/desktop/service/*.spec.ts'
cd frontend && npx ng test --watch=false

# production build: every locale must have every string (i18nMissingTranslation: error)
cd frontend && npx ng build
```

Last runs on PR #548: the backend coach, bridge, OAuth and passage suites green after the last commit (the full backend suite, 773 tests, was green two commits earlier); frontend full suite 1,561 passed; production build in 11 locales.

### 8.4 Not tested yet

```mermaid
flowchart TD
    U["Needs real people and hardware"] --> U1["A whole lesson with a real assistant,<br/>voice mode on a phone"]
    U --> U2["The piano's MIDI output for the A and playFirst"]
    U --> U3["Screen Wake Lock on the Redmi tablet"]
    U --> U4["A series and the hint ladder with a real student"]
    U --> U5["Retrieval from a note at the next lesson"]
    U --> U6["OAuth on staging with each host"]
    U --> U7["The 30 ms wait-mode resume, listened to on a device"]
```
