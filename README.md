<a id="readme-top"></a>

<div align="center">

<img src="chrome_extension/icons/icon128.png" alt="NC LC Sync Tracker icon" width="96">

# NC LC Sync Tracker

A Chrome extension that counts the unique problems you've solved across LeetCode and NeetCode.

[**Install from the Chrome Web Store**](https://chromewebstore.google.com/detail/nc-lc-sync-tracker/pdedoigfpdcedlgikgllcnfdpaghdhjo) · [Usage](#usage) · [Changelog](CHANGELOG.md) · [Report a bug](https://github.com/AvocadoGG1/NC-LC-Sync-Tracker/issues/new)

<img src="docs/screenshot.png" alt="The extension popup after a sync, with sample totals" width="380">

<sub>Sample numbers</sub>

</div>

<details>
<summary>Table of contents</summary>

1. [About the project](#about-the-project)
2. [Built with](#built-with)
3. [Getting started](#getting-started)
4. [Usage](#usage)
5. [Permissions](#permissions)
6. [Development](#development)
7. [Contributing](#contributing)
8. [Support](#support)
9. [Contact](#contact)
10. [Acknowledgments](#acknowledgments)

</details>

## About the project

If you practice on both LeetCode and NeetCode, the same problem can count twice. This extension reads your solved problems from both sites, matches the duplicates and shows one real total.

- Syncs both sites with one click
- Matches duplicate problems by title
- Shows your unique total, each site's total and the overlap
- Lets you match a problem by hand when it can't be matched automatically
- Saves your last sync in the browser

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Built with

[![JavaScript][js-badge]][js-url]
[![Chrome Extension][chrome-badge]][chrome-url]
[![HTML5][html-badge]][html-url]
[![CSS][css-badge]][css-url]

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Getting started

### Install from the store

[Add NC LC Sync Tracker to Chrome](https://chromewebstore.google.com/detail/nc-lc-sync-tracker/pdedoigfpdcedlgikgllcnfdpaghdhjo).

### Install from source

1. Get the code:
   ```sh
   git clone https://github.com/AvocadoGG1/NC-LC-Sync-Tracker.git
   ```
2. Open `chrome://extensions` (or `edge://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the `chrome_extension` folder.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Usage

1. Sign in to both [LeetCode](https://leetcode.com) and [NeetCode](https://neetcode.io).
2. Click the extension icon, then **Run Sync**.
3. If any problems couldn't be matched, choose their LeetCode titles and save — totals update right away without a new sync.

The extension tells you when you open it if you're signed out of either site. It reads LeetCode directly and caches its problem catalog for 24 hours. For NeetCode it uses a tab you have open, or briefly opens a small background tab and closes it automatically.

After a sync you can also:

- See your Easy, Medium and Hard counts, and search the problems solved on both sites or just one.
- Export your solved problems as CSV or JSON.
- Under **Settings**, turn the count on the toolbar icon on or off, sync automatically, and back up or restore your manual mappings.

**Something not working?**

- If you're not signed in to a site, the popup says which one and links to it. Sign in, then run sync again.
- If NeetCode still won't sync, sign out of neetcode.io, sign back in and try again.
- Click **Copy Debug Report** and include it when you [open an issue](https://github.com/AvocadoGG1/NC-LC-Sync-Tracker/issues).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Permissions

| Permission | Why it's needed |
| --- | --- |
| `leetcode.com` and `neetcode.io` | To read your solved problems using the accounts you're signed in to |
| `tabs` and `scripting` | To reuse open tabs or open a temporary background tab when needed to read your progress |
| `storage` | To save your last sync, settings and manual matches in the browser |
| `alarms` | To run automatic syncs, if you turn them on |
| `cookies` | To see instantly whether you're signed in to LeetCode. It only checks that the login cookie exists |

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Development

| Path | Contents |
| --- | --- |
| `chrome_extension/background.js` | Sync and matching |
| `chrome_extension/popup.*` | The popup |
| `tests/` | Automated tests |
| `scripts/publish_cws.py` | Chrome Web Store publishing |

Run the tests with [Node.js](https://nodejs.org/):

```sh
node --test
```

### Publishing a release

1. Bump `version` in `chrome_extension/manifest.json` and describe the changes in `CHANGELOG.md`.
2. Commit and push to `main`, and wait for CI to pass.
3. Build the zip and create the GitHub release, which also creates the tag. Replace `X.Y.Z` with the version, and put that version's changelog section in `notes.md` (don't commit it):
   ```sh
   python scripts/publish_cws.py build
   gh release create vX.Y.Z dist/NC-LC-Sync-Tracker-X.Y.Z.zip --target main --title "vX.Y.Z" --notes-file notes.md
   ```
4. For the Chrome Web Store, build the zip, upload it and submit it for review:
   ```sh
   python scripts/publish_cws.py upload --submit
   ```

The script reads Chrome Web Store API credentials from `~/.config/nc-lc-sync/cws.json`, which lives outside the repo. The top of `scripts/publish_cws.py` explains the file's format.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contributing

1. Create a branch: `git checkout -b feature/your-change`
2. Commit your change: `git commit -m "Describe your change"`
3. Push it: `git push origin feature/your-change`
4. Open a pull request into `main`

Found a bug or have an idea? [Open an issue](https://github.com/AvocadoGG1/NC-LC-Sync-Tracker/issues).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Support

If this helps you, you can [support me on Ko-fi](https://ko-fi.com/andrewgarleo).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contact

Andrew Garcia Leopold - [@AvocadoGG1](https://github.com/AvocadoGG1) - [andrewleopold.com](https://andrewleopold.com)

Project link: [github.com/AvocadoGG1/NC-LC-Sync-Tracker](https://github.com/AvocadoGG1/NC-LC-Sync-Tracker)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Acknowledgments

- [Best-README-Template](https://github.com/othneildrew/Best-README-Template)
- [Shields.io](https://shields.io)

LeetCode and NeetCode are trademarks of their owners. This project isn't affiliated with either one.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- Badge images and links -->
[js-badge]: https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black
[js-url]: https://developer.mozilla.org/en-US/docs/Web/JavaScript
[chrome-badge]: https://img.shields.io/badge/Chrome_Extension-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white
[chrome-url]: https://developer.chrome.com/docs/extensions
[html-badge]: https://img.shields.io/badge/HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white
[html-url]: https://developer.mozilla.org/en-US/docs/Web/HTML
[css-badge]: https://img.shields.io/badge/CSS-663399?style=for-the-badge&logo=css&logoColor=white
[css-url]: https://developer.mozilla.org/en-US/docs/Web/CSS
