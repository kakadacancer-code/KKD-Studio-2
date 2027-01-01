import asyncio
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai_voice_only_export as export
import dubbing_api as dubbing
import kkd_edge_tts_retry as retry
import review_api as review
import transcription_api as subtitles
import translation_api as translation
import voice_tuning_api as tuning
import services.voice_gender as gender
import services.voice_metadata as metadata


class VoiceGenderTest(unittest.TestCase):
    pid = "abcdef123456"
    male = "km-KH-PisethNeural"
    female = "km-KH-SreymomNeural"

    @classmethod
    def setUpClass(cls):
        cls.mp3 = subprocess.check_output([
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.2",
            "-ar", "24000", "-f", "mp3", "pipe:1",
        ])

    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = folder / f"{self.pid}.json"
        self.voices = folder / self.pid / "voices"
        self.voices.mkdir(parents=True)
        self.enterContext(patch.object(dubbing, "PROJECTS", folder))
        self.enterContext(patch.object(dubbing, "MEDIA", folder))
        self.enterContext(patch.object(subtitles, "PROJECTS", folder))
        self.enterContext(patch.object(review, "PROJECTS", folder))
        self.enterContext(patch.object(review, "MEDIA", folder))
        self.enterContext(patch.object(translation, "PROJECTS", folder))
        self.enterContext(patch.object(retry, "wait_for_request_slot", new_callable=AsyncMock))

    def write(self, segments, **extra):
        self.path.write_text(json.dumps({"id": self.pid, "segments": segments, **extra}))

    def read(self):
        return json.loads(self.path.read_text())

    def row(self, segment_id, speaker, voice=None, **extra):
        row = {
            "id": segment_id,
            "start": int(segment_id) if segment_id.isdigit() else 0,
            "end": (int(segment_id) if segment_id.isdigit() else 0) + 1,
            "original": "你好",
            "translated": "សួស្តី",
            "speaker": speaker,
            "voice": voice or self.male,
        }
        row.update(extra)
        return row

    def provider(self, calls):
        def factory(*, text, voice, rate):
            async def save(path, metadata=None):
                calls.append((text, voice, rate))
                Path(path).write_bytes(self.mp3)
            return SimpleNamespace(save=save)
        return factory

    def test_save_subtitles_applies_character_gender_to_every_line_and_clears_old_audio(self):
        segments = [
            self.row("1", "Alice", audio="/media/x/voices/old.mp3", tts_key="old"),
            self.row("2", "Alice", audio="/media/x/voices/old.mp3", tts_key="old"),
            self.row("3", "Bob", audio="/media/x/voices/bob.mp3",
                     tts_key=metadata.voice_key("សួស្តី", self.male, 0)),
        ]
        self.write(segments)
        incoming = [
            {**segments[0], "gender": "female"},
            {**segments[1], "gender": "female"},
            {**segments[2], "gender": "male"},
        ]

        result = subtitles.update_subtitles(
            self.pid, subtitles.SubtitleUpdate(segments=incoming)
        )

        self.assertEqual(result["speaker_genders"], {"Alice": "female", "Bob": "male"})
        alice = result["segments"][:2]
        for row in alice:
            self.assertEqual((row["gender"], row["voice"]), ("female", self.female))
            self.assertNotIn("audio", row)
            self.assertNotIn("tts_key", row)
        bob = result["segments"][2]
        self.assertEqual((bob["gender"], bob["voice"]), ("male", self.male))
        self.assertEqual(bob["audio"], "/media/x/voices/bob.mp3")
        self.assertEqual(self.read()["speaker_genders"], {"Alice": "female", "Bob": "male"})

    def test_conflicting_gender_on_same_new_character_is_rejected_without_saving(self):
        self.write([])
        before = self.path.read_text()
        incoming = [
            self.row("1", "New Character", gender="male"),
            self.row("2", "New Character", gender="female"),
        ]
        with self.assertRaises(subtitles.HTTPException) as error:
            subtitles.update_subtitles(
                self.pid, subtitles.SubtitleUpdate(segments=incoming)
            )
        self.assertEqual(error.exception.status_code, 400)
        self.assertIn("same gender", error.exception.detail)
        self.assertEqual(self.path.read_text(), before)

    def test_generation_enforces_gender_voice_and_ignores_stale_voice_map(self):
        self.write([
            self.row("1", "Alice", voice=self.male, gender="female"),
            self.row("2", "Bob", voice=self.female, gender="male"),
        ], speaker_genders={"Alice": "female", "Bob": "male"})
        calls = []
        with patch.object(retry, "OriginalCommunicate", side_effect=self.provider(calls)):
            result = asyncio.run(dubbing.generate_next_voices(
                self.pid,
                dubbing.DubRequest(voices={"Alice": self.male, "Bob": self.female}),
            ))

        self.assertIsNone(result["error"])
        self.assertEqual((result["generated"], result["ready"], result["remaining"]), (2, 2, 0))
        self.assertEqual([voice for _, voice, _ in calls], [self.female, self.male])
        self.assertEqual([row["voice"] for row in result["segments"]], [self.female, self.male])

    def test_gender_endpoint_updates_character_and_placeholder_lines_consistently(self):
        self.write([
            self.row("1", "Alice", voice=self.male, audio="/media/x/voices/old.mp3", dub_seconds=1.2),
            self.row("2", "Alice", voice=self.male, audio="/media/x/voices/old.mp3", dub_seconds=1.2),
            self.row("3", "Speaker 1", voice=self.male, audio="/media/x/voices/old.mp3", dub_seconds=1.2),
            self.row("4", "Speaker 1", voice=self.male, audio="/media/x/voices/old.mp3", dub_seconds=1.2),
        ])

        updated = dubbing.update_speaker_gender(
            self.pid, dubbing.GenderUpdate(gender="female", speaker="Alice")
        )
        self.assertEqual(set(updated["changed"]), {"1", "2"})
        for row in updated["segments"][:2]:
            self.assertEqual((row["gender"], row["voice"]), ("female", self.female))
            self.assertNotIn("audio", row)
        for row in updated["segments"][2:]:
            self.assertNotIn("gender", row)
            self.assertEqual(row["voice"], self.male)
            self.assertIn("audio", row)
        self.assertEqual(self.read()["speaker_genders"], {"Alice": "female"})

        updated = dubbing.update_speaker_gender(
            self.pid, dubbing.GenderUpdate(gender="female", speaker="Speaker 1")
        )
        self.assertEqual(set(updated["changed"]), {"3", "4"})
        for row in updated["segments"][2:]:
            self.assertEqual((row["gender"], row["voice"]), ("female", self.female))
            self.assertNotIn("audio", row)
        self.assertEqual(self.read()["speaker_genders"], {"Alice": "female"})

        updated = dubbing.update_speaker_gender(
            self.pid, dubbing.GenderUpdate(gender="male", segment_id="3")
        )
        self.assertEqual(updated["changed"], ["3"])
        self.assertEqual(updated["segments"][2]["gender"], "male")
        self.assertEqual(updated["segments"][2]["voice"], self.male)
        self.assertEqual(updated["segments"][3]["gender"], "female")
        self.assertEqual(updated["segments"][3]["voice"], self.female)

        with self.assertRaises(dubbing.HTTPException) as error:
            dubbing.update_speaker_gender(
                self.pid, dubbing.GenderUpdate(gender="female", speaker="Nobody")
            )
        self.assertEqual(error.exception.status_code, 404)
        with self.assertRaises(dubbing.HTTPException) as error:
            dubbing.update_speaker_gender(
                self.pid, dubbing.GenderUpdate(gender="robot", speaker="Alice")
            )
        self.assertEqual(error.exception.status_code, 400)

    def test_line_regeneration_uses_character_gender_and_can_change_it(self):
        self.write([
            self.row("1", "Alice", voice=self.female, gender="female"),
            self.row("2", "Alice", voice=self.female, gender="female"),
        ], speaker_genders={"Alice": "female"})
        calls = []
        with patch.object(retry, "OriginalCommunicate", side_effect=self.provider(calls)):
            result = asyncio.run(tuning.regenerate_dialogue_line(
                self.pid, "1", tuning.VoiceSettings(voice=self.male, rate=5)
            ))
        self.assertEqual(calls[-1][1], self.female)
        self.assertEqual(calls[-1][2], "+5%")
        self.assertEqual(result["segment"]["voice"], self.female)

        with patch.object(retry, "OriginalCommunicate", side_effect=self.provider(calls)), \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            result = asyncio.run(tuning.regenerate_dialogue_line(
                self.pid, "2", tuning.VoiceSettings(gender="male", rate=0)
            ))
        self.assertEqual(calls[-1][1], self.male)
        segments = result["segments"]
        self.assertEqual({(row["gender"], row["voice"]) for row in segments}, {("male", self.male)})
        self.assertNotIn("audio", segments[0])
        self.assertTrue(segments[1].get("audio"))
        self.assertEqual(self.read()["speaker_genders"], {"Alice": "male"})

    def test_export_rejects_audio_with_the_wrong_character_voice(self):
        project = {
            "id": self.pid,
            "segments": [{
                **self.row("1", "Alice", voice=self.male, gender="female"),
                "audio": f"/media/{self.pid}/voices/old.mp3",
                "tts_key": metadata.voice_key("សួស្តី", self.male, 0),
            }],
        }
        with self.assertRaises(ValueError) as error:
            export.write_voice_track(project, 5, self.path.with_suffix(".f32"))
        self.assertIn("matching character voice", str(error.exception))

    def test_sync_repairs_legacy_named_characters_without_touching_placeholder_lines(self):
        old_clip = {"audio": f"/media/{self.pid}/voices/old.mp3", "dub_seconds": 1.2}
        project = {
            "id": self.pid,
            "speaker_genders": {"Alice": "robot"},
            "segments": [
                self.row("1", "Alice", voice=self.female, **old_clip),
                self.row("2", "Alice", voice=self.male, **old_clip),
                self.row("3", "Speaker 1", voice=self.female, **old_clip),
                self.row("4", "Speaker 1", voice=self.male, **old_clip),
            ],
        }
        gender.sync_project_genders(project)

        self.assertEqual(project["speaker_genders"], {"Alice": "female"})
        self.assertEqual(
            [(row["gender"], row["voice"]) for row in project["segments"][:2]],
            [("female", self.female), ("female", self.female)],
        )
        self.assertIn("audio", project["segments"][0])
        self.assertNotIn("audio", project["segments"][1])
        # Legacy placeholder rows without explicit gender keep their saved voices.
        self.assertEqual(
            [(row.get("gender"), row["voice"]) for row in project["segments"][2:]],
            [(None, self.female), (None, self.male)],
        )
        self.assertTrue(all("audio" in row for row in project["segments"][2:]))

    def test_replacing_character_lines_with_explicit_gender_updates_the_map(self):
        self.write([
            self.row("1", "Alice", voice=self.female, gender="female"),
        ], speaker_genders={"Alice": "female"})

        result = subtitles.update_subtitles(
            self.pid,
            subtitles.SubtitleUpdate(segments=[
                self.row("2", "Alice", voice=self.female, gender="male"),
            ]),
        )

        self.assertEqual(result["speaker_genders"], {"Alice": "male"})
        row = result["segments"][0]
        self.assertEqual((row["gender"], row["voice"]), ("male", self.male))

    def test_renaming_a_character_keeps_the_remaining_lines_and_new_character_gender(self):
        segments = [
            self.row("1", "Alice", voice=self.female, gender="female"),
            self.row("2", "Alice", voice=self.female, gender="female"),
        ]
        self.write(segments, speaker_genders={"Alice": "female"})
        incoming = [
            {**segments[0]},
            {**segments[1], "speaker": "Bob", "gender": "male"},
        ]

        result = subtitles.update_subtitles(
            self.pid, subtitles.SubtitleUpdate(segments=incoming)
        )

        self.assertEqual(result["speaker_genders"], {"Alice": "female", "Bob": "male"})
        alice, bob = result["segments"]
        self.assertEqual((alice["gender"], alice["voice"]), ("female", self.female))
        self.assertEqual((bob["gender"], bob["voice"]), ("male", self.male))

    def test_gender_change_clears_old_clip_and_blocks_render_until_new_voice(self):
        self.voices.joinpath("old.mp3").write_bytes(self.mp3)
        self.write([
            self.row(
                "1",
                "Speaker 1",
                voice=self.male,
                audio=f"/media/{self.pid}/voices/old.mp3",
                tts_key=metadata.voice_key("សួស្តី", self.male, 0),
            ),
        ])

        updated = dubbing.update_speaker_gender(
            self.pid, dubbing.GenderUpdate(gender="female", speaker="Speaker 1")
        )

        self.assertEqual(updated["segments"][0]["voice"], self.female)
        self.assertNotIn("audio", updated["segments"][0])
        with self.assertRaises(dubbing.HTTPException) as error:
            dubbing.render_dubbed(
                self.pid, dubbing.RenderRequest(include_original_audio=False)
            )
        self.assertEqual(error.exception.status_code, 409)
        self.assertIn("Missing voice clips", error.exception.detail)

    def test_review_clears_stale_clip_and_render_revision_tracks_gender_changes(self):
        self.write([
            self.row("1", "Alice", voice=self.male, **{
                "audio": f"/media/{self.pid}/voices/old.mp3",
                "tts_key": metadata.voice_key("សួស្តី", self.male, 0),
                "gender": "female",
            }),
        ])
        review_result = review.dubbing_review(self.pid)
        self.assertEqual(review_result["items"][0]["status"], "Generate voice")

        project = {
            "id": self.pid,
            "video": "/media/x/source.mp4",
            "speaker_genders": {"Alice": "female"},
            "segments": [self.row("1", "Alice", voice=self.female, gender="female")],
        }
        before = dubbing.render_revision(project)
        project["speaker_genders"]["Alice"] = "male"
        self.assertNotEqual(before, dubbing.render_revision(project))

    def test_translation_load_returns_synced_character_genders(self):
        self.write([
            self.row("1", "Alice", voice=self.male, gender="female"),
        ])

        project = translation.load_project(self.pid)

        self.assertEqual(project["speaker_genders"], {"Alice": "female"})
        row = project["segments"][0]
        self.assertEqual((row["gender"], row["voice"]), ("female", self.female))
