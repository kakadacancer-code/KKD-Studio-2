import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import local_translation_api as local
import gemini_translation_api as gemini
import translation_api as offline
from services import khmer_translation as checks


class TranslationBatchTest(unittest.TestCase):
    pid = "abcdef123456"

    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = folder / f"{self.pid}.json"
        self.glossary = folder / "glossary.json"
        self.glossary.write_text(json.dumps({"你好": "សួស្តី"}))
        self.enterContext(patch.object(offline, "PROJECTS", folder))
        self.enterContext(patch.object(local, "PROJECTS", folder))
        self.enterContext(patch.object(offline, "GLOSSARY_FILE", self.glossary))
        local.translate_chinese_to_khmer.cache_clear()
        self.addCleanup(local.translate_chinese_to_khmer.cache_clear)
        local.compact_dialogue.cache_clear()
        self.addCleanup(local.compact_dialogue.cache_clear)
        local.compact_dialogue_group.cache_clear()
        self.addCleanup(local.compact_dialogue_group.cache_clear)
        self.enterContext(patch.object(local, "_compact_retry_at", 0.0))
        self.enterContext(patch.object(local, "installed_dialogue_model", return_value=None))
        checks._draft_cache.clear()
        self.addCleanup(checks._draft_cache.clear)

    def project(self, texts):
        rows = [dict(id=str(i), original=text, translated="") for i, text in enumerate(texts)]
        self.path.write_text(json.dumps({"id": self.pid, "segments": rows}))

    def model(self, generate):
        translator = Mock()
        translator.translate_batch.side_effect = generate
        tokenizer = SimpleNamespace(encode=lambda text, out_type: [text], decode="".join)
        self.enterContext(patch.object(offline, "load_translation_model", return_value=(translator, tokenizer)))
        return translator.translate_batch

    def test_offline_batches_unique_inputs_and_skips_saved_lines_on_resume(self):
        self.project(["你好", "早安", "早安", "晚安", "", "完成", "再见"])
        data = json.loads(self.path.read_text())
        data["segments"][5].update(translated="បានកែ", audio="keep.mp3")
        self.path.write_text(json.dumps(data))

        def generate(inputs, **options):
            self.assertEqual(inputs, [["zho_Hant", "早安", "</s>"], ["zho_Hant", "晚安", "</s>"]])
            self.assertEqual(options["target_prefix"], [[offline.TARGET], [offline.TARGET]])
            self.assertEqual(options["beam_size"], 5)
            return [SimpleNamespace(hypotheses=[[offline.TARGET, text, "</s>"]])
                    for text in ("អរុណសួស្តី", "រាត្រីសួស្តី")]

        infer = self.model(generate)
        with patch.object(offline, "write_json_file", wraps=offline.write_json_file) as save:
            result = offline.translate_project(self.pid, source="zho_Hant", limit=4)
        self.assertIsNone(result["error"])
        self.assertEqual((result["translated_now"], result["remaining"]), (4, 1))
        self.assertEqual([r["translated"] for r in result["segments"][:4]],
                         ["សួស្តី", "អរុណសួស្តី", "អរុណសួស្តី", "រាត្រីសួស្តី"])
        self.assertEqual(result["segments"][5], data["segments"][5])
        self.assertEqual(json.loads(self.path.read_text())["segments"], result["segments"])
        save.assert_called_once()
        infer.assert_called_once()
        self.glossary.write_text(json.dumps({"再见": "លាហើយ"}))
        self.assertEqual(offline.translate_project(self.pid, limit=10)["remaining"], 0)
        with patch.object(offline, "write_json_file") as save:
            self.assertEqual(offline.translate_project(self.pid, limit=10)["translated_now"], 0)
            save.assert_not_called()
        infer.assert_called_once()

    def test_model_failure_keeps_progress_and_an_edit_made_during_inference(self):
        self.project(["甲", "乙", "丙", "快跑！"])
        edited = False

        def generate(inputs, **options):
            nonlocal edited
            if len(inputs) > 1 and not edited:
                data = json.loads(self.path.read_text())
                data["segments"][0]["translated"] = "បានកែ"
                data["edits"] = [{"start": 2, "end": 5}]
                self.path.write_text(json.dumps(data))
                edited = True
                raise RuntimeError("Failed batch")
            return [SimpleNamespace(hypotheses=[[text if text == "丙" else "ថ្មី"]]) for _, text, _ in inputs]

        self.model(generate)
        result = offline.translate_project(self.pid, limit=10)
        self.assertIn("Chinese dialogue", result["error"])
        self.assertEqual((result["translated_now"], result["remaining"]), (0, 3))
        result = offline.translate_project(self.pid, limit=10)
        self.assertEqual((result["translated_now"], result["remaining"]), (1, 2))
        saved = json.loads(self.path.read_text())
        self.assertEqual([r["translated"] for r in saved["segments"]], ["បានកែ", "ថ្មី", "", ""])
        self.assertEqual(saved["edits"], [{"start": 2, "end": 5}])

    def test_local_reuses_valid_answers_and_prefers_the_current_glossary(self):
        self.project(["你好", "早安", "早安", "早安", "晚安", "早安"])
        replies = ["早安", "អរុណសួស្តី", "រាត្រីសួស្តី"]

        def reply(*args, **kwargs):
            return io.BytesIO(json.dumps({"message": {"content": replies.pop(0)}}).encode())

        before = self.path.read_bytes()
        with patch.object(local.urllib.request, "urlopen", side_effect=reply) as ollama:
            def run(limit):
                return local.translate_local_next(self.pid, local.TranslateRequest(limit=limit))

            self.assertEqual(run(3)["translated"], 1)
            self.assertEqual(run(2)["translated"], 2)
            self.assertEqual(run(2)["translated"], 2)
            self.glossary.write_text(json.dumps({"早安": "សួស្តី"}))
            result = run(1)
        self.assertTrue(result["done"])
        self.assertEqual(result["segments"][-1]["translated"], "សួស្តី")
        self.assertEqual(ollama.call_count, 3)
        self.assertEqual(self.path.with_suffix(".before_local_translation.bak").read_bytes(), before)

    def editor_batch(self, **fields):
        return local.translate_editor_batch(self.pid, local.EditorTranslationRequest(**fields))

    def test_dialogue_prefers_the_new_installed_model_for_all_cues(self):
        self.project(["我明天回家。", "你少来这套！"])
        with patch.object(local, "preferred_dialogue_model", return_value=local.PREFERRED_MODEL), \
                patch.object(local, "checked_contextual_lines") as compact, \
                patch.object(local, "ollama_response", side_effect=["ស្អែកខ្ញុំត្រឡប់ទៅផ្ទះ។", "កុំមកនិយាយបែបហ្នឹងអី!"]) as ollama:
            result = self.editor_batch(mode="dialogue")

        self.assertEqual([change["index"] for change in result["changes"]], [0, 1])
        compact.assert_not_called()
        self.assertEqual([call.args[0] for call in ollama.call_args_list], [local.PREFERRED_MODEL] * 2)
        self.assertIn("不耐烦", ollama.call_args.args[1])

    def test_local_preview_retries_a_mistranslated_tone_without_changing_the_subtitle(self):
        self.project(["等一下，你别走。", "你急什么？", "我还没说完呢。"])
        project = json.loads(self.path.read_bytes())
        project["segments"][1].update(translated="អ្នកភ្ញាក់ផ្អើលអី?", audio="keep.mp3", speaker="B")
        self.path.write_text(json.dumps(project))
        before = self.path.read_bytes()

        with patch.object(local, "ollama_response", side_effect=["អ្នកភ្ញាក់ផ្អើលអី?", "ប្រញាប់អីម្ល៉េះ?"]) as ollama:
            result = local.preview_local_translation(self.pid, "1")

        self.assertEqual(result["suggestion"], "ប្រញាប់អីម្ល៉េះ?")
        self.assertEqual(result["current"], "អ្នកភ្ញាក់ផ្អើលអី?")
        self.assertIn("我还没说完呢。", ollama.call_args_list[0].args[1])
        self.assertIn("本句说话人：B", ollama.call_args_list[0].args[1])
        self.assertIn("urgency", ollama.call_args_list[1].args[1])
        self.assertEqual(self.path.read_bytes(), before)

    def test_transcription_placeholder_is_not_a_confirmed_speaker(self):
        segments = [{"original": text, "speaker": "Speaker 1"} for text in ("是谁？", "是我。", "快进来！")]
        line = offline.PendingTranslation(1, "1", "是我。", "Speaker 1")
        self.assertNotIn("说话人", local.dialogue_context(segments, [line], {})[2])
        segments[0]["speaker"] = "Speaker 2"
        self.assertIn("上文说话人：Speaker 2", local.dialogue_context(segments, [line], {})[2])

    def test_editor_returns_only_saved_changes_and_resumes_after_a_doubtful_line(self):
        self.glossary.write_text(json.dumps({"你好": "សួស្តី", "再见": "លាហើយ"}))
        self.project(["早安", "你好", "票价20元", "早安", "再见"])
        before = self.path.read_bytes()
        with patch.object(local, "checked_drafts", return_value={"早安": "អរុណសួស្តី", "票价20元": "តម្លៃ ១០"}) as draft:
            first = self.editor_batch(source="zho_Hant", limit=1)
            self.assertEqual(first["changes"], [dict(index=0, id="0", original="早安", translated="អរុណសួស្តី")])
            self.assertNotIn("segments", first)
            draft.assert_called_once_with(["早安"], "zho_Hant")
            next_batch = self.editor_batch(start_index=first["next_index"], limit=2)
            self.assertEqual(([c["index"] for c in next_batch["changes"]], next_batch["next_index"]), ([1], 2))
            self.assertTrue(next_batch["more"])
            with patch.object(local, "ollama_response", return_value="សំបុត្រថ្លៃ២០យ័ន។"):
                repaired = self.editor_batch(start_index=next_batch["next_index"])
            self.assertEqual([c["index"] for c in repaired["changes"]], [2])
            final = self.editor_batch(start_index=repaired["next_index"])
            self.assertEqual(([c["index"] for c in final["changes"]], final["remaining"], final["more"]),
                             ([3, 4], 0, False))
        self.assertEqual(self.path.with_suffix(".before_local_translation.bak").read_bytes(), before)

    def test_editor_stops_at_the_first_missing_reply_and_resumes_in_subtitle_order(self):
        self.project(["你好", "你没事吧？", "没事。", "快跑！", "小心！", "再见"])
        project = json.loads(self.path.read_text())
        for row, speaker in zip(project["segments"], ["A", "A", "B", "A", "B", "A"], strict=True):
            row["speaker"] = speaker
        self.path.write_text(json.dumps(project))
        self.glossary.write_text(json.dumps({"你好": "សួស្តី", "再见": "លាហើយ"}))
        first = self.editor_batch(limit=1)
        with patch.object(local, "ollama_response", side_effect=local.DialogueUnavailable("Local model stopped")):
            blocked = self.editor_batch(start_index=first["next_index"], limit=5)
        self.assertEqual((blocked["changes"], blocked["next_index"], blocked["more"]), ([], 1, False))
        self.assertEqual(blocked["review"], [{"index": 1, "reason": "Local model stopped"}])
        self.assertFalse(any(row["translated"] for row in json.loads(self.path.read_text())["segments"][1:]))

        with patch.object(local, "ollama_response", side_effect=["អ្នកមិនអីទេឬ?", "ខ្ញុំអត់អីទេ។"]) as reply:
            cursor = 0
            saved = [first["changes"][0]["index"]]
            while cursor < 6:
                batch = self.editor_batch(start_index=cursor, limit=5)
                saved.extend(change["index"] for change in batch["changes"])
                self.assertGreater(batch["next_index"], cursor)
                cursor = batch["next_index"]
                if not batch["more"]:
                    break
        self.assertEqual(saved, list(range(6)))
        prompt = reply.call_args.args[1]
        self.assertIn("上文已有译文：អ្នកមិនអីទេឬ?", prompt)
        self.assertIn("上文说话人：A", prompt)
        self.assertIn("本句说话人：B", prompt)

    def test_editor_reuses_only_consistent_speaker_wording_and_current_glossary(self):
        self.project(["师父"] * 5 + ["师父请进"])
        data = json.loads(self.path.read_text())
        for row in data["segments"]:
            row["speaker"] = "A"
        for row in data["segments"][:2]:
            row["translated"] = "លោកគ្រូ"
        data["segments"][3]["speaker"] = "B"
        self.path.write_text(json.dumps(data))
        with patch.object(local, "checked_drafts", return_value={"师父": None}) as draft:
            result = self.editor_batch(limit=2)
        self.assertEqual(([c["index"] for c in result["changes"]], result["next_index"]), ([2], 3))
        draft.assert_called_once_with(["师父"], "zho_Hans")
        self.glossary.write_text(json.dumps({"师父": "គ្រូ"}))
        with patch.object(local, "checked_drafts", return_value={"师父请进": "សូមអញ្ជើញចូល"}), \
                patch.object(local, "ollama_response", return_value="សូមចូល។"):
            self.assertIn("glossary", self.editor_batch(start_index=5)["review"][0]["reason"])
        rows = data["segments"]
        rows[1]["translated"] = "មេ"
        self.assertFalse(checks.consistent_translations(rows, list(offline.pending_translations(rows))))

    def test_uncertain_drafts_are_back_checked_in_batches_and_cached_by_variant(self):
        def generate(texts, source, target=offline.TARGET, *, scored=False):
            if source == offline.TARGET:
                self.assertEqual(list(texts), ["ប្លាស្ទិក", "ឃ្លាន"])
                return iter([("ប្លាស្ទិក", "塑料", None, False), ("ឃ្លាន", "饥饿", None, False)])
            options = {
                "令牌": ("ប្លាស្ទិក", -0.95, False), "好饿": ("ឃ្លាន", -0.85, False),
                "门": ("ទ្វារ", -0.45, False), "长对白": ("អរគុណ", -0.5, True),
                "你开门": ("ខ្ញុំបើកទ្វារ។", -0.95, False),
            }
            return ((text, *options[text]) for text in texts)

        texts = ["令牌", "好饿", "门", "长对白", "你开门", "门"]
        with patch.object(checks, "cached_model_path"), patch.object(checks, "model_candidates", side_effect=generate) as infer:
            result = checks.checked_drafts(texts, "zho_Hans")
            self.assertEqual(result, {"令牌": None, "好饿": "ឃ្លាន", "门": "ទ្វារ", "长对白": None, "你开门": None})
            self.assertEqual(infer.call_args_list[0].args[0], texts[:-1])
            self.assertEqual(checks.checked_drafts(texts, "zho_Hans"), result)
            self.assertEqual(infer.call_count, 2)
            self.assertEqual(checks.checked_drafts(texts, "zho_Hant"), result)
            self.assertEqual(infer.call_args_list[2].args[1], "zho_Hant")

    def test_dialogue_retries_truncation_with_larger_model_and_honours_glossary(self):
        self.project(["你要去哪儿", "回家拿车", "不要迟到", "老师来了"])
        self.glossary.write_text(json.dumps({"老师": "លោកគ្រូ"}))
        replies = [
            {"response": "ចូល", "done_reason": "length"},
            {"message": {"content": "ទៅផ្ទះយកឡាន។"}},
            {"message": {"content": "គាត់មកដល់ហើយ។"}},
        ]
        requests = []

        def respond(request, timeout):
            payload = json.loads(request.data)
            requests.append(payload)
            return io.BytesIO(json.dumps(replies.pop(0)).encode())

        with patch.dict(local.os.environ), patch.object(local.urllib.request, "urlopen", side_effect=respond):
            local.os.environ.pop("KKD_LOCAL_MODEL", None)
            with patch.object(local, "MODEL", "test-dialogue"):
                result = self.editor_batch(mode="repair", source="zho_Hant", start_index=1, end_index=2)
                review = self.editor_batch(mode="repair", start_index=3)
        self.assertEqual(result["changes"][0]["translated"], "ទៅផ្ទះយកឡាន។")
        self.assertTrue(requests[0]["raw"])
        self.assertTrue(requests[0]["prompt"].endswith("<｜hy_place▁holder▁no▁8｜>"))
        prompt = requests[1]["messages"][0]["content"]
        self.assertTrue(all(text in prompt for text in ("繁体中文", "你要去哪儿", "回家拿车", "不要迟到")))
        self.assertIn("លោកគ្រូ", requests[2]["messages"][0]["content"])
        self.assertEqual((review["changes"], review["review"][0]["index"]), ([], 3))
        self.assertEqual(json.loads(self.path.read_text())["segments"][3]["translated"], "")

    def test_editor_retries_a_truncated_dialogue_line_before_saving(self):
        self.project(["我明天回家"])
        complete = "ខ្ញុំនឹងត្រឡប់ទៅផ្ទះថ្ងៃស្អែក។"
        replies = iter([
            {"done_reason": "length", "message": {"content": "ខ្ញុំនឹងត្រឡប់"}},
            {"done_reason": "stop", "message": {"content": complete}},
        ])

        def reply(request, timeout):
            return io.BytesIO(json.dumps(next(replies)).encode())

        with patch.object(local, "MODEL", "test-dialogue"), \
                patch.object(local.urllib.request, "urlopen", side_effect=reply) as ollama:
            result = self.editor_batch(mode="dialogue", dialogue_pass="final")

        requests = [json.loads(call.args[0].data) for call in ollama.call_args_list]
        self.assertEqual(requests[0]["messages"], requests[1]["messages"])
        self.assertGreater(requests[1]["options"]["num_predict"], requests[0]["options"]["num_predict"])
        self.assertEqual([change["translated"] for change in result["changes"]], [complete])
        self.assertEqual((result["remaining"], result["review"]), (0, []))

    def test_editor_advances_past_a_line_that_still_needs_review(self):
        self.project(["我明天回家", "你好"])
        incomplete = {"done_reason": "length", "message": {"content": "ខ្ញុំនឹងត្រឡប់"}}

        def reply(request, timeout):
            return io.BytesIO(json.dumps(incomplete).encode())

        with patch.object(local, "MODEL", "test-dialogue"), \
                patch.object(local, "checked_drafts", return_value={"我明天回家": None}), \
                patch.object(local.urllib.request, "urlopen", side_effect=reply) as ollama:
            first = self.editor_batch(limit=1)
            second = self.editor_batch(start_index=first["next_index"], limit=1)
            retry = self.editor_batch(mode="dialogue", dialogue_pass="final", end_index=1)

        self.assertEqual(ollama.call_count, 4)
        self.assertEqual((first["changes"], first["checked"], first["next_index"], first["more"]), ([], 1, 1, True))
        self.assertEqual(first["review"][0]["index"], 0)
        self.assertEqual(([change["index"] for change in second["changes"]], second["remaining"]), ([1], 1))
        self.assertEqual((retry["checked"], retry["more"], retry["remaining"]), (1, False, 1))
        self.assertEqual(json.loads(self.path.read_text())["segments"][0]["translated"], "")

    def test_editor_preserves_concurrent_changes_and_stops_on_replaced_video(self):
        self.project(["天亮了", "天黑了"])

        def draft(*args):
            data = json.loads(self.path.read_text())
            data["segments"][0].update(translated="បានកែ", audio="keep.mp3")
            data["segments"][1]["original"] = "改过了"
            self.path.write_text(json.dumps(data))
            return {"天亮了": "ភ្លឺហើយ", "天黑了": "ងងឹតហើយ"}

        with patch.object(local, "checked_drafts", side_effect=draft):
            self.assertEqual(self.editor_batch()["changes"], [])
        self.assertEqual(json.loads(self.path.read_text())["segments"][0]["audio"], "keep.mp3")
        with self.assertRaises(local.HTTPException) as error:
            self.editor_batch(video="replaced.mp4")
        self.assertEqual(error.exception.status_code, 409)

    def test_quality_checks_preserve_identifiers_numbers_and_overlapping_terms(self):
        self.assertTrue(all(checks.literal_cue(text) for text in ("A12", "……", "០៩:៣០")))
        self.assertFalse(checks.literal_cue("再来！"))
        self.assertEqual(checks.subtitle_text("\u200bឈប់ \n ។ "), "ឈប់។")
        self.assertEqual(checks.subtitle_text("មិនចាំបាច់ទេ، រថភ្លើងមកហើយ។"), "មិនចាំបាច់ទេ, រថភ្លើងមកហើយ។")
        self.assertEqual(checks.preserve_dialogue_ending("我还有话要说……", "ខ្ញុំនៅមានរឿងត្រូវនិយាយ។"),
                         "ខ្ញុំនៅមានរឿងត្រូវនិយាយ…")
        self.assertIsNone(checks.output_problem("编号A12，费用1,000", "លេខ A១២ តម្លៃ ១០០០"))
        self.assertIsNotNone(checks.output_problem("编号A12", "លេខ B១២"))
        self.assertIsNotNone(checks.output_problem("气温-5", "សីតុណ្ហភាព ៥"))
        self.assertIsNotNone(checks.output_problem("好", "អរគុណ" * 40))
        self.assertIsNotNone(checks.output_problem("我去帮你拿", "ខ្ញុំនឹងទៅយកវាให้អ្នក។"))
        self.assertIsNone(checks.output_problem("店名是บ้าน", "ហាងឈ្មោះ บ้าน។"))
        self.assertEqual(checks.subtitle_terms("祝你好运", {"你好": "សួស្តី"}), ())
        terms = {"学院": "សាលា", "天神学院": "សាលាទេវតា"}
        self.assertEqual(checks.subtitle_terms("去天神学院", terms), (("天神学院", "សាលាទេវតា"),))

    def test_context_mode_supplies_neighbours_and_uses_large_model_for_sensitive_and_unverified_lines(self):
        self.project(["前一句", "他打算离开", "老师来了", "要等到9点", "你愿意吗", "后一句"])
        self.glossary.write_text(json.dumps({"老师": "លោកគ្រូ"}))
        small = Mock(return_value="គាត់ចង់ចាកចេញ។")
        strong = Mock(return_value="លោកគ្រូមកហើយ។")
        def verify(drafts, source):
            self.assertEqual(source, "zho_Hant")
            self.assertEqual([line.index for line in drafts], [1, 4])
            return {line: value for line, value in drafts.items() if line.index == 1}

        with patch.dict(local.os.environ), patch.object(local, "cached_model_path"), \
                patch.object(local, "compact_dialogue", small), patch.object(local, "verify_dialogue_drafts", verify), \
                patch.object(local, "translate_chinese_to_khmer", strong):
            local.os.environ.pop("KKD_LOCAL_MODEL", None)
            result = self.editor_batch(mode="dialogue", start_index=1, end_index=5, source="zho_Hant")
        self.assertEqual([change["index"] for change in result["changes"]], [1, 2, 3, 4])
        self.assertEqual(small.call_args_list[0].args, ("他打算离开", "前一句", "老师来了", "zho_Hant"))
        self.assertEqual(small.call_args_list[1].args, ("你愿意吗", "要等到9点", "后一句", "zho_Hant"))
        self.assertEqual([call.args[:3] for call in strong.call_args_list],
                         [("老师来了", "他打算离开", "要等到9点"), ("要等到9点", "老师来了", "你愿意吗"),
                          ("你愿意吗", "要等到9点", "后一句")])
        self.assertEqual(strong.call_args_list[0].args[3], (("老师", "លោកគ្រូ"),))
        self.assertTrue(all(not call.kwargs["quick"] for call in strong.call_args_list))

    def test_adjacent_dialogue_makes_one_request_and_checks_each_numbered_line(self):
        self.project(["外面是誰", "我去開門", "不要進來", "你能等我嗎", "外面很冷", "回家吧"])
        khmer = ["ខ្ញុំទៅបើកទ្វារ។", "កុំចូលមក។", "តើអ្នកអាចរង់ចាំខ្ញុំបានទេ?", "ខាងក្រៅត្រជាក់ណាស់។"]
        reply = khmer[0] + "\n[២] " + khmer[1] + "\n[3] " + khmer[2] + "\n[៤] " + khmer[3]
        def verify(drafts, source):
            self.assertEqual(source, "zho_Hant")
            self.assertEqual([(line.index, km) for line, km in drafts.items()], list(enumerate(khmer, 1)))
            return drafts

        with patch.dict(local.os.environ), patch.object(local, "cached_model_path"), \
                patch.object(local, "verify_dialogue_drafts", side_effect=verify) as verifier, \
                patch.object(local.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps({"response": reply}).encode())) as send:
            local.os.environ.pop("KKD_LOCAL_MODEL", None)
            result = self.editor_batch(mode="dialogue", source="zho_Hant", start_index=1, limit=4)
        send.assert_called_once()
        verifier.assert_called_once()
        payload = json.loads(send.call_args.args[0].data)
        self.assertEqual(payload["model"], local.COMPACT_MODEL)
        self.assertTrue(all(label in payload["prompt"] for label in
                            ("繁体中文", "上文：外面是誰", "下文：回家吧", "[១] 我去開門", "[៤] 外面很冷")))
        self.assertTrue(payload["prompt"].endswith("<｜hy_place▁holder▁no▁8｜>[១] "))
        self.assertEqual([change["translated"] for change in result["changes"]], khmer)
        self.assertEqual((result["next_index"], result["remaining"]), (5, 2))

    def test_group_retries_only_invalid_or_unverified_lines_with_their_own_context(self):
        self.project(["你在家嗎", "我去拿票", "請你等我", "我們走吧", "再打給我"])
        reply = "ខ្ញុំទៅយកសំបុត្រ។\n[២] សូមให้ខ្ញុំ។\n[៣] សួស្តី។"
        def verify(drafts, source):
            self.assertEqual([line.index for line in drafts], [1, 3])
            return {line: km for line, km in drafts.items() if line.index == 1}

        with patch.dict(local.os.environ), patch.object(local, "cached_model_path"), \
                patch.object(local, "verify_dialogue_drafts", verify), \
                patch.object(local.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps({"response": reply}).encode())), \
                patch.object(local, "translate_chinese_to_khmer", side_effect=["សូមរង់ចាំខ្ញុំ។", ValueError("Unclear Khmer")]) as large:
            local.os.environ.pop("KKD_LOCAL_MODEL", None)
            result = self.editor_batch(mode="dialogue", start_index=1, limit=3)
        self.assertEqual([call.args[:3] for call in large.call_args_list],
                         [("請你等我", "我去拿票", "我們走吧"), ("我們走吧", "請你等我", "再打給我")])
        self.assertEqual([change["index"] for change in result["changes"]], [1, 2])
        self.assertEqual(result["review"], [{"index": 3, "reason": "Unclear Khmer"}])
        self.assertEqual(json.loads(self.path.read_text())["segments"][3]["translated"], "")

    def test_broken_dialogue_groups_retry_as_single_lines_without_guessing_alignment(self):
        originals = ["前一句", "她要回家", "門還開著", "下一句"]
        values = ["នាងចង់ទៅផ្ទះ។", "ទ្វារនៅបើក។"]
        for response in (
            {"response": values[0]},
            {"response": values[0] + "\n[១] " + values[1]},
            {"response": values[0] + "\n[២] " + values[1], "done_reason": "length"},
        ):
            with self.subTest(response=response):
                self.project(originals)
                with patch.dict(local.os.environ), patch.object(local, "cached_model_path"), \
                        patch.object(local, "verify_dialogue_drafts", side_effect=lambda drafts, source: drafts), \
                        patch.object(local.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps(response).encode())), \
                        patch.object(local, "compact_dialogue", side_effect=values) as single:
                    local.os.environ.pop("KKD_LOCAL_MODEL", None)
                    result = self.editor_batch(mode="dialogue", start_index=1, end_index=3)
                self.assertEqual([call.args[:3] for call in single.call_args_list],
                                 [(originals[1], originals[0], originals[2]), (originals[2], originals[1], originals[3])])
                self.assertEqual([change["translated"] for change in result["changes"]], values)

    def test_dialogue_groups_stop_at_gaps_and_fit_each_lines_generation_budget(self):
        lines = [offline.PendingTranslation(i, str(i), "一句很短的话" if i != 8 else "长" * 80)
                 for i in (0, 1, 3, 4, 5, 6, 7, 8, 9)]
        self.assertEqual([[line.index for line in group] for group in local.dialogue_groups(lines)],
                         [[0, 1], [3, 4, 5, 6], [7], [8], [9]])

    def test_repeated_khmer_for_different_cues_is_not_used_as_a_group_draft(self):
        reply = "[១] នាងបើកទ្វារ។\n[២] នាង បើកទ្វារ។\n[៣] ខ្ញុំនៅផ្ទះ។"
        with patch.object(local, "ollama_response", return_value=reply):
            drafts = local.compact_dialogue_group(("她去开门", "她去关门", "我在家里"), "", "", "zho_Hans")
        self.assertEqual(drafts, (None, None, "ខ្ញុំនៅផ្ទះ។"))

    def test_staged_dialogue_saves_checked_lines_then_finishes_only_pending_lines(self):
        self.project(["我去開門", "早點回家", "明天再說", "明天見"])
        def verified(lines, segments, terms, source, references, *, first_group_only):
            self.assertTrue(first_group_only)
            return {lines[0]: "ខ្ញុំទៅបើកទ្វារ។"}
        with patch.object(local, "checked_contextual_lines", side_effect=verified) as compact, \
                patch.object(local, "translate_chinese_to_khmer", return_value="ស្អែកចាំនិយាយគ្នា។") as large:
            draft = self.editor_batch(mode="dialogue", dialogue_pass="draft", limit=3, source="zho_Hant")
            self.assertEqual(([c["index"] for c in draft["changes"]], draft["next_index"]), ([0], 1))
            large.assert_not_called()
            # An editor fixes one of the outstanding lines between passes.
            data = json.loads(self.path.read_text())
            data["segments"][1].update(original="記得早點回家", translated="ឆាប់ត្រឡប់មកផ្ទះ។", audio="keep.mp3")
            self.path.write_text(json.dumps(data))
            first = self.editor_batch(mode="dialogue", dialogue_pass="final", start_index=1, end_index=2)
            second = self.editor_batch(mode="dialogue", dialogue_pass="final", start_index=2, end_index=3, source="zho_Hant")
            self.assertFalse(first["changes"])
            self.assertEqual(([c["index"] for c in second["changes"]], second["remaining"]), ([2], 1))
            compact.assert_called_once()
            large.assert_called_once_with("明天再說", "記得早點回家", "明天見", (), quick=False, source="zho_Hant",
                                          notes="上文已有译文：ឆាប់ត្រឡប់មកផ្ទះ។", preferred=None)
            self.assertEqual(json.loads(self.path.read_text())["segments"][1]["audio"], "keep.mp3")

    def test_staged_dialogue_resolves_a_context_sensitive_cue_before_drafting_later_lines(self):
        self.project(["您先坐！", "外面很冷", "他们在说话"])
        with patch.dict(local.os.environ), patch.object(local, "cached_model_path") as verifier, \
                patch.object(local, "ollama_response", return_value="សូមលោកអង្គុយសិន។") as ollama:
            local.os.environ.pop("KKD_LOCAL_MODEL", None)
            result = self.editor_batch(mode="dialogue", dialogue_pass="draft", limit=3)

        verifier.assert_not_called()
        ollama.assert_called_once()
        self.assertGreater(ollama.call_args.args[2], local.line_token_budget("您先坐！"))
        self.assertEqual([change["translated"] for change in result["changes"]], ["សូមលោកអង្គុយសិន!"])
        self.assertEqual((result["next_index"], result["more"]), (1, True))

    def test_context_uses_configured_model_or_large_model_when_verifier_is_missing(self):
        self.project(["她打算回家", "她打算买票"])
        with patch.dict(local.os.environ), patch.object(local, "compact_dialogue") as compact_model, \
                patch.object(local, "translate_chinese_to_khmer", return_value="នាងទៅផ្ទះ។") as large, \
                patch.object(local, "cached_model_path", side_effect=FileNotFoundError()) as cache:
            local.os.environ["KKD_LOCAL_MODEL"] = "custom"
            self.editor_batch(mode="dialogue", limit=1)
            cache.assert_not_called()
            del local.os.environ["KKD_LOCAL_MODEL"]
            self.editor_batch(mode="dialogue", limit=1)
            cache.assert_called_once()
            compact_model.assert_not_called()
            self.assertEqual(large.call_count, 2)

    def test_dialogue_checks_require_speaker_weekday_and_evidence_in_both_directions(self):
        self.assertFalse(checks.dialogue_markers_match("我在家", "អ្នកនៅផ្ទះ។"))
        self.assertFalse(checks.dialogue_markers_match("我只是累了", "ប្រហែលជាខ្ញុំហត់"))
        self.assertFalse(checks.dialogue_markers_match("我想去", "ខ្ញុំមិនចង់ទៅទេ"))
        self.assertFalse(checks.dialogue_markers_match("她想去", "ខ្ញុំចង់ទៅ"))
        self.assertFalse(checks.dialogue_agrees("我们走吧", "你们走吧"))
        self.assertFalse(checks.dialogue_agrees("我不想去", "我想去"))
        self.assertIsNotNone(checks.output_problem("今天是星期五", "ថ្ងៃនេះជាថ្ងៃសៅរ៍។"))
        self.assertIsNone(checks.output_problem("今天是週五", "ថ្ងៃនេះជាថ្ងៃសុក្រ។"))
        self.assertIsNone(checks.output_problem("周５下午5点", "ថ្ងៃសុក្រ ម៉ោង៥ល្ងាច។"))
        self.assertIsNotNone(checks.output_problem("周5下午5点", "ថ្ងៃសុក្រ ម៉ោង៤ល្ងាច។"))
        one, two, three = [offline.PendingTranslation(i, str(i), text) for i, text in
                           enumerate(("我们出发", "令牌", "觉得到时候"))]
        drafts = {one: "យើងទៅហើយ។", two: "ប្លាស្ទិក", three: "ដល់ពេលហើយ។"}
        tokenizer = SimpleNamespace(encode=lambda value, out_type: [value])
        with patch.object(checks, "load_translation_model", return_value=(Mock(), tokenizer)), \
                patch.object(checks, "mean_scores", side_effect=[[-1., -1., -2.5], [-2., -6., -3.], [-3., -5., -4.]]), \
                patch.object(checks, "model_candidates", return_value=[(drafts[three], "觉得到时候", -0.6, False)]) as reverse:
            self.assertEqual(checks.verify_dialogue_drafts(drafts, "zho_Hans"), {one: drafts[one], three: drafts[three]})
            self.assertEqual(reverse.call_args.args[0], [drafts[three]])

    def test_spoken_chinese_clock_times_allow_equivalent_khmer_digits_and_preserve_other_numbers(self):
        examples = (
            ("九点走", "ចេញម៉ោង៩។"), ("九点走", "ចេញម៉ោងប្រាំបួន។"), ("下午三點", "ម៉ោង១៥:០០។"),
            ("八點半", "ម៉ោង៨កន្លះ។"), ("凌晨十二点半", "ម៉ោង០០:៣០។"),
            ("七点一刻", "ម៉ោង៧:១៥។"), ("九點30分，A12", "ម៉ោង៩:៣០ A១២។"),
            ("九点去4号门", "ម៉ោង៩ទៅច្រក៤។"),
        )
        for source, khmer in examples:
            with self.subTest(source=source):
                self.assertIsNone(checks.output_problem(source, khmer))
        for source, khmer in (("九点走", "ម៉ោង៨។"), ("九点走", "ម៉ោងប្រាំបី។"), ("九点走", "មាន៩នាក់។"),
                              ("九点走", "ម៉ោង៩:៤៥។"), ("八點半", "ម៉ោង៨។"),
                              ("九点去4号门", "ម៉ោង៩ទៅច្រក២។"), ("九点走", "ម៉ោង៩កន្លះ។")):
            self.assertIsNotNone(checks.output_problem(source, khmer))
        for text in ("有一点累", "两点意见", "三点五倍", "请记住两点", "两点之间的距离"):
            self.assertFalse(checks.written_clocks(text))
        self.assertIn("ម៉ោង៨:៣០", local.dialogue_prompt("八點半", "前一句", "下一句", (), "zho_Hant"))
        self.project(["八點半"])
        with patch.object(local, "compact_dialogue") as small, \
                patch.object(local, "translate_chinese_to_khmer", return_value="ម៉ោង៨កន្លះ។") as strong:
            result = self.editor_batch(mode="dialogue")
        small.assert_not_called()
        strong.assert_called_once()
        self.assertEqual(result["changes"][0]["translated"], "ម៉ោង៨កន្លះ។")

    def test_editor_falls_back_without_downloading_and_keeps_completed_glossary_lines(self):
        self.project(["你好", "快走"])
        with patch.object(checks, "cached_model_path", side_effect=FileNotFoundError("offline model missing")), \
                patch.object(checks, "model_candidates") as infer, \
                patch.object(local, "ollama_response", return_value="ប្រញាប់ទៅ!") as dialogue:
            result = self.editor_batch()
            self.assertEqual(([item["index"] for item in result["changes"]], result["next_index"]), ([0], 1))
            dialogue.assert_not_called()
            result = self.editor_batch(start_index=result["next_index"])
        infer.assert_not_called()
        self.assertEqual([item["translated"] for item in result["changes"]], ["ប្រញាប់ទៅ!"])

    def test_cached_model_needs_only_inference_files_and_never_contacts_the_hub(self):
        offline.cached_model_path.cache_clear()
        self.addCleanup(offline.cached_model_path.cache_clear)
        folder = self.path.parent / "snapshot"
        folder.mkdir()
        for name in offline.MODEL_FILES:
            (folder / name).touch()
        with patch("huggingface_hub.snapshot_download", return_value=str(folder)) as snapshot:
            self.assertEqual(offline.cached_model_path(), str(folder))
            snapshot.assert_called_once_with(offline.MODEL_ID, allow_patterns=list(offline.MODEL_FILES),
                                             local_files_only=True)
            (folder / "model.bin").unlink()
            offline.cached_model_path.cache_clear()
            with self.assertRaises(FileNotFoundError):
                offline.cached_model_path()

    def test_dialogue_finds_installed_large_checkpoint_and_respects_a_configured_model(self):
        self.project(["我们走吧", "他们走了"])
        models = []

        def respond(request, timeout):
            data = json.loads(request.data)
            models.append(data["model"])
            if data["model"] != local.LARGE_MODEL:
                raise local.urllib.error.HTTPError(request.full_url, 404, "missing model", {}, None)
            self.assertTrue(data["raw"])
            self.assertTrue(data["prompt"].endswith("<|extra_0|>"))
            return io.BytesIO(json.dumps({"response": "តោះយើងទៅ។"}).encode())

        with patch.dict(local.os.environ), patch.object(local.urllib.request, "urlopen", side_effect=respond):
            local.os.environ.pop("KKD_LOCAL_MODEL", None)
            with patch.object(local, "MODEL", "kkd-khmer-7b"):
                result = self.editor_batch(mode="repair", end_index=1)
            self.assertEqual(models, [local.COMPACT_MODEL, "kkd-khmer-7b", local.LARGE_MODEL])
            self.assertEqual(len(result["changes"]), 1)
            models.clear()
            local.os.environ["KKD_LOCAL_MODEL"] = "studio-model"
            with patch.object(local, "MODEL", "studio-model"):
                result = self.editor_batch(mode="repair", start_index=1)
            self.assertEqual(models, ["studio-model"])
            self.assertIn("studio-model", result["error"])
            self.assertFalse(result["changes"])

    def test_spoken_cues_keep_delivery_and_glossary_priority_across_tools(self):
        self.project(["救命啊！", "請進！", "快跑！", "这是一根救命绳"])
        self.glossary.write_text(json.dumps({"請進": "សូមអញ្ជើញចូល។"}))
        with patch.object(local, "checked_drafts") as draft:
            result = self.editor_batch(limit=3)
            draft.assert_not_called()
        expected = ["ជួយផង!", "សូមអញ្ជើញចូល!", "រត់ឱ្យលឿន!"]
        self.assertEqual([c["translated"] for c in result["changes"]], expected)
        self.assertEqual(offline.translate_text("救命啊！", "zho_Hant"), expected[0])
        self.assertIsNone(checks.fixed_translation("这是一根救命绳", {}))
        self.assertIsNone(checks.fixed_translation("快跑？", {}))
        self.assertEqual(checks.fixed_translation("小心！", {"小心！": "សូមប្រយ័ត្ន។"}), "សូមប្រយ័ត្ន។")
        preview = gemini.preview_gemini(self.pid, gemini.PreviewOptions(mode="improve", limit=3))
        self.assertEqual([s["suggestion"] for s in preview["suggestions"]], expected)

    def test_ambiguous_replies_use_bilingual_scene_context_instead_of_reusing_a_different_scene(self):
        self.project(["好啊", "好啊", "我們一起去吧", "好啊", "你又騙我了", "好啊"])
        data = json.loads(self.path.read_text())
        for row in data["segments"]:
            row["speaker"] = "A"
        for i in (0, 1, 2, 4):
            data["segments"][i]["translated"] = {2: "តោះយើងទៅជាមួយគ្នា។", 4: "អ្នកកុហកខ្ញុំទៀតហើយ។"}.get(i, "បានតើ។")
        self.path.write_text(json.dumps(data))
        with patch.object(local, "checked_drafts") as fast, \
                patch.object(local, "ollama_response", side_effect=["បានតើ។", "ល្អណាស់!"]) as model:
            first = self.editor_batch(source="zho_Hant")
            second = self.editor_batch(source="zho_Hant", start_index=first["next_index"])
        fast.assert_not_called()
        self.assertEqual([c["translated"] for r in (first, second) for c in r["changes"]], ["បានតើ។", "ល្អណាស់!"])
        prompts = [call.args[1] for call in model.call_args_list]
        self.assertTrue(all("本句说话人：A" in prompt for prompt in prompts))
        self.assertIn("上文已有译文：តោះយើងទៅជាមួយគ្នា។", prompts[0])
        self.assertIn("上文已有译文：អ្នកកុហកខ្ញុំទៀតហើយ។", prompts[1])

    def test_project_name_examples_cross_batches_but_respect_speaker_conflicts_and_glossary(self):
        self.project(["道旋", "道旋", "道旋", "三天后", "道旋回来了", "道旋回来了"])
        rows = json.loads(self.path.read_text())["segments"]
        for i, row in enumerate(rows):
            row["speaker"] = "B" if i in (2, 5) else "A"
        rows[0]["translated"] = rows[1]["translated"] = "ដាវសួន"
        rows[2]["translated"] = "តាវសៀន"
        rows[3]["translated"] = "បីថ្ងៃក្រោយមក។"
        self.path.write_text(json.dumps({"id": self.pid, "segments": rows}))
        lines = list(offline.pending_translations(rows))
        self.assertEqual(checks.wording_references(rows, lines, {}), {4: (("道旋", "ដាវសួន"),), 5: ()})
        self.assertEqual(checks.wording_references(rows, lines, {"道旋": "តាវសួន"})[4], ())
        with patch.object(local, "checked_drafts", return_value={"道旋回来了": "តាវសៀនត្រឡប់មកវិញហើយ។"}), \
                patch.object(local, "ollama_response", return_value="ដាវសួនត្រឡប់មកវិញហើយ។") as model:
            self.assertEqual(self.editor_batch(start_index=4, limit=1)["changes"][0]["index"], 4)
        self.assertIn("道旋 → ដាវសួន", model.call_args.args[1])
        rows[1]["translated"] = "តាវសៀន"
        self.assertEqual(checks.wording_references(rows, lines, {})[4], ())
        for row in rows[:3]:
            row["translated"] = "ដាវសួន"
        rows[5]["speaker"] = "C"
        self.assertEqual(checks.wording_references(rows, lines, {})[5], (("道旋", "ដាវសួន"),))

    def test_fast_routes_word_spaced_dialogue_and_rechecks_the_speaker_before_saving(self):
        self.project(["我来帮你。", "太阳出来了"])
        def drafts(texts, source):
            project = json.loads(self.path.read_text())
            project["segments"][1]["speaker"] = "Another character"
            self.path.write_text(json.dumps(project))
            return dict(zip(texts, ["ខ្ញុំ មក ជួយ អ្នក។", "ថ្ងៃរះហើយ។"], strict=True))
        with patch.object(local, "checked_drafts", side_effect=drafts), \
                patch.object(local, "ollama_response", return_value="ខ្ញុំមកជួយអ្នក។") as model:
            batch = self.editor_batch()
        model.assert_called_once()
        self.assertEqual([c["index"] for c in batch["changes"]], [0])
        self.assertEqual((batch["next_index"], batch["remaining"]), (1, 1))

    def test_spoken_idioms_and_unresolved_forms_of_address_do_not_save_literal_drafts(self):
        self.project(["今日欠你一份人情。", "您和我聊", "我老王欠你个天大的人情", "救人要緊！"])
        with patch.object(local, "checked_drafts") as fast:
            initial = self.editor_batch()
            fast.assert_not_called()
        self.assertEqual(initial["next_index"], 1)
        self.assertEqual([c["translated"] for c in initial["changes"]], ["ថ្ងៃនេះ ខ្ញុំជំពាក់គុណអ្នកហើយ។"])

        replies = ["លោក/អ្នកសូមជជែកទៅកាន់ខ្ញុំ", "សូមលោកនិយាយជាមួយខ្ញុំផង។",
                   "ខ្ញុំ ឡូវ៉ាង ជំនួសប្រាក់អ្នកយ៉ាងធំណាស់។", "ខ្ញុំ ឡូវ៉ាង ជំពាក់គុណអ្នកខ្លាំងណាស់។"]
        with patch.object(local, "ollama_response", side_effect=replies) as model:
            result = self.editor_batch(mode="repair")
        self.assertEqual([c["translated"] for c in result["changes"]], [replies[1], replies[3], "ត្រូវជួយគេសិន!"])
        self.assertIn("one form of address", model.call_args_list[1].args[1])
        self.assertIn("owing someone a favor", model.call_args_list[3].args[1])
        self.assertIsNone(checks.output_problem("编号3/4", "លេខ ៣/៤"))
        self.assertIsNotNone(checks.output_problem("你敢吗？", "អ្នកហ៊ានទេឬទេ?"))

    def test_split_dialogue_uses_same_scene_context_without_crossing_a_long_pause(self):
        self.project(["很久以前", "钱交了吗", "父亲留下的钱够了", "只要等到明天", "我们就走", "后来的事"])
        project = json.loads(self.path.read_text())
        for row, start in zip(project["segments"], [0, 20, 22, 24, 26, 40], strict=True):
            row.update(start=start, end=start + 1)
        self.path.write_text(json.dumps(project))
        with patch.object(local, "checked_drafts") as fast, \
                patch.object(local, "ollama_response", side_effect=["ឱ្យតែចាំដល់ស្អែក", "យើងនឹងទៅហើយ។"]) as model:
            result = self.editor_batch(start_index=3, end_index=5)
            continued = self.editor_batch(start_index=result["next_index"], end_index=5)
        fast.assert_not_called()
        prompt = model.call_args_list[0].args[1]
        self.assertIn("更早上文：钱交了吗", prompt)
        self.assertIn("下一句：我们就走", prompt)
        self.assertNotIn("后来的事", prompt)
        self.assertEqual(result["changes"][0]["translated"], "ឱ្យតែចាំដល់ស្អែក")
        self.assertIn("上文已有译文：ឱ្យតែចាំដល់ស្អែក", model.call_args_list[1].args[1])
        self.assertEqual([c["index"] for c in continued["changes"]], [4])

    def test_offline_preview_and_batch_both_reject_a_truncated_line(self):
        self.project(["我明天回家"])
        with patch.object(offline, "model_candidates", return_value=[("我明天回家", "ខ្ញុំស្អែក", None, True)]):
            batch = offline.translate_project(self.pid, limit=1)
            self.assertEqual((batch["translated_now"], batch["remaining"]), (0, 1))
            self.assertIn("complete", batch["error"])
            with self.assertRaises(offline.HTTPException) as error:
                offline.preview_translation(self.pid, "0")
            self.assertEqual(error.exception.status_code, 502)

    def test_quality_checks_distinguish_commands_questions_and_written_quantities(self):
        self.assertIsNotNone(checks.output_problem("别开门！", "សូមបើកទ្វារ!"))
        self.assertIsNone(checks.output_problem("别走！", "នៅទីនេះសិន!"))
        self.assertIsNone(checks.output_problem("别开门！", "កុំបើកទ្វារ!"))
        self.assertIsNotNone(checks.output_problem("你想去嗎？", "អ្នកចង់ទៅ។"))
        self.assertIsNone(checks.output_problem("你想去嗎？", "ចង់ទៅទេ?"))
        self.assertIsNone(checks.output_problem("六岁", "អាយុ៦ឆ្នាំ"))
        self.assertIsNone(checks.output_problem("上品三十四件", "ថ្នាក់ខ្ពស់ចំនួន ៣៤ គ្រឿង"))
        self.assertIsNone(checks.output_problem("传你五亿", "ផ្ទេរទ្រព្យ ៥០០ លានឱ្យ"))
        self.assertIsNotNone(checks.output_problem("三十四件", "ចំនួន ៤៣ គ្រឿង"))
        self.assertIsNone(checks.output_problem("等3天", "ចាំបីថ្ងៃ។"))
        self.assertIsNotNone(checks.output_problem("等3天", "ចាំដប់បីថ្ងៃ។"))
        self.assertIsNotNone(checks.output_problem("六岁，编号A12", "អាយុ៦ឆ្នាំ លេខ A១៣"))
        self.project(["别开门！"])
        with patch.object(local, "ollama_response", side_effect=["បើកទ្វារ!", "កុំបើកទ្វារ!"]) as send:
            self.assertEqual(self.editor_batch(mode="dialogue", dialogue_pass="final")["changes"][0]["translated"], "កុំបើកទ្វារ!")
            self.assertIn("forbids", send.call_args.args[1])

    def test_gemini_retries_only_ambiguous_indexes_with_the_same_context_and_terms(self):
        self.project(["师父来了", "你要进来吗？", "请师父坐", "今天是周五"])
        data = json.loads(self.path.read_text())
        data["segments"][0].update(translated="លោកគ្រូមកដល់ហើយ។", speaker="A", audio="keep.mp3")
        self.path.write_text(json.dumps(data))
        self.glossary.write_text(json.dumps({"师父": "លោកគ្រូ"}))
        def reply(items):
            return SimpleNamespace(parsed=gemini.TranslationResult(translations=[
                gemini.TranslationItem(index=i, khmer=km) for i, km in items]))
        good = "ថ្ងៃនេះជាថ្ងៃសុក្រ។"
        results = [
            reply([(1, "អ្នកចង់ចូលមក។"), (2, "សូមអង្គុយ។"), (3, good), (2, "សូមលោកគ្រូអង្គុយ។")]),
            reply([(1, "ចង់ចូលមកទេ?"), (2, "សូមអង្គុយ។"), (3, "ប្តូរ")]),
        ]
        with patch.dict(gemini.os.environ, {"GEMINI_API_KEY": "test"}), patch("google.genai.Client"), \
                patch.object(gemini, "generate_with_backoff", side_effect=results) as send:
            result = gemini.preview_gemini(self.pid, gemini.PreviewOptions(mode="missing"))
        first, retry = [json.loads(c.kwargs["contents"][1])["lines"] for c in send.call_args_list]
        self.assertEqual([line["index"] for line in retry], [1, 2])
        self.assertEqual(first[0]["nearby_dialogue"][0]["khmer"], "លោកគ្រូមកដល់ហើយ។")
        for left, right in zip(first[:2], retry, strict=True):
            self.assertEqual(left, {k: v for k, v in right.items() if k != "correction"})
        self.assertEqual(retry[1]["preferred_terms"], {"师父": "លោកគ្រូ"})
        self.assertEqual([(s["index"], s["suggestion"]) for s in result["suggestions"]], [(1, "ចង់ចូលមកទេ?"), (3, good)])
        self.assertIn("glossary", result["skipped"][0]["reason"])
        self.assertEqual(json.loads(self.path.read_text()), data)
