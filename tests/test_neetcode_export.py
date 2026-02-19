from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from nclc_tracker.neetcode import NeetCodeScraper


class NeetCodeExportTests(unittest.TestCase):
    def test_extract_ids_from_expected_shape(self) -> None:
        raw = {
            "allNC": ["dynamicArray", "two-sum", "two-sum"],
            "coreSkills": ["queue"],
        }
        ids = NeetCodeScraper._extract_completed_ids(raw)
        self.assertEqual(ids, {"dynamicArray", "queue", "two-sum"})

    def test_map_export_ids_to_titles(self) -> None:
        export = {"allNC": ["dynamicArray", "two-sum", "unknown-id"]}
        with tempfile.TemporaryDirectory() as temp_dir:
            export_path = Path(temp_dir) / "completed.json"
            export_path.write_text(json.dumps(export), encoding="utf-8")

            with patch.object(
                NeetCodeScraper,
                "_fetch_public_problem_name_map",
                return_value={"dynamicArray": "Design Dynamic Array (Resizable Array)"},
            ):
                titles, unresolved = NeetCodeScraper.load_completed_titles_from_local_export(
                    export_file=export_path,
                    leetcode_slug_to_title={"two-sum": "Two Sum"},
                )

        self.assertEqual(titles, {"Design Dynamic Array (Resizable Array)", "Two Sum"})
        self.assertEqual(unresolved, {"unknown-id"})

    def test_extract_ids_from_completed_problems_api_shape(self) -> None:
        raw = {
            "data": {
                "Arrays & Hashing": [
                    "https://leetcode.com/problems/concatenation-of-array/",
                    "https://leetcode.com/problems/two-sum/",
                ],
                "Stack": [],
            }
        }
        ids = NeetCodeScraper._extract_completed_ids(raw)
        self.assertEqual(
            ids,
            {
                "https://leetcode.com/problems/concatenation-of-array/",
                "https://leetcode.com/problems/two-sum/",
            },
        )

    def test_map_leetcode_urls_to_titles(self) -> None:
        completed_ids = {
            "https://leetcode.com/problems/two-sum/",
            "https://leetcode.com/problems/valid-anagram/",
        }
        with patch.object(NeetCodeScraper, "_fetch_public_problem_name_map", return_value={}):
            titles, unresolved = NeetCodeScraper._map_problem_ids_to_titles(
                completed_ids=completed_ids,
                leetcode_slug_to_title={
                    "two-sum": "Two Sum",
                    "valid-anagram": "Valid Anagram",
                },
            )
        self.assertEqual(titles, {"Two Sum", "Valid Anagram"})
        self.assertEqual(unresolved, set())


if __name__ == "__main__":
    unittest.main()
