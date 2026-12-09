import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { populatedHtml } from '../scripts/create-test-document.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const APP_PATH = path.join(here, '..', 'test-evidence.html');

export function appSource() {
  return readFileSync(APP_PATH, 'utf8');
}

/**
 * The body of the app script's `name(` declaration, brace-matched.
 *
 * Some requirements are about which code answers a question, not about which document comes out: a check
 * that read only the document could not tell one decision point from two identical copies of it. This reads
 * the app script the way those checks need it — the whole body, so a claim is about that function and not
 * about a name appearing somewhere in the file.
 */
export function functionBody(source, name) {
  const declaration = new RegExp(`function ${name}\\(`).exec(source);
  assert.ok(declaration, `the app script declares ${name}`);
  const open = source.indexOf('{', declaration.index);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  assert.fail(`${name} never closes in the app script`);
}

export function populatedAppSource() {
  return populatedHtml();
}

export function loadPopulatedApp(options) {
  return loadApp(populatedHtml(), options);
}

export function screenStyles() {
  const match = /<style>([\s\S]*?)<\/style>/.exec(appSource());
  assert.ok(match, 'the app has an embedded stylesheet');
  return match[1].replace(/\/\*[\s\S]*?\*\//g, ' ');
}

export function stylesheetRule(css, selector) {
  const matches = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((candidate) =>
    candidate[1].split(',').map((part) => part.trim()).includes(selector),
  );
  assert.ok(matches.length, `stylesheet rule exists for ${selector}`);
  return matches.map((match) => match[2]).join(' ').replace(/\s+/g, ' ');
}

export function assertCaretAtEnd(field) {
  if (typeof field.selectionStart === 'number') {
    assert.equal(field.selectionStart, field.value.length);
    assert.equal(field.selectionEnd, field.value.length);
    return;
  }
  const selection = field.ownerDocument.defaultView.getSelection();
  assert.ok(selection && selection.isCollapsed, 'the typing caret is collapsed');
  let end = field;
  while (end.lastChild) end = end.lastChild;
  const expectedOffset = end.nodeType === 3 ? end.textContent.length : end.childNodes.length;
  const atTextEnd = selection.anchorNode === end && selection.anchorOffset === expectedOffset;
  const atFieldEnd = selection.anchorNode === field && selection.anchorOffset === field.childNodes.length;
  assert.ok(atTextEnd || atFieldEnd, 'the caret follows existing text at the end of the focused field');
}

/** Flush microtasks plus one macrotask; the app's boot/save chains resolve within these. */
export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

export const DEFAULT_APP_URL = 'file:///sessions/my-test/index.html';

export function documentHandleKey(url = DEFAULT_APP_URL) {
  return `evidence-root:${url.split('#')[0]}`;
}

export function latestOperationResult(subject) {
  const document = subject.nodeType === 9 ? subject : subject.document;
  const finished = document.defaultView.__operationLogs
    .filter((line) => line.startsWith('Operation finished: ')).at(-1);
  if (!finished) return null;
  const [, name, outcome, ...message] = finished.match(/^Operation finished: (.*?) — (.*?) — ([\s\S]*)$/) || [];
  return { name, outcome, message: message.join(' — '), log: finished };
}

/**
 * In-memory File System Access + IndexedDB environment for the app's primary
 * (in-place) save mode. One env can be shared across multiple loadApp calls to
 * simulate closing and reopening the file in the same browser profile: the
 * picked folder, the on-disk files, and the IndexedDB handle persist, while
 * permission state and picker behavior are controllable per test.
 */
export function createFileSystemEnv({ folderName = 'my-tests' } = {}) {
  const env = {
    folderName,
    files: new Map(), // top-level file name -> text written via createWritable
    assetsFiles: new Map(), // assets/ file name -> last write (Blob) via createWritable
    createdDirs: new Set(), // directory names created via getDirectoryHandle
    idbHandles: new Map(), // key -> stored handle (survives "tab" close)
    idbStores: new Set(),
    pickedDir: null,
    declineNextPicker: false,
    idbPutFails: false, // if set, the handle store refuses to keep a folder (a real store can: quota, closed)
    permission: 'granted', // what queryPermission reports
    requestPermissionOutcome: 'granted',
    failNextWrite: null, // if set, the next createWritable throws Error(message)
    failNextAssetWrite: null, // if set, the next assets/ createWritable throws Error(message)
    failNextAssetClose: null, // if set, the next assets/ writable close throws Error(message)
    pickerCalls: [], // options passed to each showDirectoryPicker call
    sourcePickerCalls: [], // options passed to each showOpenFilePicker call
    sourceFile: null,
    declineNextSourcePicker: false,
    removedAssets: [], // assets/ file names removed via removeEntry
    failNextRemoveEntry: null, // if set, the next removeEntry throws Error(message)
    queryPermissionCalls: 0,
    requestPermissionCalls: 0,
    // Writers opened on top-level files of the picked folder — in practice the
    // document's own file: how many have been opened at all, how many are open
    // right now under each name, and every name where one was opened while
    // another was still open. That last list is the overlap a save must never
    // produce (spec D8), and the only way to see it at this seam.
    writableOpens: 0,
    openWritables: new Map(),
    writableOverlaps: [],
    next: (fn) => Promise.resolve().then(fn),
  };

  const makeDirHandle = (name) => ({
    name,
    kind: 'directory',
    async queryPermission() {
      env.queryPermissionCalls++;
      return env.permission;
    },
    async requestPermission() {
      env.requestPermissionCalls++;
      env.permission = env.requestPermissionOutcome;
      return env.permission;
    },
    async getFileHandle(name, opts) {
      if (opts && opts.create && !env.files.has(name)) env.files.set(name, '');
      return {
        name,
        kind: 'file',
        async createWritable() {
          if (env.failNextWrite) {
            const message = env.failNextWrite;
            env.failNextWrite = null;
            throw new Error(message);
          }
          env.writableOpens += 1;
          const open = env.openWritables.get(name) || 0;
          if (open > 0) env.writableOverlaps.push(name);
          env.openWritables.set(name, open + 1);
          let written = '';
          return {
            async write(chunk) {
              written += chunk;
              env.files.set(name, written);
            },
            async close() {
              env.openWritables.set(name, Math.max(0, (env.openWritables.get(name) || 1) - 1));
              env.files.set(name, written);
            },
          };
        },
      };
    },
    async getDirectoryHandle(name, opts) {
      if (opts && opts.create) env.createdDirs.add(name);
      if (name !== 'assets') return { name, kind: 'directory' };
      // The assets dir supports the probe semantics the app relies on
      // (SPEC §6.4): getFileHandle without create rejects NotFoundError.
      // removeEntry mirrors the real DirectoryHandle.removeEntry(name);
      // values() mirrors the real async enumeration of handles; entries()
      // mirrors the real async enumeration of [name, handle] pairs (SPEC
      // §27 collision check).
      return {
        name,
        kind: 'directory',
        async *values() {
          for (const assetName of env.assetsFiles.keys()) yield { name: assetName, kind: 'file' };
        },
        async *entries() {
          for (const assetName of env.assetsFiles.keys()) yield [assetName, { name: assetName, kind: 'file' }];
        },
        [Symbol.asyncIterator]() {
          return this.values();
        },
        async removeEntry(fname) {
          if (env.failNextRemoveEntry) {
            const message = env.failNextRemoveEntry;
            env.failNextRemoveEntry = null;
            throw new Error(message);
          }
          if (!env.assetsFiles.has(fname)) {
            const err = new Error('Failed to execute removeEntry: No entry found for key');
            err.name = 'NotFoundError';
            throw err;
          }
          env.assetsFiles.delete(fname);
          env.removedAssets.push(fname);
        },
        async getFileHandle(fname, fopts) {
          if (fopts && fopts.create && !env.assetsFiles.has(fname)) env.assetsFiles.set(fname, null);
          if (!env.assetsFiles.has(fname)) {
            const err = new Error('Failed to execute getFileHandle: No entry found for key');
            err.name = 'NotFoundError';
            throw err;
          }
          return {
            name: fname,
            kind: 'file',
            async getFile() {
              return env.assetsFiles.get(fname);
            },
            async createWritable() {
              if (env.failNextAssetWrite) {
                const message = env.failNextAssetWrite;
                env.failNextAssetWrite = null;
                throw new Error(message);
              }
              let written = null;
              return {
                async write(chunk) {
                  written = chunk;
                },
                async close() {
                  if (env.failNextAssetClose) {
                    const message = env.failNextAssetClose;
                    env.failNextAssetClose = null;
                    throw new Error(message);
                  }
                  env.assetsFiles.set(fname, written);
                },
              };
            },
          };
        },
      };
    },
  });

  env.pickedDir = makeDirHandle(folderName);

  return {
    env,
    makeDirHandle,
    install(window) {
      window.showDirectoryPicker = (opts) => {
        env.pickerCalls.push(opts);
        if (env.declineNextPicker) {
          env.declineNextPicker = false;
          const err = new Error('The user canceled the picker');
          err.name = 'AbortError';
          return Promise.reject(err);
        }
        return Promise.resolve(env.pickedDir);
      };
      window.showOpenFilePicker = (opts) => {
        env.sourcePickerCalls.push(opts);
        if (env.declineNextSourcePicker) {
          env.declineNextSourcePicker = false;
          const err = new Error('The user canceled the picker');
          err.name = 'AbortError';
          return Promise.reject(err);
        }
        const answer = () => (env.sourceFile ? [{
          kind: 'file',
          name: env.sourceFile.name,
          getFile: () => Promise.resolve(env.sourceFile),
        }] : []);
        // A check that wants to watch the document while the dialog is still open — the file add's
        // round trip is where a placement can go stale — sets env.holdSourcePicker before the press
        // and calls env.releaseSourcePicker() when it has seen enough. Held and released is the only
        // way to tell an insert that re-derives its placement from one that remembered it.
        if (env.holdSourcePicker) {
          let release;
          const pending = new Promise((resolve) => { release = resolve; });
          env.releaseSourcePicker = () => {
            env.holdSourcePicker = false;
            release();
          };
          return pending.then(answer);
        }
        return Promise.resolve(answer());
      };
      window.indexedDB = {
        open() {
          const req = {};
          env.next(() => {
            req.result = {
              createObjectStore(name) {
                env.idbStores.add(name);
                return {};
              },
              transaction() {
                return {
                  objectStore() {
                    return {
                      get(key) {
                        const r = {};
                        env.next(() => {
                          r.result = env.idbHandles.get(key);
                          r.onsuccess();
                        });
                        return r;
                      },
                      put(value, key) {
                        const r = {};
                        env.next(() => {
                          if (env.idbPutFails) {
                            r.error = { name: 'QuotaExceededError', message: 'the handle store would not take it' };
                            r.onerror();
                            return;
                          }
                          env.idbHandles.set(key, value);
                          r.onsuccess();
                        });
                        return r;
                      },
                    };
                  },
                };
              },
              close() {},
            };
            if (!env.idbStores.has('handles')) req.onupgradeneeded();
            req.onsuccess();
          });
          return req;
        },
      };
    },
  };
}

// ---------------------------------------------------------------------
// Timing seams: when a write happened, and what the app asked the browser to wait for
// ---------------------------------------------------------------------
//
// `npm test` fans every check file out into its own process — one per core, alongside other
// sessions on the box — so wall-clock sleeps and timer callbacks can land a second or more late.
// A check that measures a moment with its own polling sleeps, or that holds the app to a fixed
// millisecond allowance, is therefore measuring the machine running the suite rather than the app.
// These two seams are how a check measures the app's own moments instead:
//
//   * `recordWrites` timestamps a write inside the folder layer, at the instant the file is closed
//     over, so "when" never depends on when a poll happened to look;
//   * `recordTimers` says what delay the app asked the browser for and when that timer actually
//     ran, which separates the app's promise (a delay) from the machine's (when it honours it), and
//     arms a turn probe that counts the event loop's own turns;
//   * `cpuMicros` says how much work this process has done, so a bound on the *work* a chain costs
//     survives a box where the same work takes a second of elapsed time.
//
// A bound built from them holds identically on an idle box and a saturated one: the app is charged
// for the delay it armed, for the turns its chain took, and for the work it spent; the scheduler is
// charged for its own lateness, which nothing here counts against the app. Every lower bound ("never
// before the delay had run") needs no such treatment: a timer cannot fire early, so those bounds
// already pin the app rather than the box.

/**
 * How much CPU this process has used, in microseconds. Wall time tells you how busy the machine
 * was; this tells you how much work happened, and a check that bounds work is the same check at
 * any load. The app runs in this process (jsdom runs its script here), so every byte it serialized
 * and every promise hop it made is counted here and nothing else's is.
 */
export function cpuMicros() {
  const used = process.cpuUsage();
  return used.user + used.system;
}

/** EVIDENCE_CPU_REPORT=1 prints, at the end of a file, the biggest work figure a check saw. */
const CPU_REPORT = process.env.EVIDENCE_CPU_REPORT ? { turn: 0 } : null;
if (CPU_REPORT) {
  process.on('exit', () => console.error(
    `CPU report: save turn ${Math.round(CPU_REPORT.turn / 1000)}ms of CPU`));
}

/**
 * Every write that lands on a file in the picked folder, in order, each as the instant the file was
 * closed over (`at`), how much CPU this process had used at that instant (`cpu`), and the bytes the
 * file held then. `writes.length` is how many writes happened and
 * `writes[i + 1].at - writes[i].at` is a gap between two of them that means something.
 *
 * The timestamp is taken at the folder seam, not at the end of a poll: a check that bounds when a
 * write landed must bound the app's moment, not the moment a loaded machine got round to noticing
 * it. Pair with `recordTimers` to bound a scheduled write against the timer that owed it.
 */
export function recordWrites(fs, name = 'index.html') {
  const writes = [];
  fs.recordedWrites = writes; // reachable from the env, so a session helper can install the seam once
  const folder = fs.env.pickedDir;
  const fileOf = folder.getFileHandle.bind(folder);
  folder.getFileHandle = async (entryName, options) => {
    const file = await fileOf(entryName, options);
    if (entryName !== name) return file;
    const writableOf = file.createWritable.bind(file);
    file.createWritable = async () => {
      const writable = await writableOf();
      const closeOf = writable.close.bind(writable);
      writable.close = async () => {
        await closeOf();
        writes.push({ at: Date.now(), cpu: cpuMicros(), bytes: fs.env.files.get(entryName) });
      };
      return writable;
    };
    return file;
  };
  return writes;
}

/**
 * What the app asked the browser to wait for, and what the browser actually did, from the moment
 * this was installed: one entry per timer — the callback's name, the delay the app passed, the
 * instant it armed it (`armedAt`, with `armedCpu` alongside), the instant it ran (`firedAt`, and
 * `firedCpu` with it; or `cancelledAt` if the app took it down first). The app arms its schedules
 * through `window.setTimeout`, so wrapping that property once sees every one of them; `name` is how
 * a check picks out the one it cares about (`runScheduledAutoSave` for every unattended write the
 * schedule starts).
 *
 * This is the seam that makes a timing bound load-proof: the moment the app owed is
 * `armedAt + delay`, and the moment its own timer ran is `firedAt`. The difference between them is
 * the scheduler's lateness, not the app's, and a bound built on it is the same bound at any load.
 */
export function recordTimers(window) {
  const timers = [];
  const setOf = window.setTimeout.bind(window);
  const clearOf = window.clearTimeout.bind(window);
  window.setTimeout = function (callback, delay, ...args) {
    const entry = {
      name: typeof callback === 'function' ? callback.name || '(anonymous)' : String(callback),
      delay: Number(delay) || 0,
      armedAt: Date.now(),
      armedCpu: cpuMicros(),
      firedAt: null,
      firedCpu: null,
      cancelledAt: null,
      id: null,
    };
    timers.push(entry);
    entry.id = setOf(function () {
      entry.firedAt = Date.now();
      entry.firedCpu = cpuMicros();
      return typeof callback === 'function' ? callback.apply(window, args) : undefined;
    }, delay);
    return entry.id;
  };
  window.clearTimeout = function (id) {
    const timer = timers.find((candidate) => candidate.id === id);
    if (timer && timer.firedAt === null) timer.cancelledAt = Date.now();
    return clearOf(id);
  };
  timers.probe = armTurnProbe(window);
  return timers;
}

/**
 * The turn probe: a timer armed through the same recorded seam as the app's own, that re-arms itself
 * a millisecond later and stamps every turn it sees. A turn is the unit the app's chains are counted
 * in, and a probe tick is one of them, so "no turn of the loop ran between these two moments" is a
 * claim no amount of load can fake: however late each turn arrives, a chain that holds no timer
 * leaves no room for a tick between its first moment and its last — while the millisecond it waits
 * keeps the probe from spinning the loop and stealing the very CPU the checks measure. It stops at
 * its own ceiling rather than holding the event loop open forever, and a session that ends closes
 * its window, which takes the probe down with it.
 */
function armTurnProbe(window) {
  const probe = { turns: [], of: 0, limit: 30000 };
  const arm = () => {
    if (probe.of >= probe.limit || window.closed) return;
    window.setTimeout(function evTurnProbe() {
      probe.of += 1;
      probe.turns.push(Date.now());
      if (probe.turns.length > 8000) probe.turns.splice(0, 4000);
      arm();
    }, 1);
  };
  arm();
  return probe;
}

/** How many turns of the event loop ran strictly between two instants, counted by the probe. */
export function turnsBetween(timers, from, to) {
  assert.ok(timers.probe, 'turnsBetween: the timer seam was installed with recordTimers, which arms the turn probe');
  return timers.probe.turns.filter((at) => at > from && at < to).length;
}

/**
 * That nothing interrupted the span from `from` to `to`: no turn of the event loop ran inside it, so
 * whatever happened there happened as one chain of work and not as a wait. This is the load-proof
 * form of "right away" — a busy machine makes every turn arrive late and cannot insert a turn into a
 * chain that has none.
 */
export function assertNoTurnBetween(timers, from, to, label) {
  const turns = turnsBetween(timers, from, to);
  assert.equal(turns, 0,
    `${label}: not one turn of the event loop ran between them — the chain held no wait, whatever `
    + `pace the machine kept (${turns} turn(s) ran in between)`);
}

/**
 * The app's own timer for a write: the last timer named `name` that had run at or before the instant
 * that write landed. `null` means the write was not owed to any such timer at all, which is itself a
 * finding — a write with no schedule behind it.
 *
 * Which timer fired last before the write matters because the app cancels and re-arms its one
 * outstanding timer on every change, and clamps the delay to zero once the moment has passed. So the
 * timer a check finds here is the one whose callback was running when the write chain began, and the
 * check goes on to hold *that* one to the delay it armed.
 */
export function timerOwing(timers, name, at) {
  return timers.filter((timer) => timer.firedAt !== null && timer.name === name
    && timer.firedAt <= at).at(-1) || null;
}

/**
 * The most work a check ever allows between the moment a write was owed and the instant the file was
 * closed over. It is a figure in milliseconds of *this process's* CPU, not of elapsed time: from that
 * moment on, the unattended save holds no timer, so everything in the span is work — the app's own
 * handling, the document serialized, the assets walked, the bytes written through the folder layer,
 * and the collector's share of all of it, which on a box running ninety-odd jsdom processes at once
 * is worth several hundred milliseconds on its own. Measured across the suite's own runs, the span
 * costs 45ms of CPU on an idle machine and up to 670ms on a saturated one for the same document and
 * the same code, which is exactly why the bound is stated in work: a loaded box cannot spend more
 * work than the work there is, and a chain that ran away — a save per keystroke, a loop that never
 * ends — spends more than this.
 *
 * This is a ceiling on the chain, never an allowance for lateness: the bound that says a write was
 * not late is the timer seam (`timerOwing`, `assertWroteWithinSaveWork`) or the absence of a wait
 * (`assertWroteWithoutWaiting`), and both hold at any load.
 */
export const SAVE_WORK_CPU_MS = 1500;

/**
 * That a write followed the moment named by `cpuMark` — a timer's `firedCpu`, or `cpuMicros()` taken
 * just before an event the app was waiting for — within a save's worth of work: `SAVE_WORK_CPU_MS`
 * of CPU, which is what serializing this document and writing it through the folder layer costs. A
 * busy box makes that work take longer on the wall clock; it cannot make it more work.
 */
export function assertWroteWithinSaveWork(write, cpuMark, label) {
  assert.ok(Number.isFinite(cpuMark), `assertWroteWithinSaveWork: the mark the span is measured from `
    + 'has to be a reading of this process’s work clock');
  const cpu = write.cpu - cpuMark;
  if (CPU_REPORT) CPU_REPORT.turn = Math.max(CPU_REPORT.turn, cpu);
  assert.ok(cpu <= SAVE_WORK_CPU_MS * 1000,
    `${label}: within ${Math.round(cpu / 1000)}ms of CPU of the moment it was owed — a ceiling on what `
    + `that span may cost as work (${SAVE_WORK_CPU_MS}ms), with nothing allowed for how long the `
    + 'machine took to spend it');
  return cpu;
}

/**
 * The wait the app armed for itself, held to the delay it was given: `timer.delay` is the number the
 * app passed to the browser, so it can never be a longer wait than `idle`. That the write was not
 * *early* is a separate fact, and every check states it as its own lower bound on the write's moment
 * at the folder seam — the one kind of timing bound load can never break, since a busy machine can
 * only ever deliver a write late.
 */
export function assertArmedForDelay(timer, idle, label) {
  assert.ok(timer.delay <= idle,
    `${label}: the app armed no longer a wait than the ${idle}ms it was given (${timer.delay}ms)`);
  return timer;
}

/**
 * The poll-free way to pin that a scheduled write was not late, in the two facts a bound like that
 * can honestly rest on. `timerOwing` finds the app's own timer for the write and
 * `assertArmedForDelay` holds it to the delay it armed; `assertWroteWithinSaveWork` then holds the
 * file to closing within a save's worth of work of that timer running. Nothing here is an allowance
 * for a busy machine: the machine's lateness shows up as `firedAt` being late, which no assertion
 * here charges to the app, and what is held is the app's own promise and its own work.
 *
 * `idle` is the delay the app was given for a write like this one — the idle delay, or the ceiling
 * interval, whichever the check says this write was owed.
 */
export function assertWrittenOnDueTime(write, timers, { idle, label,
  timerName = 'runScheduledAutoSave' }) {
  const timer = timerOwing(timers, timerName, write.at);
  assert.ok(timer, `${label}: no timer the app armed itself ran before the write landed — the schedule `
    + 'did not owe this write');
  assertArmedForDelay(timer, idle, label);
  assertWroteWithinSaveWork(write, timer.firedCpu, `${label}: and the file followed the timer that owed it`);
  assertNoTurnBetween(timers, timer.firedAt, write.at,
    `${label}: and the file closed inside the very turn that timer ran`);
  return timer;
}

/**
 * That a write ran on an event rather than on a wait: between `fromCpu` (`cpuMicros()` taken just
 * before the event the app was reacting to) and the instant the write closed, no timer named `name`
 * was both armed and run (a timer armed for no time at all is a deferral, not a wait, and does not
 * count). A write that had a wait in front of it would have armed one and fired it, however short the
 * machine made the wait look. Pair this with `assertNoTurnBetween` from the same mark, which says no
 * turn of the loop ran in that span either: together they say the write came straight out of the
 * event, as one chain of work, and that nothing waited.
 */
export function assertWroteWithoutWaiting(write, timers, fromCpu, label,
  timerName = 'runScheduledAutoSave') {
  assert.ok(Number.isFinite(fromCpu), `assertWroteWithoutWaiting: the moment the write was owed has to `
    + 'be a reading of this process’s work clock');
  const waited = timers.find((timer) => timer.name === timerName && timer.firedCpu !== null
    && timer.delay > 0 && timer.armedCpu >= fromCpu && timer.firedCpu <= write.cpu);
  assert.equal(waited, undefined,
    `${label}: no timer was armed and run between the moment it was owed and the file being closed — `
    + 'the write came out of that moment, not out of a wait');
}

/**
 * Poll until `fn` holds, with a budget that is deliberately generous: the poll only decides *that*
 * the fact is there, never *when* it happened, so a loaded machine can only stretch the wait, never
 * turn a true fact false. Checks that bound when something happened take the moment from
 * `recordWrites`, not from here.
 */
export async function settled(label, fn, { tries = 150, step = 20 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, step));
  }
  assert.fail(`${label} — it had not happened after ${tries * step}ms of watching`);
}

