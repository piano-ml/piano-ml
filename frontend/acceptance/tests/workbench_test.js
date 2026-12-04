import assert from 'node:assert/strict';

Feature('Workbench');

const SCORE = '/work/hill-mildred-j-happy-birthday-to-you';
const PLAY = 'bootstrapPlayFill';
const PAUSE = 'bootstrapPauseFill';
const TOOLS = ['#fullscreen', '#score-info', '#reset-score', '#midi-setup', '#showTempo', '#mixer', '#loop', '#left-hand', '#right-hand'];

/** Current player state, read from the page. */
const state = I => I.executeScript(() => {
  const cursor = document.getElementById('cursorImg-0');
  const handles = [...document.querySelectorAll('#measure-range .noUi-handle')].map(h => Number(h.getAttribute('aria-valuenow')));
  return {
    icon: document.querySelector('#play-pause ng-icon')?.getAttribute('name'),
    cursorVisible: !!cursor && getComputedStyle(cursor).display !== 'none',
    cursor: cursor ? { left: parseFloat(cursor.style.left || '0'), top: parseFloat(cursor.style.top || '0') } : null,
    // [range start, current measure, range end]
    handles,
    sliderDisabled: document.getElementById('measure-range')?.hasAttribute('disabled'),
  };
});

const isPlaying = I => I.waitForElement(`#play-pause ng-icon[name="${PAUSE}"]`, 5);
const isStopped = (I, seconds = 5) => I.waitForElement(`#play-pause ng-icon[name="${PLAY}"]`, seconds);
/** Waits until the cursor has moved away from a position (playback really advances, not just the icon). */
const cursorMovesFrom = (I, from, seconds = 25) => I.waitForFunction(
  ([left, top]) => {
    const c = document.getElementById('cursorImg-0');
    return c && getComputedStyle(c).display !== 'none'
      && (parseFloat(c.style.left) !== left || parseFloat(c.style.top) !== top);
  },
  [from.left, from.top],
  seconds,
);

// Visitor opens the workbench directly and puts the player through its paces: tempo limits, play, pause,
// resume, play to the end, rapid toggling, score-area clicks, keyboard, toggles, reset. No uncaught
// JavaScript error may happen along the way.
/** Same position within a pixel: the rendering can place the cursor half a pixel apart (76 vs 76.5). */
function assertNearPosition(actual, expected, message) {
  const near = (a, b) => typeof a === 'number' && Math.abs(a - b) <= 1;
  assert.ok(actual && near(actual.left, expected.left) && near(actual.top, expected.top),
    `${message}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)} (±1px)`);
}

