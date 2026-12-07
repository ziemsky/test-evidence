## Build and test

`test-evidence.html` is the whole app: one page with its stylesheet and script inline, opened straight in a browser.
There is no bundler and no compile step.

### Build commands
From the project root:

```sh
npm run fixture                  # write a populated document to build/test-evidence/
npm run fixture:screens          # repaint the demo's sample screenshots from scripts/fixture-screens.js
npm test                         # the portable jsdom suite
npm run test:chromium:all        # every real-browser check, one at a time, in one shared Chromium
npm run test:chromium:toc-drag   # or one check by name
npm run browser                  # which pid/port that Chromium is on
```

### Testing

Important: Run browser checks through those `test:chromium*` scripts, and take a check's page
from `openPage()` in `test/browser.js`: it hands back a tab in the Chromium the
suite already has open, in a throwaway browser context.

This prevents spawning zombie chromium processes impossible to reap by the agent, leading to exhaustion of resources.

Checks needing real layout, scrolling, or pointer geometry belong in that suite, not the jsdom one.

Read `docs/testing.md` if more details on writing and running tests is needed.

## Agent skills

### Issue tracker

Issues and specs live as Markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles map to identically named labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: read root `CONTEXT.md` and `docs/adr/` when they exist. See `docs/agents/domain.md`.