/**
 * Press the screenshot toolbox's open image tool on a part of a screenshot — the
 * established route to the command: right-click the content to summon the toolbox,
 * then press the tool. image-click-open holds the picture click to the request this
 * press makes, so both entrances live in one shared helper.
 */
export function pressOpenImageTool(window, target) {
  return pressScreenshotTool(window, target, 'open-image');
}

/**
 * The screenshot pictures of the live document, in document order: the
 * `<img class="ev-img">` that is each screenshot's own picture, which is what the
 * delegated picture click acts on. A check names the one it means by index or by
 * filtering, so it never has to say how the picture was made.
 */
export function screenshotPictures(document) {
  return [...document.querySelectorAll('#evidence .ev-screenshot > img.ev-img')];
}

/**
 * The source the app hands the browser for a picture whose authored markup names
 * `source` — the relative path resolved against the document's own URL. A check
 * states the picture it means (a file in the assets folder beside the document)
 * instead of a fixture's absolute path.
 */
export function resolvedSource(source) {
  return new URL(source, DEFAULT_APP_URL).href;
}

/**
 * The app booted over a hand-authored document: the bare boot skeleton plus one
 * section — titled "Shots", so a check can point at `#evidence > .ev-section` —
 * whose body holds `bodyMarkup`. This is the portable seam for a check that needs
 * content the document arrived with, an authored screenshot or an authored
 * picture, rather than the generated fixture, and every screenshot suite's own
 * boot-and-author helper is a copy of these four lines.
 */
