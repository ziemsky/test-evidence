// One headless Chromium for every Chromium test, reused across runs.
//
// Every test used to `spawn('chromium')` and `child.kill()` it. Chromium is a
// process *tree* (browser + 2 crashpad handlers + zygotes + GPU/network/storage
// services + renderers), and SIGTERM to the top-level process orphans the rest:
// they are reparented to PID 1 and sit there as `<defunct>` entries nothing can
// kill. Measured on this repo: 12 test runs created 102 chromium processes and
// left 102 of them unreaped. A shared browser costs one tree, ever.
//
// How the browser is found again: it is started detached (never a child of a
// test process, so no test can orphan it) with `--remote-debugging-port=0` on a
// fixed profile directory. Chromium writes the port it listens on into
// `<profile>/DevToolsActivePort` and the owning pid into `<profile>/SingletonLock`,
// so any later test process can probe those, connect to the browser that is
// already up, and hand back a page. Tests never start or stop Chromium; they ask
// for a page. `npm run browser:stop` (or `:status`, `:start`) is the human seam.
//
// The isolation the throwaway profile used to give comes from CDP instead: each
// page lives in its own browser context — a throwaway profile inside the same
// browser — and is disposed with the page, so no cookie, cache entry, or
// `file://` localStorage survives a test.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Fixed on purpose: the profile directory is how later processes find the
// browser that is already running. It lives outside `build/`, which
// `npm run fixture` rewrites, and is gitignored.
export const RUNTIME_DIR = process.env.EVIDENCE_BROWSER_DIR || join(here, '..', '.browser');
const PROFILE_DIR = join(RUNTIME_DIR, 'profile');
const PORT_FILE = join(PROFILE_DIR, 'DevToolsActivePort');
const START_LOCK = join(RUNTIME_DIR, 'starting');

const CHROMIUM = process.env.CHROMIUM_BIN || 'chromium';
// The flags the per-test browsers used, so layout and behaviour are unchanged.
// `about:blank` is a sentinel tab: headless Chromium exits when its last tab
// closes, and this one is what keeps the shared browser alive between tests.
const FLAGS = [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--remote-debugging-port=0',
];

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function procAlive(pid) {
  let stat;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return false;
  }
  // 'Z' is a browser that already died and nobody reaped — not a live one.
  return stat.slice(stat.lastIndexOf(')') + 2).charAt(0) !== 'Z';
}

// The pid of the Chromium that owns the profile, from its own singleton lock
// (`<host>-<pid>`). Authoritative even for a browser this process did not start.
function ownerPid() {
  let lock;
  try {
    lock = readlinkSync(join(PROFILE_DIR, 'SingletonLock'));
  } catch {
    return null;
  }
  const pid = Number.parseInt(lock.slice(lock.lastIndexOf('-') + 1), 10);
  return Number.isInteger(pid) && pid > 0 && procAlive(pid) ? pid : null;
}

