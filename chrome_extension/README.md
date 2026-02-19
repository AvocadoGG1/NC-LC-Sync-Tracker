# NC LC Sync Chrome Extension

Chrome extension (Manifest V3) for syncing solved problems between LeetCode and NeetCode.

## Features

- One-click sync from popup.
- LeetCode solved data from GraphQL (`status: AC`).
- NeetCode completed data from `getCompletedProblems` callable API.
- Unique counting with dedupe by normalized title.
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

## Notes

- The extension opens hidden tabs during sync and closes them automatically.
- If NeetCode token cannot be read, sign out/in on `neetcode.io` and retry.
- If LeetCode returns zero unexpectedly, verify you are logged in on `leetcode.com`.
