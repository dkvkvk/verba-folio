"""Small offline fixtures for the exam concordance builder (no downloads)."""
import json
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest


builder = runpy.run_path(str(Path(__file__).with_name("build-exam-freq.py")))
lexicon = {term: (term + " 释义", "us", "uk") for term in
           "study class walk plan prepare change benefit child question the".split()}


def paper(key, passage, options=()):
    return {"paper_key": key, "transcript": "", "passage": passage, "tasks": [],
            "questions": [{"stem": "", "options": options} for _ in range(10)]}


class FrequencyIndexTest(unittest.TestCase):
    def test_dictionary_priority_is_case_sensitive_on_all_platforms(self):
        with TemporaryDirectory() as path:
            for name, gloss in [("common5000", "普通"), ("Oxford5000", "牛津")]:
                Path(path, name + ".json").write_text(
                    json.dumps([{"name": "work", "trans": [gloss]}]), encoding="utf-8")
            self.assertEqual(builder["dictionary"](Path(path))["work"][0], "牛津")

    def test_lemma_needs_a_dictionary_candidate(self):
        for word, expected in [("Studies", "study"), ("studied", "study"), ("WALKING", "walk"),
                               ("planning", "plan"), ("prepared", "prepare"), ("changes", "change"),
                               ("classes", "class"), ("class", "class"), ("children", "child"),
                               ("unlisted", "unlisted")]:
            with self.subTest(word=word):
                self.assertEqual(builder["lemma"](word, lexicon), expected)

    def test_shared_bank_and_repeated_passage_count_once(self):
        line = "The children study and benefit from taking a walk."
        source = paper("cet4-2025-12-1", line + "\n " + line, ["A. benefits", "B. question"])
        source["transcript"] = line
        source["tasks"] = [{"prompt": "Directions: Study the question and take a walk."}]
        results = {row["term"]: row for row in builder["build"]([source], lexicon, 20)}
        self.assertEqual({term: r["count"] for term, r in results.items()},
                         {"benefit": 2, "child": 1, "study": 1, "walk": 1})
        self.assertEqual(results["study"]["example"], line)
        self.assertEqual(results["benefit"]["years"], {"2025-12": 2})

    def test_dates_sources_ties_and_limit(self):
        recent = paper("2026-kaoyan-2", "Children study together and benefit from regular practice.")
        older = paper("2024-kaoyan-1", "A child studies alone after every regular class.")
        first = builder["build"]([older, recent], lexicon, 2)
        self.assertEqual(first, builder["build"]([recent, older], lexicon, 2))
        self.assertEqual([e["term"] for e in first], ["child", "study"])
        for entry in first:
            self.assertEqual(entry["years"], {"2026": 1, "2024": 1})
            self.assertEqual(entry["year"], "2026")
            self.assertEqual(entry["paper_key"], recent["paper_key"])
            self.assertEqual(entry["example"], recent["passage"])

    def test_context_keeps_the_target_and_skips_fill_in_blanks(self):
        long_line = "A text " * 50 + "benefits" + " in the text" * 40 + "."
        line = "Students benefit from ____ materials for this class."
        rows = builder["build"]([paper("cet6-2024-06-1", long_line + "\n" + line)], lexicon, 1)
        self.assertEqual(rows[0]["count"], 2)
        self.assertIn("benefits", rows[0]["example"])
        self.assertLessEqual(len(rows[0]["example"]), 157)
        self.assertNotIn("____", rows[0]["example"])

    def test_dictionary_filters_non_words_and_preserves_phones(self):
        with TemporaryDirectory() as path:
            rows = [{"name": " STUDY ", "trans": ["  学习 ", "研究"], "usphone": "U", "ukphone": "K"},
                    {"name": "in class", "trans": ["课堂"]}, {"name": "class", "trans": []}]
            Path(path, "fixture.json").write_text(json.dumps(rows), encoding="utf-8-sig")
            words = builder["dictionary"](Path(path))
            self.assertEqual(list(words), ["study"])
            self.assertIn("学习", words["study"][0])
            self.assertEqual(words["study"][1:], ("U", "K"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
