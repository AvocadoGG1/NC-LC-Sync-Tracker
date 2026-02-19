from __future__ import annotations

import re
from collections import Counter
from datetime import datetime, timezone
from typing import Any, Iterable

TITLE_NORMALIZE_RE = re.compile(r"[^a-z0-9]+")


def normalize_title(title: str) -> str:
    normalized = TITLE_NORMALIZE_RE.sub(" ", title.lower()).strip()
    return normalized


def build_report(
    leetcode_solved: dict[str, dict[str, Any]],
    leetcode_catalog: dict[str, dict[str, Any]],
    neetcode_completed_titles: Iterable[str],
) -> dict[str, Any]:
    neetcode_index: dict[str, str] = {}
    for title in neetcode_completed_titles:
        key = normalize_title(title)
        if not key:
            continue
        neetcode_index.setdefault(key, title)

    lc_keys = set(leetcode_solved.keys())
    nc_keys = set(neetcode_index.keys())
    union_keys = lc_keys | nc_keys

    both_keys = lc_keys & nc_keys
    lc_only_keys = lc_keys - nc_keys
    nc_only_keys = nc_keys - lc_keys

    difficulty_counts: Counter[str] = Counter()
    topic_counts: Counter[str] = Counter()

    for key in union_keys:
        metadata = leetcode_solved.get(key) or leetcode_catalog.get(key) or {}
        difficulty = str(metadata.get("difficulty") or "Unknown")
        difficulty_counts[difficulty] += 1

        topics = metadata.get("topics") or []
        if topics:
            for topic in topics:
                topic_name = str(topic).strip()
                if topic_name:
                    topic_counts[topic_name] += 1
        else:
            topic_counts["Unknown"] += 1

    def display_title(problem_key: str) -> str:
        if problem_key in leetcode_solved:
            return str(leetcode_solved[problem_key].get("title") or problem_key)
        if problem_key in leetcode_catalog:
            return str(leetcode_catalog[problem_key].get("title") or problem_key)
        return neetcode_index.get(problem_key, problem_key)

    neetcode_unmatched_titles = sorted(
        display_title(key) for key in nc_keys if key not in leetcode_catalog
    )

    generated_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    return {
        "generated_at": generated_at,
        "totals": {
            "unique_solved": len(union_keys),
            "leetcode_solved": len(lc_keys),
            "neetcode_completed": len(nc_keys),
            "both": len(both_keys),
            "leetcode_only": len(lc_only_keys),
            "neetcode_only": len(nc_only_keys),
        },
        "breakdowns": {
            "by_source": {
                "both": len(both_keys),
                "leetcode_only": len(lc_only_keys),
                "neetcode_only": len(nc_only_keys),
            },
            "by_difficulty": dict(
                sorted(difficulty_counts.items(), key=lambda item: (-item[1], item[0]))
            ),
            "by_topic": dict(sorted(topic_counts.items(), key=lambda item: (-item[1], item[0]))),
        },
        "sets": {
            "both": sorted(display_title(key) for key in both_keys),
            "leetcode_only": sorted(display_title(key) for key in lc_only_keys),
            "neetcode_only": sorted(display_title(key) for key in nc_only_keys),
            "neetcode_unmatched_titles": neetcode_unmatched_titles,
        },
    }