export function loadAppWithBody(bodyMarkup, options) {
  return loadApp(appSource().replace(
    '<main id="evidence"><h1 class="ev-doc-title">' +
    '<span class="ev-text ev-doc-title-text"></span></h1></main>',
    '<main id="evidence"><h1 class="ev-doc-title">' +
    '<span class="ev-text ev-doc-title-text"></span></h1>' +
    '<section class="ev-section"><h2 class="ev-title">' +
    '<span class="ev-text ev-title-text">Shots</span></h2>' +
    `<div class="ev-body">${bodyMarkup}</div></section></main>`,
  ), options);
}

/**
 * The same hand-authored document, with the section handed back alongside the
 * loaded app: `bodyMarkup` fills the body of the document's one titled section,
 * and `section` is that section — the check's starting document read as a
 * section, not as a page. This is the fixture seam for a check that wants a
 * section whose body already holds named content built from markup, rather than
 * content it assembled by clicking the tools it is about to measure.
 */
export function loadSectionWithBody(bodyMarkup, options) {
  const app = loadAppWithBody(bodyMarkup, options);
  const section = app.document.querySelector('#evidence > .ev-section');
  assert.ok(section, 'the hand-authored document boots with the one section it describes');
  return { ...app, section };
}

/**
 * An element's own children, in document order, each as its first class name with the leading dot:
 * ['.ev-comment', '.ev-section', …]. The shared reading of what an element holds and in what order,
 * and the shape every placement check asserts against — a section body below, a row strip's pictures
 * and its chrome in the screenshot suites, where the strip's own children are the claim. The
 * after-adds suites' private `tagsOf` and `classList` are copies of it, and are migrated here as
 * those suites are touched.
 */
