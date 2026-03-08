# Chrome Web Store Listing Copy

## Name

NC LC Sync Tracker

## Short Description

Sync solved problems across LeetCode and NeetCode with unique counting and manual title matching.

## Detailed Description

NC LC Sync Tracker helps you compare your progress across LeetCode and NeetCode in one place.

The extension:

- reads your solved LeetCode problems from LeetCode GraphQL
- reads your completed NeetCode problems from NeetCode's callable API
- matches problems by normalized title to avoid double-counting
- shows your unique solved total across both platforms
- lets you save manual mappings when a NeetCode ref does not match automatically
- keeps a local sync report with diagnostics for raw refs, matched refs, unresolved refs, and last sync health

All sync data is processed in your browser and stored only in extension local storage.

## Single Purpose

This extension has a single purpose: help users sync and compare their own solved problem progress across LeetCode and NeetCode.

## Category Suggestion

Developer Tools

## Permission Justifications

### storage

Used to save the latest sync result, manual mappings for unresolved NeetCode refs, and sync health metadata locally in the browser.

### tabs

Used to open background tabs for LeetCode and NeetCode during sync so the extension can access the signed-in session context needed to read the user's own data.

### scripting

Used to run page-context scripts in LeetCode and NeetCode tabs so the extension can call the sites' own APIs from the signed-in browser session.

### Host Permissions

- https://leetcode.com/*
- https://neetcode.io/*

These are required so the extension can access only the two sites it syncs data from.

## Privacy Disclosure Notes

- User data is read only to sync solved/completed problems across LeetCode and NeetCode.
- Data is processed locally in the browser.
- Data is not sold.
- Data is not used for advertising.
- Data is not sent to developer-controlled servers.

## Reviewer Notes

Reviewer steps:

1. Sign in to https://leetcode.com in a normal browser tab.
2. Sign in to https://neetcode.io in a normal browser tab.
3. Open the extension popup.
4. Click Run Sync.
5. Verify the popup shows totals and diagnostics.
6. If unresolved NeetCode refs appear, verify the manual mapping UI is available.

No external account, API key, or paid subscription is required beyond the user's own LeetCode and NeetCode sign-in sessions.

## Support Contact

andrewleopold1@gmail.com