from __future__ import annotations

import time
from typing import Any

import requests

from nclc_tracker.config import LEETCODE_GRAPHQL_URL, LeetCodeAuth
from nclc_tracker.matching import normalize_title

USER_STATUS_QUERY = """
query globalData {
  userStatus {
    isSignedIn
    username
  }
}
"""

QUESTION_LIST_QUERY = """
query problemsetQuestionList(
  $categorySlug: String,
  $skip: Int,
  $limit: Int,
  $filters: QuestionListFilterInput
) {
  problemsetQuestionList: questionList(
    categorySlug: $categorySlug
    skip: $skip
    limit: $limit
    filters: $filters
  ) {
    total: totalNum
    questions: data {
      title
      titleSlug
      difficulty
      topicTags {
        name
      }
    }
  }
}
"""


class LeetCodeClient:
    def __init__(
        self,
        auth: LeetCodeAuth,
        timeout_seconds: int = 30,
        max_retries: int = 5,
    ) -> None:
        self.timeout_seconds = timeout_seconds
        self.max_retries = max_retries
        self.session = requests.Session()
        self.session.headers.update(
            {
                "Content-Type": "application/json",
                "Referer": "https://leetcode.com/problemset/",
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
                ),
            }
        )
        self._load_cookies(auth)

    def _load_cookies(self, auth: LeetCodeAuth) -> None:
        for part in auth.cookie_header.split(";"):
            if "=" not in part:
                continue
            key, value = part.split("=", 1)
            key = key.strip()
            value = value.strip()
            if not key:
                continue
            self.session.cookies.set(key, value, domain="leetcode.com")
        if auth.csrftoken:
            self.session.headers["x-csrftoken"] = auth.csrftoken

    def _graphql(self, query: str, variables: dict[str, Any] | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"query": query}
        if variables is not None:
            payload["variables"] = variables

        last_error: Exception | None = None
        for attempt in range(1, self.max_retries + 1):
            try:
                response = self.session.post(
                    LEETCODE_GRAPHQL_URL,
                    json=payload,
                    timeout=self.timeout_seconds,
                )
                response.raise_for_status()
                data = response.json()
                if data.get("errors"):
                    raise RuntimeError(f"LeetCode GraphQL returned errors: {data['errors']}")
                return data
            except (requests.RequestException, ValueError, RuntimeError) as exc:
                last_error = exc
                if attempt == self.max_retries:
                    break
                time.sleep(1.5 * attempt)
        raise RuntimeError(f"LeetCode request failed after retries: {last_error}") from last_error

    def validate_auth(self) -> str:
        data = self._graphql(USER_STATUS_QUERY)
        user_status = data.get("data", {}).get("userStatus") or {}
        if not user_status.get("isSignedIn"):
            raise ValueError(
                "LeetCode authentication failed. Check LEETCODE_SESSION/LEETCODE_COOKIE."
            )
        return str(user_status.get("username") or "")

    def fetch_solved_problem_map(self) -> dict[str, dict[str, Any]]:
        return self._fetch_problem_map(filters={"status": "AC"})

    def fetch_problem_catalog_map(self) -> dict[str, dict[str, Any]]:
        return self._fetch_problem_map(filters={})

    def _fetch_problem_map(self, filters: dict[str, Any]) -> dict[str, dict[str, Any]]:
        limit = 100
        skip = 0
        total = None
        out: dict[str, dict[str, Any]] = {}

        while True:
            variables = {
                "categorySlug": "",
                "skip": skip,
                "limit": limit,
                "filters": filters,
            }
            data = self._graphql(QUESTION_LIST_QUERY, variables=variables)
            block = data.get("data", {}).get("problemsetQuestionList") or {}
            questions = block.get("questions") or []
            if total is None:
                total = int(block.get("total") or 0)

            for q in questions:
                title = (q.get("title") or "").strip()
                if not title:
                    continue
                key = normalize_title(title)
                if not key:
                    continue
                topics = [
                    str(topic.get("name")).strip()
                    for topic in (q.get("topicTags") or [])
                    if topic and topic.get("name")
                ]
                out[key] = {
                    "title": title,
                    "title_slug": q.get("titleSlug"),
                    "difficulty": (q.get("difficulty") or "Unknown").strip(),
                    "topics": topics,
                }

            skip += len(questions)
            if not questions or (total is not None and skip >= total):
                break

        return out