export function elementClasses(el) {
  return [...el.children].map((child) => '.' + child.className.split(' ')[0]);
}

/**
 * One section's own body children, in document order, each as its single class name:
 * ['.ev-comment', '.ev-section', …]. `elementClasses` of the body the section owns.
 */
export function sectionBodyClasses(section) {
  const body = section.querySelector(':scope > .ev-body');
  assert.ok(body, 'the section owns a body of its own');
  return elementClasses(body);
}

/**
 * Build the subsection a fixture wants at the END of a section's body, after whatever the body
 * already holds, and return it. Starting documents were built this way; a section toolbox's
 * `+ subsection` now starts the body it lands in instead
 * (.scratch/section-palette-head-adds/05), so a fixture that wants the trailing one says so.
 *
 * The gesture is the bottom add toolbox with the body's last content row focused: an add anchored
 * on a row lands immediately after that row, and 05 leaves that answer alone. A row's own toolbox
 * offers no child-section tool at all, so the focus anchor is the only route to this slot. An
 * empty body has no row to anchor on, and its head *is* its end, so there the section's own
 * toolbox answers. `sectionAction(section,
 * 'add-section-sub')` is the other answer, and it is the one 05 moved: a section toolbox now heads
 * its section's body. A body whose last child is already a subsection has no append-after-it
 * gesture at all — a focused heading starts that section, and the add toolbox's fallback walks down
 * into the trailing subsection — so a fixture that needs that shape authors the markup instead.
 */
