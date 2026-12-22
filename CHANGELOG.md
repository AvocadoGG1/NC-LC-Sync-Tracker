# Changelog

What changed in each version of NC LC Sync Tracker, newest first.

## [0.2.0] - 2026-12-22

### Added

- **Solved problems list:** browse and search the problems you solved on both sites, only on LeetCode or only on NeetCode.
- **Problem links:** click a problem to open it on LeetCode, or on NeetCode from the **NC only** tab. Run a sync once after updating to turn the links on.
- **Difficulty counts:** see how many Easy, Medium and Hard problems you've solved.
- **Export:** save your solved problems as CSV or JSON.
- **Automatic sync:** sync every hour, every 6 hours or every day. Off by default.
- **Toolbar count:** your unique total shows on the extension icon. You can turn it off in Settings.
- **Mapping backup:** back up and restore your manual mappings.
- **Sign-in notice:** the popup tells you when you're signed out of a site and links to it.
- The popup shows the extension's version.

### Changed

- Diagnostics is now collapsible, and Details moved inside it.
- An out-of-date LeetCode problem catalog is refreshed after a sync, so you no longer wait for it.
- The extension no longer keeps a copy of your NeetCode login token between syncs.
- New `alarms` permission, used for automatic sync.
- New `cookies` permission, used to check whether you're signed in to LeetCode.

## [0.1.4] - 2026-12-19

### Changed

- Syncs are faster: both sites are read at the same time, and LeetCode's problem catalog is cached for 24 hours.
- Editing a manual mapping updates your totals right away, without a new sync.

### Fixed

- Being signed out of LeetCode no longer replaces your totals with zero.
- Reopening the popup during a sync shows that sync's progress.
- Background tabs left over from an interrupted sync are closed.

## [0.1.3] - 2026-11-27

### Added

- Ko-fi support link in the popup.

[0.2.0]: https://github.com/AvocadoGG1/NC-LC-Sync-Tracker/releases/tag/v0.2.0
[0.1.4]: https://github.com/AvocadoGG1/NC-LC-Sync-Tracker/commit/9f1f360
[0.1.3]: https://github.com/AvocadoGG1/NC-LC-Sync-Tracker/commit/6b24c75
