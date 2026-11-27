# NC LC Sync Tracker


Chrome extension for syncing solved problems across LeetCode and NeetCode.

The extension lives in `chrome_extension/` and is the only maintained product in this repository.
## Install
[Install on Chrome Web Store](https://chromewebstore.google.com/detail/nc-lc-sync-tracker/pdedoigfpdcedlgikgllcnfdpaghdhjo)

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

## Notes

- The Chrome extension is the public/open-source artifact for this repo.

## Publishing a release

1. Bump `version` in `chrome_extension/manifest.json`.
2. Run `python scripts/publish_cws.py upload --submit` to build the zip, upload it, and submit it for review.

The script reads Chrome Web Store API credentials from `~/.config/nc-lc-sync/cws.json`, which lives outside the repo. See the top of `scripts/publish_cws.py` for the file's format.