export function subsectionAfterContent(section) {
  const body = section.querySelector(':scope > .ev-body');
  assert.ok(body, 'the section owns a body of its own to end with a subsection');
  const last = body.lastElementChild;
  if (last) {
    assert.ok(!last.matches('.ev-section'),
      'subsectionAfterContent: nothing adds a child section after a trailing subsection; a fixture '
      + "that wants that shape authors the section as the body's last child");
    const field = last.querySelector(
      '.ev-comment-text, .ev-code-text, .ev-prop-key, .ev-prop-value, .ev-caption',
    );
    assert.ok(field,
      `subsectionAfterContent: the body's last row (${last.className}) owns no field a subsection `
      + 'can anchor on; a file or URL row ends a body only in authored markup');
    field.focus();
    endAddAction(section.ownerDocument, 'add-section-sub');
  } else {
    sectionAction(section, 'add-section-sub').click();
  }
  const added = body.lastElementChild;
  assert.ok(added && added.matches('.ev-section'),
    'subsectionAfterContent: the body ends in the child section the fixture asked for');
  return added;
}

/**
 * The pending screenshot a fixture wants *after* the content a section body already holds, and the
 * gesture that puts it there. Starting documents were built with `sectionAction(section,
 * 'add-screenshot')`; a section toolbox's `+ screenshot` now *starts* its section — joining the
 * strip that heads the body as that strip's first image, or opening a strip of its own at the head
 * when the body begins with something else (.scratch/section-palette-head-adds/06). A fixture that
 * wants the imagery at the body's end says so: focus the body's last content row and press the
 * bottom add toolbox's `+ screenshot`, which is the after-the-anchored-row rule 06 leaves alone —
 * the same gesture `subsectionAfterContent` uses, and it grows the trailing strip when the body
 * already ends with one, which is what a fixture adding another picture to a strip wants. An empty
 * body has no row to anchor on, and its head *is* its end, so there the section's own toolbox
 * answers. Returns the placeholder, for a check that wants to paste into it, delete it, or look at
 * where it sits before filling it.
 */
