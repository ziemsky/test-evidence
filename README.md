# Test Evidence

Capturing test evidence by hand takes time. Turning notes, screenshots, and files
into a clear, consistent report takes more. General-purpose editors offer many
formatting tools, but finding and applying the right ones can get in the way of
documenting a test.

This project is a focused editor for that job. It gives you a
small set of reporting, context-specific controls close to the
content you are editing. You can concentrate on what happened and the evidence
that supports it while the document stays structured and readable.

> All you need is `test-evidence.html`.

Download it, open in a browser, add your evidence, and save the document;
your media will be preserved in `assets/`.

The result is a portable file you can reopen, share, archive, or print.

The first save shows some popups with instructions - pay attention and follow what they
say.

Saving back to the open file requires Chrome or Edge; other browsers can edit and
download copy of the document.

## Controls
* Automatically numbered sections and subsections.
* Table of content:
  * dynamically populated from sections,
  * with 'where am I' highlight as content is scrolled,
  * with the heading you jumped to glowing a few times when the page lands,
  * with draggable entries to re-arrange sections.
* Free text fields.
* Properties: aligned key-value fields.
* Context menu with context-specific tools (right-click).
* Embedded screenshots/illustrations.
* Attachments.
* Hyperlinks.

## Illustration

![01](docs/img/readme_01.png)

![01](docs/img/readme_02.png)

## Build and test

Generate a populated example in `build/test-evidence/`:
```
npm run fixture
```

Run portable checks:
```
npm test
```

Run browser checks:
```
npm run test:chromium:all
```

See `docs/build-artefacts.md` and `docs/testing.md` for details.
