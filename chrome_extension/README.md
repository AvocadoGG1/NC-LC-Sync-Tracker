# NC LC Sync Chrome Extension

Chrome extension (Manifest V3) for syncing solved problems between LeetCode and NeetCode. See the [root README](../README.md) for features, installation, and usage.

## Verification Checklist

After reloading the extension:

1. Run **Run Sync** and confirm the totals populate.
2. Confirm the diagnostics section shows:
   - last sync health
   - NeetCode raw refs/matched/unresolved line
3. If unresolved refs appear, save a manual mapping, verify the totals update immediately without a new sync, and confirm the mapping now appears under **Saved Mappings** where it can also be removed later.

## Notes

- LeetCode is read directly. NeetCode keeps its login in the page, so sync uses a NeetCode tab you have open or briefly opens a tiny background page and closes it.
- Opening the popup checks whether you are signed in to both sites, and reuses that check for up to 30 seconds if you sync right away.
- The LeetCode problem catalog is cached for 24 hours and refreshed early when an unknown NeetCode problem appears.
- If NeetCode token cannot be read, sign out/in on `neetcode.io` and retry.
- If sync says you are signed out of LeetCode, sign in on `leetcode.com` and retry.