export function pendingScreenshotAfterContent(section) {
  const body = section.querySelector(':scope > .ev-body');
  assert.ok(body, 'the section owns a body of its own to end with a screenshot');
  const last = body.lastElementChild;
  if (last) {
    assert.ok(!last.matches('.ev-section'),
      'pendingScreenshotAfterContent: nothing adds a screenshot after a trailing subsection; a '
      + "fixture that wants that shape authors the strip as the body's last child");
    const field = last.querySelector(
      '.ev-comment-text, .ev-code-text, .ev-prop-key, .ev-prop-value, .ev-caption',
    );
    assert.ok(field,
      `pendingScreenshotAfterContent: the body's last row (${last.className}) owns no field a `
      + 'screenshot add can anchor on; a file or URL row ends a body only in authored markup');
    field.focus();
    endAddAction(section.ownerDocument, 'add-screenshot');
  } else {
    sectionAction(section, 'add-screenshot').click();
  }
  const pending = section.ownerDocument.querySelector('#evidence .ev-screenshot-pending');
  assert.ok(pending, 'pendingScreenshotAfterContent: the add put a placeholder in the document');
  assert.equal(pending.parentElement && pending.parentElement.closest('.ev-body'), body,
    'pendingScreenshotAfterContent: the placeholder landed in this section body');
  const at = pending.parentElement.matches('.ev-shot-row')
    ? pending.parentElement.lastElementChild
    : body.lastElementChild;
  assert.equal(at, pending,
    'pendingScreenshotAfterContent: the placeholder ends the body — or the strip at its end — '
    + 'rather than starting them, which is what a section toolbox answers now');
  return pending;
}

/**
 * Build the row strip a fixture wants at the END of a section body, holding `count` pictures pasted
 * through the app's own paste flow, and return it. The same decoupling as `pendingScreenshotAfterContent`
 * — a section toolbox's `+ screenshot` starts the section now (06) — and the same shape as the
 * suites' own paste loops, which is why they folded into this one. The strip joins the trailing one
 * when the body already ends with a strip, so `count` pictures land in a single strip either way.
 * The caller stubs the image pipeline first, exactly as the loops it replaces did.
 */
export async function screenshotRowAfterContent(window, section, { count = 1 } = {}) {
  const body = section.querySelector(':scope > .ev-body');
  assert.ok(body, 'the section owns a body of its own to end with a row strip');
  const before = body.querySelectorAll(':scope > .ev-shot-row > .ev-screenshot').length;
  for (let i = 0; i < count; i++) {
    pasteImage(window, pendingScreenshotAfterContent(section));
    await waitFor(() =>
      body.querySelectorAll(':scope > .ev-shot-row > .ev-screenshot').length === before + i + 1);
  }
  const strip = body.lastElementChild;
  assert.ok(strip && strip.matches('.ev-shot-row'),
    'screenshotRowAfterContent: the body ends in the row strip the fixture asked for');
  return strip;
}

/**
 * Load the app into a browser-like DOM and run its embedded script.
 * jsdom has no real file downloads, so the test harness stubs the two
 * browser features jsdom does not implement: URL.createObjectURL and
 * anchor click navigation. Every "download" the app performs is captured
 * in result.downloads as { name, href, blob }.
 * Pass `fs` (a createFileSystemEnv() result) to install the mocked File
 * System Access + IndexedDB APIs and exercise primary (in-place) save mode.
 * Without `fs`, the default browser has File System Access but no IndexedDB
 * handle store, so it uses download fallback. Pass `fileSystemAccess: false`
 * to exercise an unsupported browser.
 */