async function httpJson(port, path, timeoutMs = 2_000) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Chromium ${path} failed (${response.status})`);
  return response.json();
}

// The shared browser's endpoint, or null. The port file outlives the browser,
// so the probe — not the file — decides whether one is up.
async function endpoint() {
  let port;
  try {
    port = Number.parseInt(readFileSync(PORT_FILE, 'utf8').split('\n')[0].trim(), 10);
  } catch {
    return null;
  }
  if (!Number.isInteger(port) || port <= 0) return null;
  let version;
  try {
    version = await httpJson(port, '/json/version');
  } catch {
    return null;
  }
  if (!version.webSocketDebuggerUrl) return null;
  return { pid: ownerPid(), port, browserSocket: version.webSocketDebuggerUrl };
}

// A Chromium that was SIGKILLed leaves a SingletonLock behind, and Chromium then
// refuses the next instance on that profile — which would look like our own
// start failing. Drop a lock whose pid is gone; a live browser keeps its lock.
function clearStaleProfileLock() {
  const owner = ownerPid();
  if (owner) return;
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    rmSync(join(PROFILE_DIR, name), { force: true });
  }
}

function spawnBrowser() {
  mkdirSync(PROFILE_DIR, { recursive: true });
  clearStaleProfileLock();
  // detached + unref: the browser outlives whichever test process happened to
  // start it, and no test process is ever its parent — so no test's exit or
  // crash can leave a Chromium tree half-dead and unparented.
  const child = spawn(CHROMIUM, [...FLAGS, `--user-data-dir=${PROFILE_DIR}`, 'about:blank'], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

// Two test processes starting at once must not both spawn a browser: Chromium
// refuses the second one on a shared profile. mkdir is atomic, so the loser
// waits for the winner's browser instead of starting a rival.
function takeStartLock() {
  mkdirSync(RUNTIME_DIR, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      mkdirSync(START_LOCK);
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    // A lock left behind by a starter that was killed must not wedge later runs.
    let age;
    try {
      age = Date.now() - statSync(START_LOCK).mtimeMs;
    } catch {
      continue; // vanished between mkdir and stat — try to take it again
    }
    if (age > 20_000) rmSync(START_LOCK, { recursive: true, force: true });
    else return false;
  }
  return false;
}

// The shared browser: reused if one is up, started otherwise.
export async function ensureBrowser() {
  const deadline = Date.now() + 45_000;
  for (;;) {
    const current = await endpoint();
    if (current) return current;
    if (Date.now() > deadline) {
      throw new Error(
        `No shared Chromium came up in ${RUNTIME_DIR}. ` +
        'If one is wedged, clear it with `npm run browser:stop`.',
      );
    }
    if (!takeStartLock()) {
      await wait(50); // another process is already bringing one up
      continue;
    }
    try {
      // Re-check: another process may have won the race a moment ago.
      if (await endpoint()) continue;
      spawnBrowser();
      // Hold the lock while it comes up, so nobody spawns a rival on the profile.
      for (;;) {
        const up = await endpoint();
        if (up) return up;
        if (Date.now() > deadline) break;
        await wait(50);
      }
    } finally {
      rmSync(START_LOCK, { recursive: true, force: true });
    }
  }
}

// Minimal CDP request/response client over one WebSocket (no dependencies).
function cdpClient(socketUrl) {
  const socket = new WebSocket(socketUrl);
  const pending = new Map();
  let nextId = 0;
  const ready = new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error(`Chromium socket failed: ${socketUrl}`));
  });
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(`${message.method ?? 'CDP'}: ${message.error.message}`));
    else request.resolve(message.result);
  };
  return {
    async send(method, params = {}) {
      await ready;
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close() { socket.close(); },
  };
}

// A page to run one test in. `close()` throws the tab and its browser context
// away; it never touches the browser itself.
export async function openPage({ width = 1280, height = 800 } = {}) {
  const { port, browserSocket } = await ensureBrowser();
  const browser = cdpClient(browserSocket);
  let contextId = null;
  let targetId = null;
  try {
    // A fresh browser context is a throwaway profile: cookies, cache, and the
    // shared file:// localStorage are scoped to it and dropped when disposed.
    ({ browserContextId: contextId } = await browser.send('Target.createBrowserContext', {}));
    ({ targetId } = await browser.send('Target.createTarget', {
      url: 'about:blank',
      browserContextId: contextId,
    }));
    let pageTarget;
    const deadline = Date.now() + 10_000;
    for (;;) {
      const targets = await httpJson(port, '/json/list');
      pageTarget = targets.find((entry) => entry.id === targetId);
      if (pageTarget?.webSocketDebuggerUrl) break;
      if (Date.now() > deadline) throw new Error('Chromium did not expose the new page target');
      await wait(50);
    }
    const client = cdpClient(pageTarget.webSocketDebuggerUrl);
    await client.send('Page.enable');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    return {
      client,
      evaluate: (fn) => evaluate(client, fn),
      async close() {
        client.close();
        try { await browser.send('Target.closeTarget', { targetId }); } catch {}
        try { await browser.send('Target.disposeBrowserContext', { browserContextId: contextId }); } catch {}
        browser.close();
      },
    };
  } catch (error) {
    // Never leave a half-open tab behind when the handshake goes wrong.
    try { if (targetId) await browser.send('Target.closeTarget', { targetId }); } catch {}
    try { if (contextId) await browser.send('Target.disposeBrowserContext', { browserContextId: contextId }); } catch {}
    browser.close();
    throw error;
  }
}

// Run an expression in the page and hand back its (JSON-serialisable) value.
export function evaluateExpression(client, expression) {
  return client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  }).then((result) => {
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        'Browser evaluation failed',
      );
    }
    return result.result.value;
  });
}

// Run `fn` in the page and hand back its (JSON-serialisable) return value.
export function evaluate(client, fn) {
  return evaluateExpression(client, `(${fn.toString()})()`);
}

// Shut the shared browser down. `Browser.close` is Chromium's own shutdown: the
// browser takes its whole process tree with it, instead of being SIGTERM'd and
// leaving orphans behind.
export async function stopBrowser() {
  const current = await endpoint();
  if (!current) return { stopped: false, pid: null };
  const browser = cdpClient(current.browserSocket);
  try {
    await browser.send('Browser.close');
  } catch {
    // Chromium drops the socket as it exits; the close itself landed.
  }
  browser.close();
  const deadline = Date.now() + 10_000;
  while (await endpoint()) {
    if (Date.now() > deadline) break;
    await wait(50);
  }
  rmSync(PORT_FILE, { force: true });
  clearStaleProfileLock();
  return { stopped: true, pid: current.pid };
}

export async function browserStatus() {
  const current = await endpoint();
  return current ? { running: true, pid: current.pid, port: current.port } : { running: false };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const command = process.argv[2] || 'status';
  if (command === 'start') {
    const { pid, port } = await ensureBrowser();
    console.log(`shared Chromium running: pid ${pid}, DevTools on 127.0.0.1:${port}`);
  } else if (command === 'stop') {
    const { stopped, pid } = await stopBrowser();
    console.log(stopped ? `shared Chromium stopped (pid ${pid})` : 'no shared Chromium running');
  } else if (command === 'status') {
    const status = await browserStatus();
    console.log(status.running
      ? `shared Chromium running: pid ${status.pid}, DevTools on 127.0.0.1:${status.port}`
      : 'no shared Chromium running');
  } else {
    console.error('usage: node test/browser.js [status|start|stop]');
    process.exitCode = 1;
  }
}
