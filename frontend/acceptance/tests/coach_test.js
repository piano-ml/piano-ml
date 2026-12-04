import assert from 'node:assert/strict';

Feature('Remote coach');

// End to end (issue #414): an external AI assistant, played by this test through the real MCP endpoint with an
// access token, drives the player in a logged-in tab where Remote coach is on.
//
// The acceptance run serves a fresh frontend against the production API: until the coach backend is deployed
// there, the scenario detects the missing endpoints and skips (it says so in the report).
// The API of the site under test (BASE_URL): https://x.pianoml.org -> https://api.x.pianoml.org; the dev server
// (localhost) proxies it at /api. Never another site's API: a token created on staging means nothing to production.
function apiOf(site) {
  const url = new URL(site);
  return ['localhost', '127.0.0.1'].includes(url.hostname) ? `${url.origin}/api` : `https://api.${url.hostname}`;
}
const API = process.env.ACCEPTANCE_API || apiOf(process.env.BASE_URL || 'https://pianoml.org');
// Its own account, created and deleted by the scenario, so it never interferes with account_test.js.
const USER = {
  name: process.env.ACCEPTANCE_COACH_NAME || 'acceptance-coach',
  email: process.env.ACCEPTANCE_COACH_EMAIL || 'acceptance-coach@example.com',
  password: process.env.ACCEPTANCE_COACH_PASSWORD || 'Acceptance-Coach-2026',
};
const SCORE = 'hill-mildred-j-happy-birthday-to-you';
const PLAY = 'bootstrapPlayFill';
const PAUSE = 'bootstrapPauseFill';

/** Whether the API under test has the coach endpoints. */
async function coachDeployed() {
  try {
    return (await fetch(`${API}/coach/prompts`)).ok;
  } catch {
    return false;
  }
}

