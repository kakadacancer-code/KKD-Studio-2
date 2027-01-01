import asyncio
import json
import math
import struct
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import dubbing_api as dubbing
import kkd_edge_tts_retry as retry
import services.voice_gender as gender
from services.voice_gender_detection import (
    detect_gender_from_samples,
    detect_segment_genders,
)


def tone_audio(frequencies, sample_rate=16000):
    data = bytearray()
    for frequency in frequencies:
        for index in range(sample_rate):
            t = index / sample_rate
            value = sum(math.sin(2 * math.pi * frequency * harmonic * t) / harmonic
                        for harmonic in (1, 2, 3, 4)) / 2
            data.extend(struct.pack("<h", int(value * 30000)))
    return bytes(data)


def make_movie(path, frequencies):
    wav = path.with_suffix(".wav")
    with wave.open(str(wav), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(tone_audio(frequencies))
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", f"color=s=32x32:r=5:d={len(frequencies)}",
            "-i", str(wav), "-shortest",
            "-c:v", "libx264", "-c:a", "aac", str(path),
        ],
        check=True,
    )
    wav.unlink()


class VoiceGenderDetectionTest(unittest.TestCase):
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
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.projects = self.folder / "projects"
        self.media = self.folder / "media"
        self.projects.mkdir()
        self.voices = self.media / self.pid / "voices"
        self.voices.mkdir(parents=True)
        self.path = self.projects / f"{self.pid}.json"
        self.enterContext(patch.object(dubbing, "PROJECTS", self.projects))
        self.enterContext(patch.object(dubbing, "MEDIA", self.media))
        self.enterContext(patch.object(retry, "wait_for_request_slot", new_callable=AsyncMock))

    def test_pitch_separates_male_and_female_voices(self):
        sample_rate = 16000
        for frequency, expected in ((110, "male"), (130, "male"), (220, "female"), (280, "female")):
            t = np.arange(sample_rate, dtype=np.float32) / sample_rate
            signal = sum(np.sin(2 * np.pi * frequency * harmonic * t) / harmonic
                         for harmonic in (1, 2, 3, 4))
            self.assertEqual(detect_gender_from_samples(signal, sample_rate), expected)

    def test_movie_windows_detect_each_speaker_gender(self):
        movie = self.media / self.pid / "movie.mp4"
        make_movie(movie, (110, 220, 130, 260))
        segments = [
            {"start": 0.1, "end": 0.9},
            {"start": 1.1, "end": 1.9},
            {"start": 2.1, "end": 2.9},
            {"start": 3.1, "end": 3.9},
        ]
        self.assertEqual(
            detect_segment_genders(movie, segments),
            ["male", "female", "male", "female"],
        )

    def test_voice_generation_auto_matches_movie_gender_even_after_manual_override(self):
        movie = self.media / self.pid / "movie.mp4"
        make_movie(movie, (220, 110))
        rows = [
            {"id": "1", "start": 0.1, "end": 0.9, "original": "你好",
             "translated": "សួស្តី", "speaker": "Speaker 1", "voice": self.male},
            {"id": "2", "start": 1.1, "end": 1.9, "original": "你好",
             "translated": "សួស្តី", "speaker": "Speaker 1", "voice": self.male},
        ]
        self.path.write_text(json.dumps({
            "id": self.pid,
            "video": f"/media/{self.pid}/movie.mp4",
            "segments": rows,
        }))
        calls = []

        def provider(*, text, voice, rate):
            async def save(path, metadata=None):
                calls.append((text, voice, rate))
                Path(path).write_bytes(self.mp3)
            return SimpleNamespace(save=save)

        with patch.object(retry, "OriginalCommunicate", side_effect=provider):
            result = asyncio.run(dubbing.generate_next_voices(self.pid, dubbing.DubRequest()))

        self.assertIsNone(result["error"])
        self.assertEqual([voice for _, voice, _ in calls], [self.female, self.male])
        self.assertEqual(
            [(row["gender"], row["voice"]) for row in result["segments"]],
            [("female", self.female), ("male", self.male)],
        )
        saved = json.loads(self.path.read_text())
        self.assertEqual(
            [row["gender_source"] for row in saved["segments"]],
            ["detected", "detected"],
        )

        # A saved manual choice cannot override the movie voice actor.
        dubbing.update_speaker_gender(
            self.pid, dubbing.GenderUpdate(gender="female", segment_id="2")
        )
        self.assertEqual(
            json.loads(self.path.read_text())["segments"][1]["gender_source"],
            "manual",
        )
        with patch.object(retry, "OriginalCommunicate", side_effect=provider):
            result = asyncio.run(dubbing.generate_next_voices(self.pid, dubbing.DubRequest()))
        self.assertIsNone(result["error"])
        self.assertEqual(result["segments"][1]["gender"], "male")
        self.assertEqual(result["segments"][1]["voice"], self.male)
        self.assertEqual(result["segments"][1]["gender_source"], "detected")
        self.assertTrue(all(row.get("audio") for row in result["segments"]))

    def test_named_character_auto_follows_movie_even_with_saved_gender_map(self):
        movie = self.media / self.pid / "movie.mp4"
        make_movie(movie, (220, 220))
        rows = [
            {"id": "1", "start": 0.1, "end": 0.9, "original": "你好",
             "translated": "សួស្តី", "speaker": "Alice", "gender": "male",
             "voice": self.male},
            {"id": "2", "start": 1.1, "end": 1.9, "original": "你好",
             "translated": "សួស្តី", "speaker": "Alice", "voice": self.male},
        ]
        self.path.write_text(json.dumps({
            "id": self.pid,
            "video": f"/media/{self.pid}/movie.mp4",
            "speaker_genders": {"Alice": "male"},
            "segments": rows,
        }))
        calls = []

        def provider(*, text, voice, rate):
            async def save(path, metadata=None):
                calls.append((text, voice, rate))
                Path(path).write_bytes(self.mp3)
            return SimpleNamespace(save=save)

        with patch.object(retry, "OriginalCommunicate", side_effect=provider):
            result = asyncio.run(dubbing.generate_next_voices(self.pid, dubbing.DubRequest()))

        self.assertIsNone(result["error"])
        self.assertTrue(calls)
        self.assertEqual({voice for _, voice, _ in calls}, {self.female})
        self.assertEqual(
            [(row["gender"], row["voice"]) for row in result["segments"]],
            [("female", self.female), ("female", self.female)],
        )
        self.assertTrue(all(row.get("audio") for row in result["segments"]))
        self.assertEqual(json.loads(self.path.read_text())["speaker_genders"], {"Alice": "female"})


if __name__ == "__main__":
    unittest.main()
