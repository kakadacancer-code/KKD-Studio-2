import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import call, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import transcription_api as transcription


class TranscriptionModelTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        transcription.get_model.cache_clear()
        self.addCleanup(transcription.get_model.cache_clear)

    def snapshot(self, name, *, tokenizer=True):
        path = self.root / name
        path.mkdir()
        for file in ("config.json", "model.bin", "vocabulary.txt"):
            (path / file).touch()
        if tokenizer:
            (path / "tokenizer.json").touch()
        return path

    def test_complete_cache_loads_without_an_online_request(self):
        path = self.snapshot("cached")
        with patch.object(transcription, "download_model", return_value=str(path)) as resolve, \
                patch.object(transcription, "WhisperModel") as model:
            self.assertIs(transcription.get_model("base"), model.return_value)
            self.assertIs(transcription.get_model("base"), model.return_value)
        resolve.assert_called_once_with("base", local_files_only=True)
        model.assert_called_once_with(str(path), device="cpu", compute_type="int8", local_files_only=True)

    def test_incomplete_cache_attempts_to_download_missing_files(self):
        partial = self.snapshot("partial", tokenizer=False)
        complete = self.snapshot("complete")
        with patch.object(transcription, "download_model", side_effect=[str(partial), str(complete)]) as resolve, \
                patch.object(transcription, "WhisperModel") as model:
            transcription.get_model("small")
        self.assertEqual(resolve.call_args_list, [call("small", local_files_only=True), call("small")])
        self.assertEqual(model.call_args.args[0], str(complete))

    def test_failed_first_download_reports_the_missing_model_and_can_be_retried(self):
        path = self.snapshot("complete")
        with patch.object(transcription, "download_model", side_effect=[
            transcription.LocalEntryNotFoundError("No cache"),
            ConnectionError("Server disconnected without sending a response."),
            str(path),
        ]), patch.object(transcription, "WhisperModel") as model:
            with self.assertLogs(transcription.logger, level="WARNING"), \
                    self.assertRaises(transcription.HTTPException) as failure:
                transcription.get_model("tiny")
            self.assertEqual(failure.exception.status_code, 503)
            self.assertIn("Whisper tiny model", failure.exception.detail)
            model.assert_not_called()
            self.assertIs(transcription.get_model("tiny"), model.return_value)