export function loadApp(html = appSource(), { url = DEFAULT_APP_URL, fs, fileSystemAccess = true, beforeParse } = {}) {
  const downloads = [];
  // Silence jsdom's unimplemented-browser-feature noise, but keep real errors visible.
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (err) => {
    if (!String(err.message).startsWith('Not implemented')) console.error(err);
  });

  const dom = new JSDOM(html, {
    url,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.__operationLogs = [];
      const originalLog = window.console.log.bind(window.console);
      window.console.log = (...parts) => {
        const line = parts.join(' ');
        if (line.startsWith('Operation started: ') || line.startsWith('Operation finished: ')) {
          window.__operationLogs.push(line);
        }
        originalLog(...parts);
      };
      window.URL.createObjectURL = (blob) => {
        const id = `blob:mock-${downloads.length + 1}`;
        downloads.push({ id, blob });
        return id;
      };
      window.URL.revokeObjectURL = () => {};
      window.HTMLAnchorElement.prototype.click = function () {
        const pending = downloads.find((d) => d.id === this.href);
        downloads.push({ name: this.download, href: this.href, blob: pending ? pending.blob : null });
      };
      if (fs) fs.install(window);
      else if (fileSystemAccess) window.showDirectoryPicker = () => Promise.reject(
        new window.DOMException('The user canceled the picker', 'AbortError'),
      );
      if (beforeParse) beforeParse(window);
    },
  });
  return { dom, window: dom.window, document: dom.window.document, downloads };
}

/**
 * Build the document's first section through the app's own standalone
 * "+ section" button (0040: bare boot — no section exists at boot, so
 * suites that need one build their own instead of leaning on boot content).
 */
export function addFirstSection(document) {
  document.querySelector('button[data-action="add-section-top"]').click();
  return document.querySelector('#evidence > .ev-section');
}

/**
 * The live persistent add toolbox: the element the app keeps as a direct child of the
 * evidence root and marks with `data-add-toolbox`. Every add-toolbox check that needs
 * the toolbox itself — a control nested inside it, its chrome, its place in the
 * document's child list — starts here instead of re-typing the selector.
 */
export function addToolbox(document) {
  const toolbox = document.querySelector('#evidence > [data-add-toolbox]');
  assert.ok(
    toolbox,
    'the live document renders the add toolbox at #evidence > [data-add-toolbox]',
  );
  return toolbox;
}

/**
 * The persistent add toolbox's control for one action. The toolbox marker plus the
 * control's `data-action` is the public seam every add-toolbox check reaches through.
 * The control is sought anywhere inside the toolbox — the same untagged form
 * `sectionAction` uses — so a control nested in a group inside the toolbox is reached
 * without touching this helper.
 */
export function endAddButton(document, action) {
  const control = addToolbox(document).querySelector('[data-action="' + action + '"]');
  assert.ok(control, `the persistent add toolbox exposes ${action}`);
  return control;
}

/**
 * Click one action of the persistent end-of-document add toolbox. The control is
 * the public seam every add-toolbox check drives; `action` is its data-action.
 * A jsdom click never moves focus, so a check that needs a focused element
 * focuses it itself, before or after the click.
 */
export function endAddAction(document, action) {
  endAddButton(document, action).click();
}

/**
 * The add toolbox's keyboard shortcut for each of its nine actions, keyed by the
 * button's `data-action`. This is the one place the app's shortcut table is mirrored in
 * the suite, and the shortcut surface is itself behaviour: ticket 11 pins that every key
 * lands exactly where its button lands, so the key table has to be pinned too. The third
 * verb of the section add family joined it in .scratch/section-add-family/05, which is
 * why the family answers three keys and not two.
 */
export const ADD_SHORTCUT_KEYS = {
  'add-section-top': 'e',
  'add-section-sub': 'u',
  'add-section-sib': 'g',
  'add-comment': 'm',
  'add-code': 'd',
  'add-property': 'y',
  'add-file': 'l',
  'add-url': 'r',
  'add-screenshot': 'o',
};

/**
 * Press one action's add-toolbox shortcut (Ctrl+key) where the focus is. `target` is the
 * element a browser would send the key at — the field that holds focus, or the chrome
 * control it moved to. A jsdom keydown never moves focus either, so a check that needs
 * the anchor remembered from an earlier content focus says so by what it passes here.
 * `repeat: true` is the auto-repeat the browser sends while a key is held down, which the
 * app ignores so one press adds one element.
 */
export function endAddShortcut(
  window, action, target = window.document.activeElement, { repeat = false } = {},
) {
  const key = ADD_SHORTCUT_KEYS[action];
  assert.ok(key, `the persistent add toolbox gives ${action} a shortcut key`);
  assert.ok(target, `the ${action} shortcut has an element to press on`);
  target.dispatchEvent(new window.KeyboardEvent('keydown', {
    key,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    repeat,
  }));
}

/**
 * Right-click a section title and return the single shared section palette.
 * The context-menu event is the public ownership seam for selecting a section
 * before a test invokes one of the palette's delegated actions.
 */
export function sectionPalette(section) {
  const title = section.querySelector(':scope > .ev-title > .ev-title-text');
  if (title) {
    title.dispatchEvent(new title.ownerDocument.defaultView.MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: 120,
      clientY: 80,
    }));
  }
  return section.ownerDocument.querySelector('#evidence > .ev-section-palette[data-section-palette]');
}

/** Dispatch a browser-like context-menu event through the app's public event seam. */
export function dispatchContextMenu(
  window,
  target,
  { x = 120, y = 80, button = 2, pointerType } = {},
) {
  const event = new window.MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    button,
    clientX: x,
    clientY: y,
  });
  if (pointerType) Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
  return event;
}

/**
 * Dispatch a browser-like left click at `target` through the app's public event
 * seam. Unlike `element.click()`, the event carries the button, the modifier
 * keys, the click count and the viewport point a real click arrives with, which
 * is what lets a check say "the pointer was pressed here and released there" and
 * read back whether the app suppressed the browser's default action. A check that
 * wants the parts of a gesture without the click that concludes it uses
 * `dispatchMouse`.
 */
export function dispatchClick(
  window,
  target,
  { button = 0, detail = 1, ctrlKey = false, metaKey = false, x = 120, y = 80 } = {},
) {
  const event = new window.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    button,
    detail,
    ctrlKey,
    metaKey,
    clientX: x,
    clientY: y,
  });
  target.dispatchEvent(event);
  return event;
}

/**
 * Dispatch one mouse event of `type` at `target` with the button and the viewport
 * point a real pointer carries. Sending `mousedown` and `mouseup` without the
 * `click` a browser builds from them is how a check shows that a route answers
 * the browser's own click and no part of the gesture on its own.
 */
