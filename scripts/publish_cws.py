"""Build, upload and submit the extension to the Chrome Web Store (API v2).

Usage:
    python scripts/publish_cws.py build             # only build dist/NC-LC-Sync-Tracker-<version>.zip
    python scripts/publish_cws.py status            # show the store's current status for the item
    python scripts/publish_cws.py upload            # build + upload the zip as a draft
    python scripts/publish_cws.py upload --submit   # build + upload + submit for review

Credentials are read from a JSON file outside the repo (never commit it):
    %USERPROFILE%\\.config\\nc-lc-sync\\cws.json   (override with CWS_CREDENTIALS=<path>)

    {
      "client_id": "...apps.googleusercontent.com",
      "client_secret": "...",
      "refresh_token": "...",
      "publisher_id": "...",
      "item_id": "pdedoigfpdcedlgikgllcnfdpaghdhjo"
    }
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "chrome_extension"
DIST = ROOT / "dist"
DEFAULT_ITEM_ID = "pdedoigfpdcedlgikgllcnfdpaghdhjo"
PACKAGE_FILES = ["manifest.json", "background.js", "popup.html", "popup.css", "popup.js"]

API = "https://chromewebstore.googleapis.com"
TOKEN_URL = "https://oauth2.googleapis.com/token"


def manifest_version() -> str:
    return json.loads((SRC / "manifest.json").read_text(encoding="utf-8"))["version"]


def build() -> Path:
    DIST.mkdir(exist_ok=True)
    out = DIST / f"NC-LC-Sync-Tracker-{manifest_version()}.zip"
    files = PACKAGE_FILES + [f"icons/{p.name}" for p in sorted((SRC / "icons").glob("*.png"))]
    # Write paths with forward slashes; the store can reject backslash paths.
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for rel in files:
            z.write(SRC / rel, rel)
    print(f"Built {out.relative_to(ROOT)} ({len(files)} files)")
    return out


def load_credentials() -> dict:
    default = Path.home() / ".config" / "nc-lc-sync" / "cws.json"
    path = Path(os.environ.get("CWS_CREDENTIALS", default))
    if not path.exists():
        sys.exit(f"Credentials file not found: {path}\nSee the docstring at the top of this script.")
    creds = json.loads(path.read_text(encoding="utf-8"))
    missing = [k for k in ("client_id", "client_secret", "refresh_token", "publisher_id") if not creds.get(k)]
    if missing:
        sys.exit(f"Missing keys in {path}: {', '.join(missing)}")
    creds.setdefault("item_id", DEFAULT_ITEM_ID)
    return creds


def request(method: str, url: str, token: str | None = None, data: bytes | None = None,
            content_type: str | None = None) -> dict:
    req = urllib.request.Request(url, data=data, method=method)
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    if content_type:
        req.add_header("Content-Type", content_type)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            body = resp.read().decode("utf-8")
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {url} failed: HTTP {e.code}\n{e.read().decode('utf-8', 'replace')}")


def access_token(creds: dict) -> str:
    form = urllib.parse.urlencode({
        "client_id": creds["client_id"],
        "client_secret": creds["client_secret"],
        "refresh_token": creds["refresh_token"],
        "grant_type": "refresh_token",
    }).encode()
    return request("POST", TOKEN_URL, data=form, content_type="application/x-www-form-urlencoded")["access_token"]


def item_path(creds: dict) -> str:
    return f"publishers/{creds['publisher_id']}/items/{creds['item_id']}"


def fetch_status(creds: dict, token: str) -> dict:
    return request("GET", f"{API}/v2/{item_path(creds)}:fetchStatus", token)


def upload(creds: dict, token: str, zip_path: Path) -> None:
    print(f"Uploading {zip_path.name} ...")
    result = request("POST", f"{API}/upload/v2/{item_path(creds)}:upload", token,
                     data=zip_path.read_bytes(), content_type="application/zip")
    state = result.get("uploadState")
    print(f"Upload state: {state}")
    for _ in range(30):
        if state not in ("IN_PROGRESS", "UPLOAD_IN_PROGRESS"):
            break
        time.sleep(5)
        state = fetch_status(creds, token).get("lastAsyncUploadState")
        print(f"Upload state: {state}")
    if state != "SUCCEEDED":
        sys.exit(f"Upload did not succeed (state: {state}). Full response:\n{json.dumps(result, indent=2)}")
    print(f"Uploaded version {result.get('crxVersion') or manifest_version()} as a draft.")


def submit(creds: dict, token: str) -> None:
    result = request("POST", f"{API}/v2/{item_path(creds)}:publish", token,
                     data=b"{}", content_type="application/json")
    print("Submitted for review:")
    print(json.dumps(result, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["build", "status", "upload"])
    parser.add_argument("--submit", action="store_true", help="after uploading, submit for review")
    args = parser.parse_args()

    if args.command == "build":
        build()
        return

    creds = load_credentials()
    token = access_token(creds)

    if args.command == "status":
        print(json.dumps(fetch_status(creds, token), indent=2))
        return

    upload(creds, token, build())
    if args.submit:
        submit(creds, token)
    else:
        print("Not submitted. Re-run with --submit, or submit in the Developer Dashboard.")


if __name__ == "__main__":
    main()
