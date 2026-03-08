# Chrome Web Store Submission Checklist

## Before Packaging

- Reload the unpacked extension.
- Run at least one successful sync while signed in to both LeetCode and NeetCode.
- Confirm the popup shows totals, diagnostics, and any saved manual mappings correctly.
- Confirm the background service worker has no runtime errors in `chrome://extensions`.
- Confirm `manifest.json` version is the version you want to publish.

## Store Listing Assets

- 128x128 extension icon
- Small tile, large tile, and marquee promotional images if you want them
- At least one screenshot of the popup
- Short description
- Detailed description
- Category selection
- Support email: `andrewleopold1@gmail.com`
- Privacy policy URL based on `PRIVACY_POLICY.md`

## Listing Notes To Be Ready To Answer

- Why the extension needs `storage`: saves sync state, diagnostics, and manual mappings
- Why the extension needs `tabs` and `scripting`: opens background tabs to read LeetCode and NeetCode data and run page-context fetch logic
- Why host permissions are limited to LeetCode and NeetCode

## Packaging

- Zip the contents of `chrome_extension/`, not the parent project folder
- Upload the zip in the Chrome Web Store dashboard
- Review the permission warnings shown by the dashboard before submitting
- Prefer the latest package artifact in `dist/`