Scenario('torture the workbench player', async ({ I }) => {
  const pageErrors = [];
  await I.usePlaywrightTo('collect uncaught page errors', async ({ page }) => {
    page.on('pageerror', error => pageErrors.push(error.message));
  });

  // --- Load ---------------------------------------------------------------------------------------------
  I.amOnPage(SCORE);
  I.waitForElement('#osmdSvgPage1', 20); // sheet music rendered
  I.waitForText('Welcome to the Workbench!', 15); // first-visit guided tour
  I.click(locate('button').withAttr({ 'aria-label': 'Close' }));
  I.waitForInvisible('.beacon-tooltip', 5);
  // Then, no timing calibration made yet: its dialog, with its own first-time tour. Its heading is shown in capitals
  // (CSS), which waitForText compares against: wait for the heading element instead.
  I.waitForVisible('app-latency-calibration #latency-calibration-title', 5);
  I.waitForText('Microphone hears the speakers', 5, '.beacon-tooltip');
  I.seeElement('app-latency-calibration [data-microphone-allow].btn-danger'); // in red: the step to take first
  I.click(locate('.beacon-tooltip-button.primary')); // next step: Calibrate
  I.waitForText('allow the microphone, then press Calibrate', 5, '.beacon-tooltip');
  I.click(locate('button').withAttr({ 'aria-label': 'Close' }));
  I.waitForInvisible('.beacon-tooltip', 5);
  I.click('[data-calibration-close]');
  I.dontSeeElement('app-latency-calibration .modal');

  // --- Initial state ------------------------------------------------------------------------------------
  I.waitForFunction(() => document.title.includes('Happy Birthday to You'), 15);
  await isStopped(I);
  for (const tool of TOOLS) I.seeElement(tool);
  // The keyboard is hidden by default: shown with its toggle (the bar under the score), then a full 88-key piano
  I.dontSeeElement('#keyboard');
  I.click('#toggle-keyboard');
  I.waitForElement('#keyboard svg rect', 5);
  I.seeNumberOfElements('#keyboard svg rect', 88);
  let s = await state(I);
  assert.equal(s.cursorVisible, true, 'cursor shown once the score is ready');
  // The cursor starts on the first beat: on the first system (top 76), within the first measure (measure 2 starts
  // around x 215 at this window size). Its exact left depends on the score layout (it begins at the staff's left
  // edge since 2026-11: x 26), so the reference for the later checks is where it actually starts.
  assert.ok(s.cursor && Math.abs(s.cursor.top - 76) <= 1 && s.cursor.left >= 0 && s.cursor.left < 120,
    `cursor on the first beat before playing: ${JSON.stringify(s.cursor)}, expected top 76 (±1px), left < 120`);
  const start = s.cursor;
  assert.deepEqual(s.handles, [0, 0, 16], 'measure range covers the 17 measures (0 to 16, the end included), current measure 0');

  // --- Tempo: limits and controls -----------------------------------------------------------------------
  const tempoNumber = 'app-tempo-control input[type="number"]:not(#count-in)'; // not the count-in field
  const tempoRange = 'app-tempo-control input[type="range"]';
  I.click('#showTempo label');
  I.waitForVisible('app-tempo-control h2.card-secondary-title', 5); // "Tempo", shown in capitals (CSS)
  I.seeInField(tempoNumber, '100'); // the tempo it plays at: its MIDI file's (the score page shows 104, its metadata)
  // Out-of-range values are clamped when the field is committed (Tab / Enter), and the field shows the result
  I.fillField(tempoNumber, '9999');
  I.pressKey('Tab');
  I.seeInField(tempoNumber, '200');
  I.fillField(tempoNumber, '1');
  I.pressKey('Tab');
  I.seeInField(tempoNumber, '20'); // clamped to the minimum
  I.seeInField(tempoRange, '20');
  I.fillField(tempoNumber, '199');
  I.pressKey('Tab');
  I.click(locate('app-tempo-control button').at(2)); // "+"
  I.seeInField(tempoNumber, '200');
  I.seeInField(tempoRange, '200');
  I.click(locate('app-tempo-control button').withText('Close'));
  I.dontSeeElement('app-tempo-control .modal');

  // --- Play: the cursor advances and the measure follows -------------------------------------------------
  I.click('#play-pause button');
  await isPlaying(I);
  for (const tool of TOOLS) I.dontSeeElement(tool); // only play/pause while playing
  await cursorMovesFrom(I, start); // soundfont download + count-in, then notes
  s = await state(I);
  assert.equal(s.sliderDisabled, true, 'measure range locked while playing');

  // --- Pause: everything freezes, controls come back ------------------------------------------------------
  I.click('#play-pause button');
  await isStopped(I);
  const paused = (await state(I)).cursor;
  I.wait(1.5);
  assert.deepEqual((await state(I)).cursor, paused, 'cursor does not move while paused');
  for (const tool of TOOLS) I.seeElement(tool);
  assert.equal((await state(I)).sliderDisabled, false, 'measure range unlocked when paused');

  // --- Resume and play to the end (200 BPM) ----------------------------------------------------------------
  I.click('#play-pause button');
  await isPlaying(I);
  await cursorMovesFrom(I, paused);
  await isStopped(I, 45); // the score ends by itself
  s = await state(I);
  assertNearPosition(s.cursor, start, 'cursor back on the first note after the end');
  assert.equal(s.sliderDisabled, false, 'measure range unlocked after the score ends');
  for (const tool of TOOLS) I.seeElement(tool);

  // --- Rapid toggling: 7 clicks end in "playing", one more stops ------------------------------------------
  for (let i = 0; i < 7; i++) I.click('#play-pause button');
  await isPlaying(I);
  I.click('#play-pause button');
  await isStopped(I);
  for (const tool of TOOLS) I.seeElement(tool);

  // --- Clicking the sheet music toggles playback ------------------------------------------------------------
  I.click('#reset-score');
  I.click('.score-container');
  await isPlaying(I);
  await cursorMovesFrom(I, start);
  I.click('.score-container');
  await isStopped(I);

  // --- On-screen keyboard: play a few keys --------------------------------------------------------------------
  // Playwright CSS locator: XPath built by locate().at() does not match SVG-namespaced elements
  for (const key of [39, 41, 43, 44, 46]) I.click({ pw: `#keyboard svg rect >> nth=${key}` });

  // --- Practice toggles: loop; each hand's "wait for me" ---------------------------------------------------------
  I.dontSeeCheckboxIsChecked('#loop input');
  I.click('#loop label');
  I.seeCheckboxIsChecked('#loop input');
  I.click('#loop label');
  I.dontSeeCheckboxIsChecked('#loop input');
  // Each hand is a toggle (the three-mode menu is gone): checked, the player waits for that hand's notes
  for (const hand of ['#left-hand', '#right-hand']) {
    I.dontSeeCheckboxIsChecked(`${hand} input`);
    I.click(`${hand} label`);
    I.seeCheckboxIsChecked(`${hand} input`);
    I.click(`${hand} label`);
    I.dontSeeCheckboxIsChecked(`${hand} input`);
  }

  // --- Reset: back to the first note ---------------------------------------------------------------------------
  I.click('#reset-score');
  I.wait(1);
  s = await state(I);
  assert.equal(s.icon, PLAY);
  assert.equal(s.handles[1], 0, 'current measure back to the start');

  // --- No uncaught JavaScript error at any point ------------------------------------------------------------------
  await I.usePlaywrightTo('check page errors', async () => {
    assert.deepEqual(pageErrors, [], `uncaught page errors: ${pageErrors.join(' | ')}`);
  });
});
