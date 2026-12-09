# Testing

Both suites run against the sources in the working tree as they are: there is no
build step to run first.

```sh
npm test                       # every portable jsdom check
node --test test/toc.test.js   # one file on its own
npm run test:chromium:all      # every real-browser check, one after another
npm run test:chromium:handles  # one check on its own
```

## Reading the checks

Each check file is self-contained — its fixture input, the steps, and the
assertions — so the file reads as the spec of the behavior it covers; read it
next to the app code it exercises. Files are named after the feature they cover
(`rename-file.test.js`, `section-palette-icons.test.js`), which is what makes one
feature's checks findable together:

```sh
node --test test/right-click-screenshot-palette.test.js   # one file
node --test test/rename-file*              # one feature's checks
```

`npm test` runs the glob in `package.json` (`test/**/*.test.js`), which covers a
`test/<feature>/` subdirectory too should one appear.

## Timing, under load

Every check file runs in its own process, several at a time, next to whatever
else the box is doing. A check that measures a moment with its own sleeps is
then reporting on the machine rather than the app: a `setTimeout(…, 20)` step
can land a second late, and a whole jsdom file can be killed outright when the
cgroup runs out of memory. Both are dealt with here.

The fan-out is capped — `--test-concurrency=8` in `npm test` — because a single
heavy check file peaks around 1.7 GB on its own and the default one-process-per-core
fan-out reaches the box's memory ceiling and loses processes to the OOM killer,
which shows up as a file failing with no assertion behind it.

For the moments themselves, `test/helpers.js` holds the seams a check reads the
app's own timing off instead of a stopwatch:

- `recordWrites(fs)` stamps each write where it happens — the instant the folder
  layer closes the file over — so `writes[i].at` is when the app wrote, and
  `writes[i].cpu` is how much work this process had spent by then.
- `recordTimers(window)` records every delay the app asks the browser for and
  when that timer actually ran, which separates the app's promise (a delay) from
  the machine's (when it honours it). It also arms a turn probe: a timer that
  re-arms a millisecond later and stamps every turn of the event loop, so
  `assertNoTurnBetween` can say a chain ran in one turn and mean it at any load.
- `assertWrittenOnDueTime`, `assertWroteWithinSaveWork`, `assertArmedForDelay`
  and `assertWroteWithoutWaiting` are how a check states that a write was owed by
  a schedule, ran on a moment rather than on a wait, and cost no more than a
  save's work. Where a figure is involved it is a figure in work — CPU
  milliseconds, `SAVE_WORK_CPU_MS` — never an allowance for elapsed time.

