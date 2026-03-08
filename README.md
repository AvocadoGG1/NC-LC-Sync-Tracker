# AutomateNCandLCTracking

Chrome extension for syncing solved problems across LeetCode and NeetCode.

The extension lives in `chrome_extension/` and is the only maintained product in this repository.

## What It Does

- syncs your solved LeetCode problems from LeetCode GraphQL
- syncs your completed NeetCode problems from NeetCode's callable API using your signed-in browser session
- dedupes overlapping problems by normalized title
- shows a combined unique solved total across both platforms
- supports manual mapping for unresolved NeetCode refs
- stores the latest sync result and diagnostics locally in the extension

## Main Files

- `chrome_extension/background.js`
- `chrome_extension/popup.html`
- `chrome_extension/popup.css`
- `chrome_extension/popup.js`
- `chrome_extension/manifest.json`

## Docs

- `chrome_extension/README.md` extension usage and developer-mode install
- `chrome_extension/PRIVACY_POLICY.md` privacy policy draft
- `chrome_extension/STORE_LISTING_COPY.md` Chrome Web Store listing text
- `chrome_extension/STORE_SUBMISSION_CHECKLIST.md` release checklist

## Packaging

Packaged extension zips are created locally in `dist/` and are intentionally ignored by Git.

## Notes

- Local screenshots are ignored by Git.
- The Chrome extension is the public/open-source artifact for this repo.
