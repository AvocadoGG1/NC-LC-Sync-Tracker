from __future__ import annotations

import json
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import Page, sync_playwright

TOPIC_BUTTON_SELECTOR = "button.flex-container-row.accordion.button.is-fullwidth"
PROBLEM_ROW_SELECTOR = "tr"
NEETCODE_API_BASE = "https://neetcode.io/api"
NEETCODE_PROBLEM_LIST_FILTERS = (
    "allNC",
    "coreSkills",
    "neetcode150",
    "neetcode250",
    "blind75",
    "systemDesign",
    "companyTagged",
)


class NeetCodeScraper:
    def __init__(
        self,
        storage_state_path: str | Path,
        profile_dir: str | Path | None = None,
        headless: bool = True,
        browser_channel: str = "chrome",
        timeout_ms: int = 90000,
    ) -> None:
        self.storage_state_path = Path(storage_state_path)
        self.profile_dir = Path(profile_dir) if profile_dir else None
        self.headless = headless
        self.browser_channel = browser_channel
        self.timeout_ms = timeout_ms

    @staticmethod
    def load_completed_titles_from_local_export(
        export_file: str | Path,
        leetcode_slug_to_title: dict[str, str] | None = None,
    ) -> tuple[set[str], set[str]]:
        """
        Parse NeetCode's localStorage export ('completed-problem-list') and map IDs to titles.
        Returns (titles, unresolved_problem_ids).
        """
        export_path = Path(export_file)
        if not export_path.exists():
            raise FileNotFoundError(f"NeetCode export file not found: {export_path}")

        raw = json.loads(export_path.read_text(encoding="utf-8"))
        completed_ids = NeetCodeScraper._extract_completed_ids(raw)
        if not completed_ids:
            return set(), set()

        return NeetCodeScraper._map_problem_ids_to_titles(
            completed_ids=completed_ids,
            leetcode_slug_to_title=leetcode_slug_to_title,
        )

    @staticmethod
    def _map_problem_ids_to_titles(
        completed_ids: set[str],
        leetcode_slug_to_title: dict[str, str] | None = None,
    ) -> tuple[set[str], set[str]]:
        id_to_name = NeetCodeScraper._fetch_public_problem_name_map()
        slug_map = leetcode_slug_to_title or {}
        titles: set[str] = set()
        unresolved: set[str] = set()
        for problem_id in completed_ids:
            mapped_title = None
            for key in NeetCodeScraper._candidate_problem_keys(problem_id):
                mapped_title = id_to_name.get(key) or slug_map.get(key) or slug_map.get(key.lower())
                if mapped_title:
                    break
            if mapped_title:
                titles.add(mapped_title)
            else:
                unresolved.add(problem_id)
        return titles, unresolved

    @staticmethod
    def _candidate_problem_keys(problem_ref: str) -> list[str]:
        ref = (problem_ref or "").strip()
        if not ref:
            return []

        keys = [ref]
        parsed = urlparse(ref)
        if parsed.scheme and parsed.netloc:
            path_parts = [part for part in parsed.path.split("/") if part]
            if "problems" in path_parts:
                idx = path_parts.index("problems")
                if idx + 1 < len(path_parts):
                    keys.append(path_parts[idx + 1])
            elif path_parts:
                keys.append(path_parts[-1])

        deduped: list[str] = []
        seen: set[str] = set()
        for key in keys:
            if key not in seen:
                seen.add(key)
                deduped.append(key)
        return deduped

    @staticmethod
    def _extract_completed_ids(raw: Any) -> set[str]:
        if not isinstance(raw, (dict, list)):
            raise ValueError("NeetCode export JSON must be a dict or list.")

        # Some exports/responses wrap content under a top-level "data".
        node = raw.get("data") if isinstance(raw, dict) and "data" in raw else raw
        ids: set[str] = set()

        def collect(value: Any) -> None:
            if isinstance(value, str):
                ref = value.strip()
                if ref:
                    ids.add(ref)
                return

            if isinstance(value, list):
                for item in value:
                    collect(item)
                return

            if isinstance(value, dict):
                # Boolean-map shape:
                # {"two-sum": true, "valid-anagram": false}
                if value and all(isinstance(v, (bool, int, float)) for v in value.values()):
                    for key, flag in value.items():
                        if isinstance(key, str) and key.strip() and bool(flag):
                            ids.add(key.strip())
                    return
                for nested in value.values():
                    collect(nested)

        collect(node)
        return ids

    @staticmethod
    def _fetch_public_problem_name_map() -> dict[str, str]:
        session = requests.Session()
        session.headers.update(
            {
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
                ),
                "Content-Type": "application/json",
            }
        )

        id_to_name: dict[str, str] = {}
        for filter_name in NEETCODE_PROBLEM_LIST_FILTERS:
            payload = {"data": {"filter": filter_name}}
            response = session.post(
                f"{NEETCODE_API_BASE}/getProblemListFunctionHttp",
                json=payload,
                timeout=30,
            )
            response.raise_for_status()
            data = (response.json() or {}).get("data") or {}
            if not isinstance(data, dict):
                continue

            for problem_id, meta in data.items():
                if not isinstance(problem_id, str) or not problem_id.strip():
                    continue
                if not isinstance(meta, dict):
                    continue
                name = str(meta.get("name") or "").strip()
                if name:
                    id_to_name[problem_id] = name
        return id_to_name

    @staticmethod
    def capture_auth_state(
        storage_state_path: str | Path,
        browser_channel: str = "chrome",
        profile_dir: str | Path | None = None,
    ) -> None:
        path = Path(storage_state_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        profile = Path(profile_dir) if profile_dir else None
        if profile:
            profile.mkdir(parents=True, exist_ok=True)

        with sync_playwright() as p:
            browser = None
            if profile:
                try:
                    context = p.chromium.launch_persistent_context(
                        user_data_dir=str(profile),
                        channel=browser_channel,
                        headless=False,
                    )
                except PlaywrightError:
                    context = p.chromium.launch_persistent_context(
                        user_data_dir=str(profile),
                        headless=False,
                    )
            else:
                try:
                    browser = p.chromium.launch(channel=browser_channel, headless=False)
                except PlaywrightError:
                    browser = p.chromium.launch(headless=False)
                context = browser.new_context()
            page = context.new_page()
            page.goto("https://neetcode.io/sign-in", wait_until="domcontentloaded", timeout=120000)
            print("Log in on the opened browser window.")
            print("After login completes and profile is accessible, press Enter here.")
            while True:
                input()
                if NeetCodeScraper._is_signed_in(page):
                    break
                print("Still signed out in Playwright session.")
                print("Finish login in the browser window, then press Enter to re-check.")
            context.storage_state(path=str(path))
            context.close()
            if browser:
                browser.close()

    def fetch_completed_titles(
        self,
        leetcode_slug_to_title: dict[str, str] | None = None,
    ) -> set[str]:
        with sync_playwright() as p:
            browser = None
            if self.profile_dir:
                self.profile_dir.mkdir(parents=True, exist_ok=True)
                context = self._launch_persistent_context(p)
            else:
                browser = self._launch_browser(p)
                context_kwargs = {}
                if self.storage_state_path.exists():
                    context_kwargs["storage_state"] = str(self.storage_state_path)
                context = browser.new_context(**context_kwargs)
            page = context.new_page()
            if not self._is_signed_in(page):
                path_hint = str(self.storage_state_path).replace("\\", "/")
                profile_hint = (
                    str(self.profile_dir).replace("\\", "/") if self.profile_dir else None
                )
                context.close()
                if browser:
                    browser.close()
                hint = (
                    f"nclc-sync auth-neetcode --profile-dir {profile_hint}"
                    if profile_hint
                    else f"nclc-sync auth-neetcode --storage-state {path_hint}"
                )
                raise RuntimeError(
                    "NeetCode session is not signed in. Run "
                    f"`{hint}` and complete login first."
                )

            completed_titles, api_observed = self._fetch_completed_titles_from_profile_api(
                page,
                leetcode_slug_to_title=leetcode_slug_to_title,
            )
            if not api_observed:
                # Fallback for unexpected site/API changes.
                completed_titles.update(self._scrape_all_nc_solved_status(page))
                if not completed_titles:
                    completed_titles.update(self._scrape_core_skills(page))
                    completed_titles.update(self._scrape_all_nc(page))

            self.storage_state_path.parent.mkdir(parents=True, exist_ok=True)
            context.storage_state(path=str(self.storage_state_path))
            context.close()
            if browser:
                browser.close()
            return completed_titles

    def _fetch_completed_titles_from_profile_api(
        self,
        page: Page,
        leetcode_slug_to_title: dict[str, str] | None = None,
    ) -> tuple[set[str], bool]:
        completed_payload: Any = None
        user_info_payload: dict[str, Any] | None = None
        leaderboard_payload: dict[str, Any] | None = None
        seen_completed_api = False

        def on_response(resp):
            nonlocal completed_payload, seen_completed_api, user_info_payload, leaderboard_payload
            if "neetcode.io/api/callableFunctionHttp" not in resp.url:
                return
            post_data = resp.request.post_data or ""
            try:
                data = resp.json()
            except Exception:
                return
            payload = data.get("data")
            if '"functionId":"getCompletedProblems"' in post_data:
                completed_payload = payload
                seen_completed_api = True
            elif '"functionId":"getUserInfo"' in post_data and isinstance(payload, dict):
                user_info_payload = payload
            elif '"functionId":"getLeaderboardData"' in post_data and isinstance(payload, dict):
                leaderboard_payload = payload

        page.on("response", on_response)
        self._goto_with_retry(page, "https://neetcode.io/profile")
        page.wait_for_timeout(5500)

        if not seen_completed_api:
            self._goto_with_retry(page, "https://neetcode.io/practice/practice/allNC?status=Solved")
            page.wait_for_timeout(4500)

        page.remove_listener("response", on_response)

        if user_info_payload and user_info_payload.get("email"):
            print(
                "NeetCode profile:",
                f"{user_info_payload.get('email')}",
            )
        if leaderboard_payload is not None:
            print(
                "NeetCode leaderboard solved count:",
                leaderboard_payload.get("userSolvedCount"),
            )

        if not seen_completed_api:
            return set(), False

        completed_ids = self._extract_completed_ids(completed_payload or {})
        print("NeetCode completed-problems API count:", len(completed_ids))
        titles, _ = self._map_problem_ids_to_titles(
            completed_ids=completed_ids,
            leetcode_slug_to_title=leetcode_slug_to_title,
        )
        return titles, True

    @staticmethod
    def _is_signed_in(page: Page) -> bool:
        try:
            page.goto("https://neetcode.io/profile", wait_until="domcontentloaded", timeout=90000)
            page.wait_for_timeout(1500)
        except PlaywrightError:
            return False

        # Signed-out sessions are redirected to "/" and show a prominent Sign in action.
        if "/profile" not in page.url:
            return False
        sign_in_links = page.locator("a,button").filter(has_text="Sign in").count()
        return sign_in_links == 0

    def _launch_browser(self, playwright_instance):
        try:
            return playwright_instance.chromium.launch(
                channel=self.browser_channel,
                headless=self.headless,
            )
        except PlaywrightError:
            # Fallback if the requested channel is unavailable.
            return playwright_instance.chromium.launch(headless=self.headless)

    def _launch_persistent_context(self, playwright_instance):
        if not self.profile_dir:
            raise ValueError("profile_dir is required for persistent context launch.")
        try:
            return playwright_instance.chromium.launch_persistent_context(
                user_data_dir=str(self.profile_dir),
                channel=self.browser_channel,
                headless=self.headless,
            )
        except PlaywrightError:
            return playwright_instance.chromium.launch_persistent_context(
                user_data_dir=str(self.profile_dir),
                headless=self.headless,
            )

    def _goto_with_retry(self, page: Page, url: str, max_attempts: int = 5) -> None:
        last_error: Exception | None = None
        for attempt in range(1, max_attempts + 1):
            try:
                page.goto(url, wait_until="domcontentloaded", timeout=self.timeout_ms)
                page.wait_for_timeout(2500)
                return
            except PlaywrightError as exc:
                last_error = exc
                if attempt == max_attempts:
                    break
                time.sleep(1.2 * attempt)
        raise RuntimeError(f"Failed to open {url}: {last_error}") from last_error

    def _scrape_core_skills(self, page: Page) -> set[str]:
        self._goto_with_retry(page, "https://neetcode.io/practice/practice/coreSkills")
        return self._extract_checked_titles_from_visible_table(page)

    def _scrape_all_nc_solved_status(self, page: Page) -> set[str]:
        self._goto_with_retry(page, "https://neetcode.io/practice/practice/allNC?status=Solved")
        completed: set[str] = set()

        topics = self._extract_topic_status(page)
        if not topics:
            return self._extract_problem_titles_from_visible_table(page)

        # For each topic with solved count > 0, click and read solved rows.
        for topic in topics:
            if topic["solved"] <= 0:
                continue
            locator = page.locator(TOPIC_BUTTON_SELECTOR).nth(topic["index"])
            try:
                locator.click(timeout=5000, force=True)
                page.wait_for_timeout(1200)
            except PlaywrightError:
                continue
            completed.update(self._extract_problem_titles_from_visible_table(page))

        return completed

    def _scrape_all_nc(self, page: Page) -> set[str]:
        self._goto_with_retry(page, "https://neetcode.io/practice/practice/allNC")
        completed: set[str] = set()

        topics = self._extract_topic_status(page)
        if not topics:
            return self._extract_checked_titles_from_visible_table(page)

        for topic in topics:
            if topic["solved"] <= 0:
                continue
            locator = page.locator(TOPIC_BUTTON_SELECTOR).nth(topic["index"])
            try:
                locator.click(timeout=5000, force=True)
                page.wait_for_timeout(1200)
            except PlaywrightError:
                continue
            completed.update(self._extract_checked_titles_from_visible_table(page))
        return completed

    def _extract_topic_status(self, page: Page) -> list[dict[str, int]]:
        raw_topics = page.eval_on_selector_all(
            TOPIC_BUTTON_SELECTOR,
            """
            (elements) => elements.map((el, index) => {
              const text = (el.textContent || "").replace(/\\s+/g, " ").trim();
              return { index, text };
            })
            """,
        )
        topics: list[dict[str, int]] = []
        for raw in raw_topics:
            text = str(raw.get("text") or "")
            match = re.search(r"(\\d+)\\s*/\\s*(\\d+)", text)
            solved = int(match.group(1)) if match else 0
            topics.append({"index": int(raw.get("index") or 0), "solved": solved})
        return topics

    def _extract_checked_titles_from_visible_table(self, page: Page) -> set[str]:
        rows = page.eval_on_selector_all(
            PROBLEM_ROW_SELECTOR,
            """
            (elements) => elements.map((row) => {
              const link = row.querySelector('a[href*="/problems/"]');
              const checkbox = row.querySelector('input[type="checkbox"]');
              if (!link || !checkbox) return null;
              return {
                title: (link.textContent || "").trim(),
                checked: checkbox.checked
              };
            }).filter(Boolean)
            """,
        )

        out: set[str] = set()
        for row in rows:
            if not row.get("checked"):
                continue
            title = str(row.get("title") or "").strip()
            if title:
                out.add(title)
        return out

    def _extract_problem_titles_from_visible_table(self, page: Page) -> set[str]:
        rows = page.eval_on_selector_all(
            PROBLEM_ROW_SELECTOR,
            """
            (elements) => elements.map((row) => {
              const link = row.querySelector('a[href*="/problems/"]');
              if (!link) return null;
              return (link.textContent || "").trim();
            }).filter(Boolean)
            """,
        )
        return {str(title).strip() for title in rows if str(title).strip()}