Poll loops are still fine, but only as a budget for *whether* to keep looking
(`settled`, and each file's own `until`): generous, and never the thing a bound
rests on. A lower bound on the clock — "not before its delay had run" — is the
one wall-clock claim load can never break, and checks state those plainly.

## Which suite a check belongs in

`test/*.test.js` run under jsdom, which models the DOM but not layout: `offsetTop`,
`getBoundingClientRect()` and friends all report zero, and there is no `DragEvent`
at all. Any check that needs real geometry, real scrolling, or the real
drag-and-drop pipeline belongs in the Chromium suite instead.

## Writing a Chromium check

The `*.chromium.js` checks drive a real headless Chromium over CDP. They share
**one** browser, and every check joins that arrangement in exactly one way: take
the page from `openPage()` in `test/browser.js`, drive it inside `try`, and release
it with `await page.close()` in the `finally`. `openPage()` reuses the one browser
the session keeps on `.browser/profile` and hands back a tab in a throwaway browser
context, so a check is isolated without owning a browser.

Follow that shape because a check that spawns its own Chromium leaks a process tree
that nothing can reap once its top-level process is signalled.
[`docs/shared-chromium.md`](shared-chromium.md) holds the full account — the
leak and what the shared browser does instead. Read it only when you need detail on
that one subject; the shape above is enough to write a check.

### The browser's own commands

```sh
npm run browser         # is it up, and on which pid/port?
npm run browser:start   # bring one up without running a check
npm run browser:stop    # shut it down cleanly (the only way it is ever stopped)
```

`test/browser.js` is that seam (`node test/browser.js [status|start|stop]`). The
browser binary is `chromium`, or whatever `CHROMIUM_BIN` names; the profile
directory is `.browser`, or whatever `EVIDENCE_BROWSER_DIR` names.

### One check per script

| Script | Check |
| --- | --- |
| `test:chromium` | `test/right-edge-palette.chromium.js` |
| `test:chromium:status` | `test/status-bar.chromium.js` |
| `test:chromium:handles` | `test/drag-handle-standalone.chromium.js` |
| `test:chromium:file-handle` | `test/drag-handle-file-left.chromium.js` |
| `test:chromium:toc-drag` | `test/toc-drag.chromium.js` |
| `test:chromium:toc-current-section` | `test/toc-current-section.chromium.js` |
| `test:chromium:toc-jump-pulse` | `test/toc-jump-pulse.chromium.js` |
| `test:chromium:filename` | `test/screenshot-filename-overlay.chromium.js` |
| `test:chromium:caption-rule` | `test/screenshot-caption-rule.chromium.js` |
| `test:chromium:palette-active` | `test/palette-active-state.chromium.js` |
| `test:chromium:picture-hit-area` | `test/right-click-picture-hit-area.chromium.js` |
| `test:chromium:split-alignment` | `test/split-row-alignment.chromium.js` |
| `test:chromium:add-splits-row` | `test/screenshot-add-splits-row.chromium.js` |
| `test:chromium:comment-add` | `test/focus-anchored-comment-add.chromium.js` |
| `test:chromium:body-adds` | `test/focus-anchored-body-adds.chromium.js` |
| `test:chromium:file-add` | `test/focus-anchored-file-add.chromium.js` |
| `test:chromium:screenshot-add` | `test/focus-anchored-screenshot-add.chromium.js` |
| `test:chromium:section-adds` | `test/focus-anchored-section-adds.chromium.js` |
| `test:chromium:add-section` | `test/focus-anchored-add-section.chromium.js` |
| `test:chromium:subsection-add` | `test/focus-anchored-subsection-add.chromium.js` |
| `test:chromium:add-toolbox-placement` | `test/add-toolbox-placement.chromium.js` |
| `test:chromium:add-toolbox-drop` | `test/add-toolbox-drop-target.chromium.js` |
| `test:chromium:paste-status` | `test/paste-rejection-feedback.chromium.js` |
| `test:chromium:shortcuts` | `test/focus-anchored-shortcuts.chromium.js` |
| `test:chromium:section-head-adds` | `test/section-palette-head-adds.chromium.js` |
| `test:chromium:row-toolbox-adds` | `test/row-toolbox-section-adds.chromium.js` |
| `test:chromium:depth-columns` | `test/section-add-depth-columns.chromium.js` |
| `test:chromium:unchanged-surfaces` | `test/section-add-unchanged-surfaces.chromium.js` |
| `test:chromium:palette-two-column` | `test/palette-two-column.chromium.js` |
| `test:chromium:auto-save-control` | `test/auto-save-control.chromium.js` |
| `test:chromium:auto-save-appearance` | `test/auto-save-appearance.chromium.js` |
| `test:chromium:auto-save-schedule` | `test/auto-save-schedule.chromium.js` |
| `test:chromium:auto-save-drag-blocker` | `test/auto-save-drag-blocker.chromium.js` |
| `test:chromium:auto-save-asset-copy-blocker` | `test/auto-save-asset-copy-blocker.chromium.js` |
| `test:chromium:auto-save-composition-blocker` | `test/auto-save-composition-blocker.chromium.js` |
| `test:chromium:auto-save-rendered` | `test/auto-save-rendered.chromium.js` |


## Generate a populated test document

Open `test-evidence.html` to start with an empty evidence document. To start from a
populated one instead, run this from the project root:

```sh
npm run fixture
```

The command creates `build/test-evidence/test-evidence.html` and
`build/test-evidence/assets/`. The assets directory contains the three sample PNG
screenshots and the JSON attachment; the HTML references these files by relative
path. Open `build/test-evidence/test-evidence.html` in a browser to use the
populated document. Every check that opens a generated fixture takes the document
name from the exported `DOCUMENT_FILE` rather than spelling it out.

To choose a different output directory, run:

```sh
npm run fixture -- /path/to/output
```

The command writes `test-evidence.html` and `assets/` inside that directory. It
leaves the tracked project `test-evidence.html` unchanged and refuses to use the
project root as the output directory. The default `build/` output is ignored by Git.

### The sample screenshots

The three sample pictures are PNG because PNG is the one image format the app
writes every screenshot in, on disk or inline (§6.5, 0021) — the demo carries the
same kind of file a paste creates. Their source of truth is `scripts/fixture-screens.js`: three mock storefront pages that
say what the demo document says in words (BASKET-204, SPRING10, the £48.50 total,
ORD-204). To repaint the committed PNGs after editing them:

```sh
npm run fixture:screens
```

Like every other Chromium consumer, that renderer takes its page from `openPage()`
in `test/browser.js` — the one shared browser — and never spawns its own. Each
picture it writes carries the digest of the page it was painted from, so
`test/fixture-screens.test.js` fails if a committed PNG is a stale render rather
than the current one; the same check keeps the mock screens honest to the demo's
stated data. `test/fixture-generation.test.js` then checks that the generated
fixture carries those pictures, at the pixel size each screen declares.