/** One MCP tool call, as an assistant makes it; returns the envelope { ok, data } or { ok, code, message }. */
async function mcp(token, tool, args = {}) {
  const response = await fetch(`${API}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: tool, arguments: args } }),
  });
  assert.equal(response.status, 200, `MCP ${tool}: HTTP ${response.status}`);
  const message = await response.json();
  assert.ok(message.result, `MCP ${tool}: ${JSON.stringify(message)}`);
  return JSON.parse(message.result.content[0].text);
}

function submitLogin(I) {
  I.waitForElement('#email');
  I.fillField('#email', USER.email);
  I.fillField('#password', USER.password);
  I.click(locate('button').withAttr({ type: 'submit' }));
  I.waitForFunction(
    () => location.pathname !== '/account/login' || document.body.innerText.includes('Access denied'),
    15,
  );
}

async function login(I) {
  I.amOnPage('/account/login');
  submitLogin(I);
  return !(await I.grabCurrentUrl()).includes('/account/login');
}

async function createAccount(I) {
  I.amOnPage('/account/create');
  I.fillField('#name', USER.name);
  I.fillField('#email', USER.email);
  I.fillField('#password', USER.password);
  I.fillField('#confirmPassword', USER.password);
  I.click('Create Account');
  I.waitInUrl('/account/login');
  if (!(await login(I))) throw new Error('login failed right after creating the account');
}

function deleteAccount(I) {
  I.amOnPage('/account/me'); // the My Account tab
  I.waitForElement('[data-testid="delete-account"]', 15);
  I.click('[data-testid="delete-account"]');
  I.waitForElement('[role="dialog"]');
  I.click('[data-testid="delete-confirm"]');
  I.waitInUrl('/account/login', 15);
}

/** Whether an element matching `selector` shows up within `ms` milliseconds. */
async function appears(I, selector, ms) {
  return I.executeScript((sel, timeout) => new Promise(resolve => {
    const started = Date.now();
    const poll = () => {
      if (document.querySelector(sel)) return resolve(true);
      if (Date.now() - started > timeout) return resolve(false);
      setTimeout(poll, 200);
    };
    poll();
  }), selector, ms);
}

/**
 * Closes what a first visit of the workbench opens over the toolbar: the guided tour, then (no timing calibration
 * made yet) the calibration dialog with its own tour.
 */
async function closeTourIfShown(I) {
  if (await appears(I, '.beacon-tooltip', 5000)) {
    I.click('.beacon-tooltip button[aria-label="Close"]');
    I.waitForInvisible('.beacon-tooltip', 5);
  }
  if (await appears(I, 'app-latency-calibration .modal', 5000)) {
    if (await appears(I, '.beacon-tooltip', 3000)) {
      I.click('.beacon-tooltip button[aria-label="Close"]');
      I.waitForInvisible('.beacon-tooltip', 5);
    }
    I.click('[data-calibration-close]');
    I.waitForInvisible('app-latency-calibration .modal', 5);
  }
}

/** [range start, current measure, range end] of the measure slider, and the loop switch. */
const workbench = I => I.executeScript(() => ({
  handles: [...document.querySelectorAll('#measure-range .noUi-handle')].map(h => Number(h.getAttribute('aria-valuenow'))),
  loop: document.querySelector('#loop input')?.checked ?? null,
}));

Scenario('an assistant opens a score, loops two measures slowly, plays and stops it', async ({ I }) => {
  if (!(await coachDeployed())) {
    I.say(`Skipped: ${API} has no coach endpoints yet (GET /coach/prompts is not available)`);
    return;
  }

  // --- A fresh account, logged in -------------------------------------------------------------------------------
  if (await login(I)) {
    deleteAccount(I);
  }
  await createAccount(I);

  try {
    // --- An access token, created on the Connect page (the account's AI tab only lists them) -------------------------
    I.amOnPage('/coach/connect');
    I.waitForElement('[data-testid="coach-grant-new"]', 15);
    I.click('[data-testid="coach-grant-new"]');
    I.fillField('#coach-grant-name', 'Acceptance assistant');
    I.click('[data-testid="coach-grant-submit"]');
    I.waitForElement('[data-testid="coach-grant-token"]', 15);
    const token = await I.grabValueFrom('[data-testid="coach-grant-token"]');
    assert.match(token, /^pml_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);

    // --- Without a tab, the assistant is told how to turn Remote coach on ----------------------------------------
    const none = await mcp(token, 'get_player_state');
    assert.equal(none.code, 'NO_ACTIVE_PLAYER');
    assert.match(none.message, /remoteCoach=1/);

    // --- The student opens the workbench and turns Remote coach on ----------------------------------------------
    I.amOnPage(`/work/${SCORE}`);
    await closeTourIfShown(I);
    I.waitForElement(`#play-pause ng-icon[name="${PLAY}"]`, 60);
    I.click('[data-testid="remote-coach-switch"]');
    I.waitForElement('[data-testid="remote-coach-confirm"]', 5);
    I.click('[data-testid="remote-coach-confirm-yes"]');
    // The switch tells its state in its tooltip (aria-label): on, waiting for an assistant.
    // await before each MCP call: I.* steps are queued and run later, mcp() runs at once; without it the assistant
    // would call before the browser has even turned Remote coach on.
    await I.waitForElement('[data-testid="remote-coach-switch"][aria-checked="true"][aria-label="Remote coach on"]', 15);

    // --- The assistant drives the tab -----------------------------------------------------------------------------
    const opened = await mcp(token, 'open_score', { slug: SCORE });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.data.item.slug, SCORE);
    await I.waitForElement('[data-testid="remote-coach-switch"][aria-label="Controlled by Acceptance assistant"]', 10);

    const configured = await mcp(token, 'configure_practice', { fromMeasure: 1, toMeasure: 2, tempoPercent: 60, loop: true });
    assert.equal(configured.ok, true, JSON.stringify(configured));
    assert.deepEqual(configured.data.range, { fromMeasure: 1, toMeasure: 2 });
    assert.equal(configured.data.tempo.percent, 60);
    const set = await workbench(I);
    // Slider handles are measure indices, the end included (as in workbench_test.js): measures 1 to 2 = 0 to 1
    assert.deepEqual([set.handles[0], set.handles[2]], [0, 1], 'the measure slider shows measures 1 to 2');
    assert.equal(set.loop, true, 'the loop switch is on');

    const played = await mcp(token, 'play');
    if (played.ok === false) {
      // The browser asks for one click before the first sound
      assert.equal(played.code, 'AUDIO_LOCKED', JSON.stringify(played));
      I.click('[data-testid="remote-coach-start-playback"]');
    }
    await I.waitForElement(`#play-pause ng-icon[name="${PAUSE}"]`, 15);

    const stopped = await mcp(token, 'stop');
    assert.equal(stopped.ok, true, JSON.stringify(stopped));
    assert.equal(stopped.data.playing, false);
    await I.waitForElement(`#play-pause ng-icon[name="${PLAY}"]`, 10);

    // --- Turned off, the tab is out of reach again -------------------------------------------------------------------
    I.click('[data-testid="remote-coach-switch"]');
    I.waitForElement('[data-testid="remote-coach-switch"][aria-checked="false"]', 5);
    await I.wait(1);
    assert.equal((await mcp(token, 'stop')).code, 'NO_ACTIVE_PLAYER');
  } finally {
    // The account and its token go away together (grants are deleted with the account)
    deleteAccount(I);
  }
});
