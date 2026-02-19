from __future__ import annotations

import unittest

from nclc_tracker.matching import build_report, normalize_title


class MatchingTests(unittest.TestCase):
    def test_normalize_title(self) -> None:
        self.assertEqual(normalize_title(" Two-Sum! "), "two sum")
        self.assertEqual(normalize_title("Longest   Substring"), "longest substring")

    def test_build_report_dedupes_titles(self) -> None:
        lc_solved = {
            "two sum": {
                "title": "Two Sum",
                "difficulty": "Easy",
                "topics": ["Array", "Hash Table"],
            }
        }
        lc_catalog = {
            "two sum": {
                "title": "Two Sum",
                "difficulty": "Easy",
                "topics": ["Array", "Hash Table"],
            },
            "valid anagram": {
                "title": "Valid Anagram",
                "difficulty": "Easy",
                "topics": ["Hash Table", "String"],
            },
        }
        nc_completed = {"Two Sum", "Valid Anagram"}

        report = build_report(lc_solved, lc_catalog, nc_completed)

        self.assertEqual(report["totals"]["unique_solved"], 2)
        self.assertEqual(report["totals"]["both"], 1)
        self.assertEqual(report["totals"]["neetcode_only"], 1)
        self.assertEqual(report["totals"]["leetcode_only"], 0)


if __name__ == "__main__":
    unittest.main()

