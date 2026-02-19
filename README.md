# NC/LC Tracking CLI

CLI tool to sync completed problems between `neetcode.io` and `leetcode.com`.

## What It Does

- Pulls solved LeetCode problems via LeetCode GraphQL API (`status: AC`).
- Scrapes completed NeetCode problems in a real browser session (Playwright).
- Matches by normalized LeetCode problem title.
- Counts duplicate completion across both sites as a single unique problem.
- Prints breakdowns:
  - total unique solved
  - by source (`leetcode_only`, `neetcode_only`, `both`)
  - by difficulty
  - by topic
- Saves a JSON report to disk.

## Setup

1. Install the package:

```bash
pip install -e .
```

2. Copy `.env.example` to `.env` and set LeetCode credentials:

```bash
cp .env.example .env
```

Required:
- `LEETCODE_SESSION`

Optional:
- `LEETCODE_CSRFTOKEN`
- `LEETCODE_COOKIE` (full cookie string; overrides the two vars above)

3. Save NeetCode auth (persistent automation browser profile + storage snapshot):

```bash
nclc-sync auth-neetcode --browser-channel msedge
```

This opens a Playwright-managed Edge profile stored at `.auth/neetcode_profile`.
Log into NeetCode and press Enter in the terminal.
If the CLI says you are still signed out, complete login in the browser window and press Enter again.

## Run Sync (On Demand)

```bash
nclc-sync sync --browser-channel msedge
```

If sync errors with a NeetCode sign-in message, your saved session expired; run `auth-neetcode` again.

Optional flags:
- `--profile-dir .auth/neetcode_profile`
- `--storage-state .auth/neetcode_storage_state.json`
- `--neetcode-export-file .auth/neetcode_completed.json` (skip Playwright entirely)
- `--output data/last_sync.json`
- `--browser-channel chrome` (or `msedge`)
- `--headful`
- `--top-topics 25`

## NeetCode Without Playwright

If Playwright login is flaky, export your solved map directly from your normal browser:

1. Open `https://neetcode.io` while logged in.
2. Open DevTools Console.
3. Run:

```js
copy(localStorage.getItem("completed-problem-list"))
```

4. Paste into `.auth/neetcode_completed.json`
5. Run sync with:

```bash
nclc-sync sync --neetcode-export-file .auth/neetcode_completed.json
```

## Output

- CLI summary with totals + breakdowns.
- JSON report saved to `data/last_sync.json` by default.
