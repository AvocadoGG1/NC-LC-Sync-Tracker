# AutomateNCandLCTracking

Tools for syncing solved problems across LeetCode and NeetCode.

This repo currently contains two implementations:

- a Chrome extension in `chrome_extension/`
- an older Python CLI in `nclc_tracker/`

The Chrome extension is the primary packaged product in this repo today.

## Chrome Extension

The extension syncs your solved problems across LeetCode and NeetCode, dedupes by normalized title, and shows a combined unique solved total.

Current extension features:

- one-click sync from the popup
- LeetCode solved data via GraphQL
- NeetCode completed data via authenticated callable API access from the signed-in browser session
- unique solved counting across both sources
- manual mapping UI for unresolved NeetCode refs
- diagnostics for last sync health and NeetCode raw/matched/unresolved refs
- local storage of the latest sync result and manual mappings

Extension docs live in `chrome_extension/README.md`.

Useful extension files:

- `chrome_extension/background.js`
- `chrome_extension/popup.html`
- `chrome_extension/popup.css`
- `chrome_extension/popup.js`
- `chrome_extension/manifest.json`

## Python CLI

The repo also includes an older CLI implementation for syncing and reporting progress from the terminal.

CLI capabilities:

- pulls solved LeetCode problems
- reads completed NeetCode problems
- matches problems by normalized title
- outputs unique totals and breakdowns
- writes a JSON sync report to disk

Main package:

- `nclc_tracker/`

## Repo Layout

- `chrome_extension/` Chrome/Edge extension source
- `nclc_tracker/` Python CLI package
- `tests/` Python test files
- `dist/` local build artifacts such as packaged extension zips

## Notes

- Local screenshots and generated release zips are ignored in Git going forward.
- Packaged extension artifacts are kept locally under `dist/` and should be uploaded to the Chrome Web Store manually when needed.
