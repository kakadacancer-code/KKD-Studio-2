import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ai_voice_only_export as renderer


def ffmpeg(*args):
    return subprocess.check_output(["ffmpeg", "-v", "error", "-y", *args])


class DubbedSoundtrackTest(unittest.TestCase):
    def test_resampling_and_multi_stage_tempo_match_ffmpeg(self):
        with tempfile.TemporaryDirectory() as temp:
            voice = Path(temp) / "stereo.wav"
            ffmpeg("-f", "lavfi", "-i", "aevalsrc=sin(311*2*PI*t)|sin(673*2*PI*t):s=44100:d=1.2", voice)
            reference = ffmpeg("-i", voice, *renderer.PCM_FORMAT, "-")
            speed = 2.3
            fitted = subprocess.run(
                ["ffmpeg", "-v", "error", *renderer.PCM_FORMAT, "-i", "-", "-af", renderer.tempo_chain(speed),
                 *renderer.PCM_FORMAT, "-"], input=reference, capture_output=True, check=True,
            ).stdout
            with patch.object(renderer, "ffmpeg", side_effect=AssertionError("Unexpected subprocess")):
                samples = renderer.decode_voice(voice)
                np.testing.assert_allclose(samples, np.frombuffer(reference, dtype="<i2"), atol=1, rtol=0)
                output = renderer.speed_up_voice(samples, speed)
                np.testing.assert_allclose(output, np.frombuffer(fitted, dtype="<i2"), atol=2, rtol=0)

    def test_voice_only_export_rejects_a_clip_from_older_dialogue(self):
        project = {"id": "123456abcdef", "segments": [
            {"start": 0, "end": 1, "original": "你好", "translated": "សួស្តី",
             "audio": "old.mp3", "tts_key": "previous-voice-key"},
        ]}
        with tempfile.TemporaryDirectory() as temp, self.assertRaisesRegex(ValueError, "edited subtitle 1"):
            renderer.write_voice_track(project, 1, Path(temp) / "track.f32")

    def test_voice_tails_and_background_across_30_second_boundary(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(renderer, "MEDIA", Path(temp)):
            pid = "123456abcdef"
            folder = Path(temp) / pid
            folder.mkdir()
            video = folder / "video.mp4"
            voice = folder / "voice.wav"
            music = folder / "music.wav"
            ffmpeg("-f", "lavfi", "-i", "sine=frequency=320:duration=34", music)
            ffmpeg("-f", "lavfi", "-i", "color=s=32x32:r=3:d=34", "-f", "lavfi", "-i",
                   "sine=frequency=160:duration=34", "-c:v", "libx264", "-c:a", "aac", video)
            # The second tone identifies the end of the spoken line after tempo fitting.
            ffmpeg("-f", "lavfi", "-i", "sine=frequency=500:duration=1", "-f", "lavfi", "-i",
                   "sine=frequency=1000:duration=1", "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1",
                   "-ar", "24000", voice)
            rows = [{"start": start, "end": start + 0.35, "audio": f"/media/{pid}/voice.wav"}
                    for start in (29.45, 30.45)]
            rows[-1]["end"] = 33.3
            project = {"id": pid, "video": f"/media/{pid}/video.mp4", "segments": rows}
            for original, mode in [(False, "replace"), (True, "replace"), (True, "separate")]:
                with self.subTest(original=original, mode=mode):
                    output = folder / "output.mp4"
                    # Exercise the separated-stem mix without running the Demucs model.
                    with patch.object(renderer, "separate_stems", side_effect=lambda pid, src, wav: (wav, music)):
                        renderer.export_soundtrack(project, output, original, mode)
                    raw = ffmpeg("-i", output, "-map", "0:a:0", "-ar", "24000", "-ac", "1", "-f", "f32le", "-")
                    audio = np.frombuffer(raw, dtype="<f4")
                    self.assertAlmostEqual(len(audio) / 24000, 34, delta=0.05)
                    gap = audio[20 * 24000:21 * 24000]
                    rms = np.sqrt(np.mean(gap ** 2))
                    if original:
                        self.assertGreater(rms, 0.05)
                        self.assertLess(rms, 0.20)
                    else:
                        self.assertLess(rms, 0.0001)
                    for time in (30.22, 31.9):
                        # The first line must fit before the next voice and the last can use the gap.
                        start = round(time * 24000)
                        part = audio[start:start + 2400]
                        spectrum = np.abs(np.fft.rfft(part * np.hanning(part.size)))
                        self.assertGreater(spectrum[98:103].max(), 15)
                        # No original character voice (160 Hz) under the dub.
                        self.assertLess(spectrum[16], 0.15)
                    # The original stays muted even after the AI finishes inside the cue.
                    for time, dialogue_expected in [(33.0, False), (33.6, original)]:
                        start = round(time * 24000)
                        part = audio[start:start + 2400]
                        spectrum = np.abs(np.fft.rfft(part * np.hanning(part.size)))
                        self.assertEqual(spectrum[16] > 5, dialogue_expected)
                        self.assertEqual(spectrum[32] > 5, original and mode == "separate")


if __name__ == "__main__":
    unittest.main()
