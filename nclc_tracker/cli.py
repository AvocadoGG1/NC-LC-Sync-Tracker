from __future__ import annotations

import argparse
import json
from pathlib import Path

from dotenv import load_dotenv

from nclc_tracker.config import (
    DEFAULT_NEETCODE_PROFILE_DIR,
    DEFAULT_NEETCODE_STORAGE_STATE,
    DEFAULT_OUTPUT_FILE,
    load_leetcode_auth_from_env,
)
from nclc_tracker.leetcode import LeetCodeClient
from nclc_tracker.matching import build_report
from nclc_tracker.neetcode import NeetCodeScraper


def _print_counts(title: str, entries: dict[str, int], limit: int | None = None) -> None:
    print(f"\n{title}")
    printed = 0
    for name, count in entries.items():
        if limit is not None and printed >= limit:
            break
        print(f"  {name}: {count}")
        printed += 1


def _print_summary(report: dict, top_topics: int) -> None:
    totals = report["totals"]
    print("\nSync Complete")
    print(f"  Total unique solved: {totals['unique_solved']}")
    print(f"  LeetCode solved: {totals['leetcode_solved']}")
    print(f"  NeetCode completed: {totals['neetcode_completed']}")
    print(f"  Both: {totals['both']}")
    print(f"  LeetCode only: {totals['leetcode_only']}")
    print(f"  NeetCode only: {totals['neetcode_only']}")

    breakdowns = report["breakdowns"]
    _print_counts("Source Breakdown", breakdowns["by_source"])
    _print_counts("Difficulty Breakdown", breakdowns["by_difficulty"])
    _print_counts("Top Topic Breakdown", breakdowns["by_topic"], limit=top_topics)

    unmatched = report["sets"]["neetcode_unmatched_titles"]
    print(f"\nNeetCode titles not found in LeetCode catalog: {len(unmatched)}")


def run_sync(args: argparse.Namespace) -> int:
    load_dotenv()

    auth = load_leetcode_auth_from_env()
    lc_client = LeetCodeClient(auth)
    username = lc_client.validate_auth()
    print(f"LeetCode authenticated user: {username}")

    print("Fetching LeetCode solved problems...")
    leetcode_solved = lc_client.fetch_solved_problem_map()
    print(f"  Solved on LeetCode: {len(leetcode_solved)}")

    print("Fetching LeetCode catalog for metadata matching...")
    leetcode_catalog = lc_client.fetch_problem_catalog_map()
    print(f"  Catalog problems loaded: {len(leetcode_catalog)}")

    slug_to_title = {
        str(meta.get("title_slug") or "").strip(): str(meta.get("title") or "").strip()
        for meta in leetcode_catalog.values()
        if meta.get("title_slug") and meta.get("title")
    }
    slug_to_title = {k: v for k, v in slug_to_title.items() if k and v}

    if args.neetcode_export_file:
        print("Loading NeetCode completed problems from local export file...")
        neetcode_completed, unresolved = NeetCodeScraper.load_completed_titles_from_local_export(
            export_file=args.neetcode_export_file,
            leetcode_slug_to_title=slug_to_title,
        )
        print(f"  Loaded from export: {len(neetcode_completed)}")
        if unresolved:
            print(f"  Unresolved NeetCode IDs: {len(unresolved)}")
    else:
        print("Scraping NeetCode completed problems...")
        scraper = NeetCodeScraper(
            storage_state_path=args.storage_state,
            profile_dir=args.profile_dir,
            headless=not args.headful,
            browser_channel=args.browser_channel,
        )
        neetcode_completed = scraper.fetch_completed_titles(
            leetcode_slug_to_title=slug_to_title
        )
    print(f"  Completed on NeetCode: {len(neetcode_completed)}")

    report = build_report(leetcode_solved, leetcode_catalog, neetcode_completed)
    _print_summary(report, top_topics=args.top_topics)

    output_path = Path(args.output).resolve()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nSaved sync report: {output_path}")
    return 0


def run_auth_neetcode(args: argparse.Namespace) -> int:
    NeetCodeScraper.capture_auth_state(
        storage_state_path=args.storage_state,
        browser_channel=args.browser_channel,
        profile_dir=args.profile_dir,
    )
    print(f"NeetCode profile dir: {Path(args.profile_dir).resolve()}")
    print(f"Saved NeetCode auth state: {Path(args.storage_state).resolve()}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="nclc-sync",
        description="Sync completed problems between NeetCode and LeetCode.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    sync_parser = subparsers.add_parser(
        "sync",
        help="Run an on-demand sync and print totals/breakdowns.",
    )
    sync_parser.add_argument(
        "--profile-dir",
        default=DEFAULT_NEETCODE_PROFILE_DIR,
        help="Persistent Playwright user-data dir for NeetCode browser profile.",
    )
    sync_parser.add_argument(
        "--neetcode-export-file",
        default=None,
        help=(
            "Path to JSON exported from NeetCode localStorage key "
            "'completed-problem-list'. If set, Playwright is skipped."
        ),
    )
    sync_parser.add_argument(
        "--storage-state",
        default=DEFAULT_NEETCODE_STORAGE_STATE,
        help="Path to Playwright NeetCode storage-state snapshot JSON.",
    )
    sync_parser.add_argument(
        "--output",
        default=DEFAULT_OUTPUT_FILE,
        help="Output JSON report path.",
    )
    sync_parser.add_argument(
        "--browser-channel",
        default="chrome",
        help="Playwright browser channel (default: chrome).",
    )
    sync_parser.add_argument(
        "--headful",
        action="store_true",
        help="Run NeetCode scraping in headed mode.",
    )
    sync_parser.add_argument(
        "--top-topics",
        type=int,
        default=25,
        help="How many topics to print in CLI output.",
    )
    sync_parser.set_defaults(func=run_sync)

    auth_parser = subparsers.add_parser(
        "auth-neetcode",
        help="Open browser and save NeetCode login state for scraping.",
    )
    auth_parser.add_argument(
        "--profile-dir",
        default=DEFAULT_NEETCODE_PROFILE_DIR,
        help="Persistent Playwright user-data dir for NeetCode browser profile.",
    )
    auth_parser.add_argument(
        "--storage-state",
        default=DEFAULT_NEETCODE_STORAGE_STATE,
        help="Path to save Playwright NeetCode storage-state snapshot JSON.",
    )
    auth_parser.add_argument(
        "--browser-channel",
        default="chrome",
        help="Playwright browser channel (default: chrome).",
    )
    auth_parser.set_defaults(func=run_auth_neetcode)

    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        return int(args.func(args))
    except KeyboardInterrupt:
        print("\nCancelled.")
        return 130
    except Exception as exc:
        print(f"\nError: {exc}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
