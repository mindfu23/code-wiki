---
title: "Word reports and PowerPoint decks from scripts (doc-and-deck-build)"
tags: ["docx", "pptx", "powerpoint", "word", "pptxgenjs", "docx-js", "reports", "slides", "qr-code", "libreoffice"]
language: "javascript"
updated: "2026-12-13"
source_repo: "generic_modules"
description: "Build Word reports and PowerPoint decks from code, edit an already-edited .docx without losing the author's changes, render pages to check them, and make verified QR codes"
taxonomy:
  type: utility
  stack: [javascript, python]
  platform: [cli]
  domain: [developer-tools, content-tools]
  visibility: public
---

# Word reports and PowerPoint decks from scripts

**Module:** `generic_modules/doc-and-deck-build/` (see its README). Node (docx, pptxgenjs, jszip, react-icons,
sharp) plus small Python helpers run with `uv`. Uses the `docx` and `pptx` Claude skills when installed.

**Use it for:** a report and slide deck that share content, several color versions of one deck, or updating
a document after its author has edited it.

## Pieces

- **Structured pptxgenjs deck** (`examples/*/deck.js`): theme colors, named layouts, sections, helpers for
  cards, icon circles, bullet lists with bold labels, phone and desktop screenshot frames. End with
  `writeFile` → `fixDeck` → `applyTheme`.
- **`fixDeck`** (`lib/pptx-postprocess.js`): pptxgenjs splits a bold-label bullet (`Label: text`) into two
  paragraphs; this joins them, and optionally colors every bullet.
- **`docx_edit.py`**: change an existing .docx: replace text that occurs exactly once, swap or add pictures,
  clone a styled paragraph for new bullets, then save under a new name and validate against the original.
- **`render.py`**: LibreOffice to PDF to one contact sheet of chosen pages (`--pages`, `--find`).
- **`make_qr.py`**: QR code PNG, decoded back before use.

## Rules

1. Don't regenerate a document someone has edited: edit it and save the next version.
2. Never write into a file Word or PowerPoint has open (a `~$name` lock file beside it).
3. Validate *and* render every changed page; validators miss overlaps.
4. Screenshots at fixed sizes (phone 430 × 900, desktop 1400 × 900) drop into the same places on update.
5. Builds write to an `out/` folder unless told otherwise, so they can't overwrite delivered files.
