# The shared Chromium

Why every `*.chromium.js` check takes its page from `openPage()` in
`test/browser.js`, and why none of them starts a browser of its own.
`test/browser.js` carries the same account in its header comment and in the code it
explains.

## The leak

Chromium is a process *tree*: the browser process plus its crashpad handlers,
zygotes, GPU/network/storage services, and one or more renderers. A check that
spawns Chromium can address only the top-level process, and signalling that process
orphans the rest of the tree — the children are reparented to PID 1, where they sit
as `<defunct>` entries that no signal reaches and nothing reaps.

Measured on this repo before the shared browser landed: 12 test runs created 102
Chromium processes and left all 102 of them unreaped, still on the process table for
the next run. A browser taken out by a signal also leaves the profile's
`SingletonLock` pointing at a dead pid — the wedge `clearStaleProfileLock()` in
`test/browser.js` exists to clear.

## What the shared browser does instead

- **Started detached.** The browser is never a child of a test process, so no
  test's exit or crash can leave its tree half-dead and unparented.
- **Found, not started.** It comes up with `--remote-debugging-port=0` on the fixed
  profile `.browser/profile`. Chromium writes its port to
  `<profile>/DevToolsActivePort` and its pid to `<profile>/SingletonLock`, so any
  later test process probes those, connects to the browser already up, and hands
  back a page. The `about:blank` sentinel tab is what keeps headless Chromium alive
  between checks. Two processes racing to start one are sorted by a `mkdir` lock, so
  only one browser ever claims the profile.
- **Closed, not killed.** Shutdown goes through CDP's `Browser.close`: Chromium
  takes its own process tree down with it instead of being signalled and leaving
  the rest behind. `npm run browser:stop` is the only command that does this.
- **Isolated by context, not by profile.** Each page lives in its own browser
  context — a throwaway profile inside the same browser — and is disposed with the
  page, so no cookie, cache entry, or `file://` localStorage survives a check.

One browser tree per session, one tab per check, `close()` on the tab.

## A check that wants a browser of its own

Nothing in this suite needs one. A check that wants a clean profile takes a fresh
page, since every page already gets its own browser context; a check that wants a
clean browser runs `npm run browser:stop` and lets the next `openPage()` bring one
up.
