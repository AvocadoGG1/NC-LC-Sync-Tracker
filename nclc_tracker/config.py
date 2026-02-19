from __future__ import annotations

import os
from dataclasses import dataclass

DEFAULT_NEETCODE_STORAGE_STATE = ".auth/neetcode_storage_state.json"
DEFAULT_NEETCODE_PROFILE_DIR = ".auth/neetcode_profile"
DEFAULT_OUTPUT_FILE = "data/last_sync.json"
LEETCODE_GRAPHQL_URL = "https://leetcode.com/graphql/"


@dataclass(frozen=True)
class LeetCodeAuth:
    session: str
    csrftoken: str | None
    cookie_header: str


def _extract_cookie_value(cookie_header: str, name: str) -> str | None:
    for part in cookie_header.split(";"):
        if "=" not in part:
            continue
        key, value = part.split("=", 1)
        if key.strip() == name:
            return value.strip()
    return None


def load_leetcode_auth_from_env() -> LeetCodeAuth:
    cookie_header = os.getenv("LEETCODE_COOKIE", "").strip()
    if cookie_header:
        session = _extract_cookie_value(cookie_header, "LEETCODE_SESSION")
        csrftoken = _extract_cookie_value(cookie_header, "csrftoken")
        if not session:
            raise ValueError(
                "LEETCODE_COOKIE is set but does not contain LEETCODE_SESSION."
            )
        return LeetCodeAuth(session=session, csrftoken=csrftoken, cookie_header=cookie_header)

    session = os.getenv("LEETCODE_SESSION", "").strip()
    csrftoken = os.getenv("LEETCODE_CSRFTOKEN", "").strip() or None
    if not session:
        raise ValueError(
            "Missing LeetCode auth. Set LEETCODE_SESSION or LEETCODE_COOKIE in .env."
        )

    cookie_parts = [f"LEETCODE_SESSION={session}"]
    if csrftoken:
        cookie_parts.append(f"csrftoken={csrftoken}")
    cookie_header = "; ".join(cookie_parts)
    return LeetCodeAuth(session=session, csrftoken=csrftoken, cookie_header=cookie_header)
