"""Offline acceptance of the Qt exam kit; also run real papers in check_flows."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from cloud_sync import decrypt_payload, encrypt_payload, merge_web_records, normalize_web_records
from desktop_main import Window, create_application
from exam_kit import ExamClock, booklet, breakdown, concordance, enhanced_tsv, format_booklet, frequency, objective, total
from exam_tools import FrequencyDialog, frequency_uid, write_pdf
from study_tools import word_export
from exam_room import figure_keys
from ui import material_text, question_options


class ExamTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = create_application()

    def test_clock(self):
        for exam, seconds in (("cet4",1500),("cet6",1800)):
            c = ExamClock(exam, "p", now=0)
            self.assertTrue(c.allows("writing"))
            self.assertFalse(c.allows("translation"))
            self.assertFalse(c.consume(10))
            c.advance(30,True)
            self.assertTrue(c.consume(50))
            resumed = ExamClock(exam,"p",dict(c.state))
            self.assertFalse(resumed.consume(60))
            self.assertTrue(resumed.state["resumed"])
            resumed.advance(30+seconds)
            self.assertTrue(resumed.allows("translation"))
            self.assertFalse(resumed.allows("writing"))
            resumed.advance(15000)
            self.assertEqual(resumed.state["used"],[30,seconds,4200])
        c = ExamClock("kaoyan","p",now=10)
        self.assertEqual(c.remaining(10),10800)

    def test_weights(self):
        def paper(**counts):
            return [dict(uid=s+str(i),section=s,answer="A") for s,n in counts.items() for i in range(n)]
        rows = paper(listening=25,cloze=10,matching=10,reading1=5,reading2=5)
        self.assertEqual(objective("cet4",rows),497)
        self.assertEqual(objective("cet6",rows,dict(listening15="A",cloze3="A")),17.75)
        self.assertIsNone(total(dict(exam="cet6",objective=497)))
        self.assertEqual(breakdown(rows, dict(exam="cet4", answers=dict(listening0="A", cloze1="A"), writing=[3]*5)),
                         [("听力", 7.1, 248.5), ("阅读", 3.55, 248.5), ("写作", 106.5, 106.5), ("翻译", None, 106.5)])
        self.assertEqual(total(dict(exam="cet6",objective=497,writing=[3]*5,translation=[3]*5)),710)
        self.assertEqual(objective("kaoyan",paper(cloze=20,reading1=20,matching=5)),60)
        for track,score in (("1",90),("2",85)):
            self.assertEqual(total(dict(exam="kaoyan",paper_key="2026-kaoyan-"+track,objective=60,
                                        writing=[3]*5,translation=[0]*5)),score)

    def test_exam_ordering_and_local_figure_references(self):
        material = {"content": {"variant": "ordering", "labeled_paragraphs": [
            {"label":"A", "text":"First paragraph."}, {"label":"B", "text":"Second paragraph."}],
            "given": ["B"], "chain": [{"question":41}, {"given":"B"}],
            "reference_translation":"hidden explanation"}}
        text = material_text(material, "matching")
        self.assertIn("First paragraph.", text)
        self.assertIn("〔41〕 → B", text)
        self.assertNotIn("hidden explanation", text)
        self.assertEqual(question_options({"section":"matching"}, material), [("A", "对应段落")])
        material["content"]["images"] = [{"src": "/kaoyan-assets/chart.jpg"}, {"path":"../other.png"}]
        self.assertEqual(figure_keys({"images":["./content/images/chart.jpg"]}, material,
                                     {"kaoyan-assets/chart.jpg":{}}), ["kaoyan-assets/chart.jpg"])

    def test_frequency_context(self):
        data = {"questions": [dict(uid="audio", section="listening"),
                              dict(uid="passage", section="reading1"),
                              dict(uid="choice", section="reading1", options=[dict(key="A", text="the answer")])],
                "sections": {"listening": {"main": {"content": {"groups": [{"lines": [{"en":"Listen carefully."}]}]}}},
                             "reading1": {"main": {"content": {"passage": "A line\n from the original."}}}}}
        self.assertEqual(frequency_uid(data, "…line from the…"), "passage")
        self.assertEqual(frequency_uid(data, "Listen carefully."), "audio")
        self.assertEqual(frequency_uid(data, "the answer"), "choice")
        self.assertIsNone(frequency_uid(data, "other passage"))
        self.assertIsNone(frequency_uid(data, ""))

    def test_frequency(self):
        entries = concordance()["cet6"]
        self.assertEqual(len(entries),1500)
        rows = frequency(entries,[dict(term=entries[0]["term"].upper(),stage=3)],3,2,True,2026)
        self.assertTrue(rows and all(r["term"]!=entries[0]["term"] and r["count"]>=2 and
                                     all(int(d[:4])>=2024 for d in r["dates"]) for r in rows))
        with TemporaryDirectory() as tmp:
            window = Window(Path(tmp))
            dialog = FrequencyDialog(window.words)
            dialog.collect()
            self.assertIn("高频未掌握",window.book.items[dialog.rows[0]["term"]]["tags"])
            dialog.activate()
            self.assertEqual(len(window.words.dictionary),50)
            window.close()

    def test_booklet_context_and_manual_mastery(self):
        entries = concordance()["cet4"][:55]
        first, second = entries[:2]
        cleared = {first["term"]: {"value": True}, second["term"]: {"value": False}}
        self.assertEqual(frequency(entries, [], 0, 1, True, cleared=cleared)[0]["term"], second["term"])
        groups = booklet({}, [], [], entries, "cet4", 0, ["words"], False, cleared=cleared)
        self.assertEqual(len(groups["生词与高频词"]), 50)
        self.assertEqual(groups["生词与高频词"][0][0], second["term"])
        card = dict(term=second["term"], updated_at=5, contexts=[{"uid": "freq"}, {"uid": "q1"}])
        tsv = enhanced_tsv([card], entries, {}, ["note"], [{"uid": "q1", "text": "\ufeff\t=1+1\nx"}])
        self.assertTrue(tsv.endswith("\t'=1+1 x\n"))
        self.assertFalse(booklet({}, [], [card], entries, "cet4", 7, ["words"], False, now=6+7*86400))
        question = dict(last_review=2, paper_key="cet4-demo", q_no=1, stem="prompt", choices=[("A","1")],
                        section="reading1", context="reading material", answer="A", analysis_text="secret")
        rows = [question, dict(question, q_no=2), dict(question, q_no=3, section="listening", context="transcript")]
        def render(answers):
            return format_booklet(booklet({}, rows, [], [], "cet4", 0, ["wrong"], answers), True)
        self.assertEqual(render(False).count("reading material"), 1)
        self.assertNotIn("transcript", render(False))
        self.assertIn("transcript", render(True))

    def test_print(self):
        groups = dict(错题=[[f"<script>{i}", "中文排版 · Example & notes"] for i in range(120)])
        self.assertNotIn("<script>",format_booklet(groups,True))
        with TemporaryDirectory() as tmp:
            path = Path(tmp)/"test.pdf"
            write_pdf(path,groups)
            self.assertTrue(path.read_bytes().startswith(b"%PDF-"))
            self.assertGreater(path.stat().st_size,1000)
        wrong = [dict(last_review=50,paper_key="cet4-1",q_no=1,stem="<img>",answer="A",analysis_text="secret",choices=[("A","text")])]
        def render(solutions):
            return format_booklet(booklet({},wrong,[],[],"cet4",7,["wrong"],solutions,100))
        self.assertNotIn("secret",render(False))
        self.assertIn("secret",render(True))
        for op in "=+-@":
            card = dict(term="word",meaning="\t"+op+"x\ny",note=op+"x")
            self.assertIn("'"+op+"x y",word_export([card],"tsv"))
            fields = enhanced_tsv([card],[],{},["note"]).splitlines()[1].split("\t")
            self.assertEqual(fields[-1],"'"+op+"x")

    def test_shared_web_envelope_and_concurrent_regrade(self):
        path = Path(__file__).resolve().parents[1] / "android_native/app/src/test/resources/exam-sync-vector.json"
        vector = json.loads(path.read_text(encoding="utf-8"))
        payload = decrypt_payload(vector["envelope"], vector["passphrase"])
        self.assertEqual(payload, vector["payload"])
        self.assertEqual(payload["snapshot"]["vocabulary"][0]["tags"], ["高频未掌握"])
        original = normalize_web_records(payload["web_records"], strict=True)
        row, = original["examSims"]
        self.assertTrue(row["resumed"])
        self.assertEqual(total(row), row["total"])
        other = {"examSims": [dict(row, writing=[2,3,3,2,3], translation=[3,2,2,3,2],
                                   drafts={"cet4-2025-12-1:writing:1": "A"})]}
        for left, right in ((original, other), (other, original)):
            merged = merge_web_records(left, right)
            self.assertEqual(merged["examSims"], [row])
            self.assertEqual(merge_web_records(merged, {}), merged)
        self.assertNotIn("examSims", merge_web_records({}, {}))
        for bad in (dict(used=["30"]), dict(answers=[]), dict(resumed="true"), dict(total=None),
                    dict(drafts={"q": 2}), dict(writing=[4,3,3,3,3])):
            with self.assertRaises(ValueError):
                normalize_web_records({"examSims": [dict(row, **bad)]}, strict=True)

    def test_sync(self):
        row = dict(id="a",exam="cet4",paper_key="cet4-x",objective=90,submitted_at=1,updated_at=2)
        a,b = dict(examSims=[row]),dict(examSims=[dict(row,total=100)])
        self.assertEqual(merge_web_records(a,b),merge_web_records(b,a))
        self.assertEqual(merge_web_records({},a)["examSims"],[row])
        payload = {"format":"verba-folio-sync-1","snapshot":{"format":"cet-lan-snapshot-1","vocabulary":[],"study":None},
                   "web_records":merge_web_records(a,b)}
        self.assertEqual(decrypt_payload(encrypt_payload(payload,"exam-12345"),"exam-12345"),payload)


if __name__ == "__main__":
    unittest.main(verbosity=2)
