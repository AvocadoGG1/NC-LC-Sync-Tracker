# NC LC Sync Chrome Extension

Chrome extension (Manifest V3) for syncing solved problems between LeetCode and NeetCode.

## Features

- One-click sync from popup.
- LeetCode solved data from GraphQL (`status: AC`).
- NeetCode completed data from `getCompletedProblems` callable API.
- Unique counting with dedupe by normalized title.
- Manual mapping UI for unresolved NeetCode refs.
- Diagnostics tools (`Copy Debug Report`, last sync health, NeetCode ref counts).
- Stores last sync result in extension local storage.

## Install (Developer Mode)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the folder: `chrome_extension`.

## Usage

1. Make sure you're logged in on both:
   - `https://leetcode.com`
   - `https://neetcode.io`
2. Click the extension icon.
3. Click **Run Sync**.
4. If unresolved refs appear, map each ref to a LeetCode title and save.
5. Use **Copy Debug Report** before filing issues or comparing sync behavior across runs.

## Verification Checklist

After reloading the extension:

1. Run **Run Sync** and confirm the totals populate.
2. Confirm the diagnostics section shows:
   - last sync health
   - NeetCode raw refs/matched/unresolved line
3. If unresolved refs appear, save a manual mapping, verify sync reruns, and confirm the mapping now appears under **Saved Mappings** where it can also be removed later.

## Notes

- The extension opens background tabs during sync and closes them automatically.
- If NeetCode token cannot be read, sign out/in on `neetcode.io` and retry.
- If LeetCode returns zero unexpectedly, verify you are logged in on `leetcode.com`.