export function dispatchMouse(window, type, target, { button = 0, x = 120, y = 80 } = {}) {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button,
    buttons: button === 1 ? 4 : 1,
    clientX: x,
    clientY: y,
  });
  target.dispatchEvent(event);
  return event;
}

/** Select a section through its title and return one of the shared palette's actions. */
export function sectionAction(section, action) {
  if (section?.matches?.('.ev-section')) {
    const palette = sectionPalette(section);
    return palette?.querySelector(`[data-action="${action}"]`) || null;
  }
  return section?.querySelector?.(`[data-action="${action}"]`) || null;
}

/**
 * The toolbox the app summons over a piece of content — a section heading, a text row, a strip of
 * images, a single picture: right-click the part of it the pointer was pressed on, through the
 * public context-menu seam, and hand back the toolbox that appears at the evidence root. It is one
 * toolbox for every owner kind, and which kind owns it is what decides where its `+` tools put
 * content, which is why a check that means a row, a strip or a picture reaches it here rather than
 * re-typing the selector. A check that wants the toolbox itself — a surface of it, its heading, the
 * tools it offers — starts here; one that wants a tool of it uses `toolboxTool`. `ownerKind` names
 * what the check right-clicked, so a failure says whether it meant a row, a strip or a picture.
 */
export function toolboxOver(window, target, ownerKind) {
  dispatchContextMenu(window, target);
  const toolbox = window.document.querySelector('#evidence > .ev-section-palette');
  assert.ok(toolbox, `right-clicking the ${ownerKind} summons its toolbox`);
  return toolbox;
}

/**
 * One `+` or command tool of the toolbox over `target`, by its `data-action`: the toolbox of every
 * owner kind is one element, so this is the single place a check says which tool it pressed and
 * which element the toolbox was summoned over. A check that only wants the command run presses the
 * tool it hands back.
 */
export function toolboxTool(window, target, action, ownerKind) {
  const tool = toolboxOver(window, target, ownerKind)
    .querySelector(`:scope > button[data-action="${action}"]`);
  assert.ok(tool, `the ${ownerKind}'s own toolbox offers a ${action} tool`);
  return tool;
}

/**
 * Press one tool of the toolbox over a piece of screenshot content — the established route to a
 * screenshot command: right-click the content to summon the toolbox, then press the
 * tool. `action` is the tool's `data-action`, for example `open-image`. A check that
 * cares which screenshot the command reached passes the part of it it pointed at.
 */
export function pressScreenshotTool(window, target, action) {
  toolboxTool(window, target, action, 'screenshot').click();
}

/** Read the text of a captured download blob (downloads pushed by anchor click). */
export async function downloadText(entry) {
  return entry.blob.text();
}

/**
 * Poll until `fn` returns truthy (the paste chain spans several macrotasks;
 * jsdom's task counts vary), failing after the settle window.
 */
export async function waitFor(fn, { tries = 50, label = null } = {}) {
  for (let i = 0; i < tries; i++) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  // A bare failure tells the next reader that a condition did not hold; what they need is which
  // condition, and the check that wrote the wait is the only place that knows.
  assert.fail(label
    ? `${label} — it had not happened in ${tries} turns of the settle window`
    : 'expected condition was not met within the settle window');
}

/**
 * jsdom has neither createImageBitmap nor a 2D canvas; stub the decode →
 * re-encode pipeline and record the toBlob type, mirroring how
 * plain-text.test.js stubs execCommand. `files` collects the Files handed
 * to createImageBitmap.
 */
export function stubImagePipeline(window, { decodeError = null, encodeFails = false } = {}) {
  const toBlobCalls = [];
  const files = [];
  window.createImageBitmap = (file) => {
    files.push(file);
    if (decodeError) return Promise.reject(new Error(decodeError));
    return Promise.resolve({ width: 40, height: 20, close() {} });
  };
  window.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
  window.HTMLCanvasElement.prototype.toBlob = function (cb, type) {
    toBlobCalls.push(type);
    setTimeout(() => cb(encodeFails ? null : new window.Blob(['fake-png'], { type })), 0);
  };
  return { toBlobCalls, files };
}

/**
 * The lines the app's operation surface logged since `from` — the report every
 * toolbox press makes, which `loadApp` captures from the window's console as it
 * boots. A check takes the count before it presses a control and then requires
 * the pair that press reports: the start and the finish, and nothing else added
 * by the case under test. `from` is that earlier count.
 */
export function operationLines(window, from = 0) {
  return window.__operationLogs.slice(from);
}

/**
 * The pair the app's operation surface reports for a press of the screenshot
 * toolbox's open image tool: the start line and the finish line, in order. A
 * check that requires that tool to stay silent — a picture with nothing to
 * open — requires this pair and nothing added to it: no failure, no warning,
 * no report of its own.
 */
export const OPEN_IMAGE_REPORT = [
  'Operation started: Open image',
  'Operation finished: Open image — success — Open image completed',
];

/**
 * jsdom's window.open exists but does nothing observable — it returns null and
 * keeps no record. Replace it with a recorder and hand back the list of calls
 * in order, each one the URL and the window features the app asked for. This is
 * how a check sees what a picture-opening route asks the browser to open,
 * without the app knowing it is being watched.
 */
export function recordOpenWindows(window) {
  const opened = [];
  window.open = (url, target, features) => {
    opened.push({ url, target, features });
    return null;
  };
  return opened;
}

/**
 * jsdom has no ClipboardEvent constructor; attach an image-bearing
 * clipboardData to a plain Event (same seam as plain-text.test.js).
 */
export function pasteImage(window, target, { plain = '' } = {}) {
  const file = new window.File(['img-bytes'], 'capture.png', { type: 'image/png' });
  const ev = new window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', {
    value: {
      items: [{ type: 'image/png', getAsFile: () => file }],
      getData: (type) => (type === 'text/plain' ? plain : ''),
    },
  });
  target.dispatchEvent(ev);
  return ev;
}
