import asyncio
import fcntl
import hashlib
import json
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import dubbing_api as dubbing
import kkd_edge_tts_retry as retry
import transcription_api as subtitles
import voice_tuning_api as tuning


class VoiceGenerationTest(unittest.TestCase):
    pid = "abcd12345678"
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
        self.real_request_slot = retry.wait_for_request_slot
        self.enterContext(patch.object(retry, "wait_for_request_slot", new_callable=AsyncMock))
        rows = [dict(id=str(i), original="你好", translated="សួស្តី", start=i, end=i + 1,
                     voice=self.male, speaker="Speaker 1") for i in range(3)]
        rows[2].update(voice=self.female, tts_rate=10)
        self.path.write_text(json.dumps({"id": self.pid, "segments": rows}))

    def generate(self):
        return asyncio.run(dubbing.generate_next_voices(self.pid, dubbing.DubRequest()))

    def distinct_lines(self, count):
        rows = [dict(id=str(i), translated=f"សួស្តី {i}", speaker="Speaker 1", voice=self.male)
                for i in range(count)]
        self.path.write_text(json.dumps({"id": self.pid, "video": "/movie.mp4", "segments": rows}))

    def test_overlapping_batches_obey_limits_and_share_saved_work(self):
        self.distinct_lines(10)
        calls = []
        active = peak = 0

        def provider(*, text, voice, rate):
            async def save(path, metadata=None):
                nonlocal active, peak
                calls.append((text, voice, rate))
                active += 1
                peak = max(peak, active)
                await asyncio.sleep(0)
                Path(path).write_bytes(self.mp3)
                active -= 1
            return SimpleNamespace(save=save)

        async def batches():
            body = dubbing.DubRequest(limit=7, video="/movie.mp4")
            return await asyncio.gather(*(dubbing.generate_next_voices(self.pid, body) for _ in range(2)))

        with patch.object(retry, "OriginalCommunicate", side_effect=provider):
            first, second = asyncio.run(batches())
            self.assertEqual((first["generated"], first["remaining"]), (7, 3))
            self.assertEqual((second["generated"], second["ready"], second["remaining"]), (3, 10, 0))
            self.assertEqual(self.generate()["generated"], 0)
        self.assertEqual(len(calls), len(set(calls)))
        self.assertEqual(len(calls), 10)
        self.assertGreater(peak, 1)
        self.assertLessEqual(peak, dubbing.VOICE_WORKERS)

    def test_failure_in_parallel_batch_saves_prefix_and_resumes(self):
        self.distinct_lines(5)
        calls = []

        def provider(*, text, **settings):
            async def save(path, metadata=None):
                calls.append(text)
                await asyncio.sleep(0)
                if text.endswith("2"):
                    raise ValueError("Unavailable voice")
                Path(path).write_bytes(self.mp3)
            return SimpleNamespace(save=save)

        with patch.object(retry, "OriginalCommunicate", side_effect=provider):
            result = self.generate()
        self.assertEqual((result["generated"], result["remaining"]), (2, 3))
        self.assertIn("Unavailable voice", result["error"])
        self.assertIn("សួស្តី 3", calls)
        self.assertEqual([bool(row.get("audio")) for row in result["segments"]], [True, True, False, False, False])
        self.assertEqual(len(list(self.voices.iterdir())), 2)
        with patch.object(retry, "OriginalCommunicate") as restored:
            async def save(path, metadata=None):
                Path(path).write_bytes(self.mp3)
            restored.return_value.save = save
            result = self.generate()
        self.assertEqual((result["generated"], result["ready"], restored.call_count), (3, 5, 3))

    def test_slow_early_voice_keeps_later_workers_busy_across_checkpoints(self):
        self.distinct_lines(18)
        saved, prepared = [], []

        async def run():
            later_started = asyncio.Event()
            def provider(*, text, **options):
                async def save(path, metadata=None):
                    index = int(text.split()[-1])
                    if index == 1:
                        await asyncio.wait_for(later_started.wait(), timeout=3)
                    if index == 12:
                        self.assertEqual(saved[-1], 1)
                        later_started.set()
                    Path(path).write_bytes(self.mp3)
                return SimpleNamespace(save=save)
            with patch.object(retry, "OriginalCommunicate", side_effect=provider), patch.object(dubbing, "VOICE_CHECKPOINT", 3):
                return await dubbing.generate_voice_batch(self.pid, dubbing.DubRequest(),
                                                         lambda count, target, rows: saved.append(count), prepared.append)
        result = asyncio.run(run())
        self.assertIsNone(result["error"])
        self.assertEqual((saved[0], saved[-1], prepared[-1]), (0, 18, 18))
        self.assertEqual(saved, sorted(saved))
        self.assertEqual(result["generated"], 18)

    def test_stream_disconnect_preserves_confirmed_clips_and_releases_project(self):
        self.distinct_lines(6)
        async def run():
            waiting = asyncio.Event()
            def provider(*, text, **options):
                async def save(path, metadata=None):
                    if not text.endswith("0"):
                        await waiting.wait()
                    Path(path).write_bytes(self.mp3)
                return SimpleNamespace(save=save)
            with patch.object(retry, "OriginalCommunicate", side_effect=provider):
                response = await dubbing.stream_next_voices(self.pid, dubbing.DubRequest())
                stream = response.body_iterator
                async for chunk in stream:
                    event = json.loads(chunk)
                    if event.get("saved") == 1:
                        self.assertGreaterEqual(event["prepared"], 1)
                        break
                await stream.aclose()
                self.assertEqual(len(list(self.voices.iterdir())), 1)
                waiting.set()
                result = await dubbing.generate_next_voices(self.pid, dubbing.DubRequest())
                self.assertEqual((result["generated"], result["ready"]), (5, 6))
        asyncio.run(run())

    def test_stream_saves_later_subtitles_to_the_right_rows_while_one_download_is_stalled(self):
        self.distinct_lines(13)
        alternate = subprocess.check_output([
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=830:duration=0.3",
            "-ar", "24000", "-f", "mp3", "pipe:1",
        ])

        async def run():
            release = asyncio.Event()

            def provider(*, text, **settings):
                index = int(text.split()[-1])
                async def save(path, metadata=None):
                    if index == 1:
                        await release.wait()
                    Path(path).write_bytes(alternate if index % 2 else self.mp3)
                return SimpleNamespace(save=save)

            with patch.object(retry, "OriginalCommunicate", side_effect=provider), \
                    patch.object(dubbing, "VOICE_FLUSH_SECONDS", 0.04):
                response = await dubbing.stream_next_voices(self.pid, dubbing.DubRequest())
                async with asyncio.timeout(4):
                    async for chunk in response.body_iterator:
                        event = json.loads(chunk)
                        if event.get("saved") == 12 and not release.is_set():
                            rows = json.loads(self.path.read_text())["segments"]
                            self.assertFalse(rows[1].get("audio"))
                            for index, row in enumerate(rows):
                                if index != 1:
                                    self.assertEqual((self.voices / Path(row["audio"]).name).read_bytes(),
                                                     alternate if index % 2 else self.mp3)
                            release.set()
                self.assertTrue(release.is_set())
                self.assertEqual(event["result"]["generated"], 13)
                self.assertIsNone(event["result"]["error"])

        asyncio.run(run())

    def test_timed_out_audio_is_discarded_and_only_that_subtitle_needs_a_retry(self):
        self.distinct_lines(4)
        calls, retries = [], []
        stall = True

        def provider(*, text, **settings):
            async def save(path, metadata=None):
                calls.append(text)
                Path(path).write_bytes(self.mp3)
                if stall and text.endswith(" 1"):
                    await asyncio.Event().wait()
            return SimpleNamespace(save=save)

        with patch.object(retry, "OriginalCommunicate", side_effect=provider), \
                patch.object(retry, "REQUEST_TIMEOUT", 0.05), \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            batch = asyncio.run(asyncio.wait_for(dubbing.generate_voice_batch(
                self.pid, dubbing.DubRequest(), on_retry=lambda: retries.append(1)), 3))
            self.assertEqual((batch["ready"], batch["remaining"], len(retries)), (3, 1, 3))
            self.assertIn("subtitle 2", batch["error"])
            self.assertIn("timed out", batch["error"])
            self.assertEqual(calls.count("សួស្តី 1"), 4)
            self.assertFalse(batch["segments"][1].get("audio"))
            self.assertEqual(len(list(self.voices.iterdir())), 3)
            stall = False
            calls.clear()
            self.assertEqual(self.generate()["ready"], 4)
            self.assertEqual(calls, ["សួស្តី 1"])

    def test_a_silent_first_subtitle_allows_other_voices_to_finish(self):
        self.distinct_lines(6)

        async def run():
            release = asyncio.Event()

            def provider(*, text, **settings):
                async def save(path, metadata=None):
                    if text.endswith(" 0"):
                        await release.wait()
                    Path(path).write_bytes(self.mp3)
                return SimpleNamespace(save=save)

            def saved(count, total, rows):
                if count == 5:
                    self.assertFalse(rows[0].get("audio"))
                    self.assertTrue(all(row.get("audio") for row in rows[1:]))
                    release.set()

            with patch.object(retry, "OriginalCommunicate", side_effect=provider), \
                    patch.object(dubbing, "VOICE_FLUSH_SECONDS", 0.03):
                result = await asyncio.wait_for(
                    dubbing.generate_voice_batch(self.pid, dubbing.DubRequest(), on_progress=saved), 3)
            self.assertEqual((result["generated"], result["error"]), (6, None))

        asyncio.run(run())

    def test_retries_silent_and_wrong_format_audio_and_preserves_the_original_good_mp3(self):
        self.distinct_lines(1)
        silence = subprocess.check_output([
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono",
            "-t", "0.25", "-f", "mp3", "pipe:1",
        ])
        wav = subprocess.check_output([
            "ffmpeg", "-v", "error", "-f", "mp3", "-i", "pipe:0", "-f", "wav", "pipe:1",
        ], input=self.mp3)
        key = dubbing.voice_key("សួស្តី 0", self.male, 0)
        destination = self.voices / f"{key}.mp3"
        destination.write_bytes(silence)
        responses = iter([wav, silence, self.mp3])

        async def save(path, metadata=None):
            Path(path).write_bytes(next(responses))

        with patch.object(retry, "OriginalCommunicate") as provider, \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            provider.return_value.save = save
            batch = self.generate()
        self.assertEqual((batch["ready"], provider.call_count), (1, 3))
        self.assertEqual(destination.read_bytes(), self.mp3)
        self.assertEqual(list(self.voices.iterdir()), [destination])

    def test_long_retry_after_releases_job_and_defers_new_requests(self):
        self.distinct_lines(1)
        limited = retry.aiohttp.ClientResponseError(None, (), status=429, headers={"Retry-After": "600"})
        with patch.object(retry, "_next_request", 0), \
                patch.object(retry, "wait_for_request_slot", self.real_request_slot), \
                patch.object(retry, "OriginalCommunicate") as provider:
            provider.return_value.save = AsyncMock(side_effect=limited)
            for _ in range(2):
                batch = asyncio.run(asyncio.wait_for(dubbing.generate_next_voices(self.pid, dubbing.DubRequest()), 2))
                self.assertIn("Generate again in", batch["error"])
                self.assertEqual(batch["remaining"], 1)
            self.assertEqual(provider.call_count, 1)
            self.assertEqual(list(self.voices.iterdir()), [])

    def test_temporary_dns_failure_retries_promptly(self):
        self.distinct_lines(1)
        host = SimpleNamespace(host="speech.platform.bing.com", port=443, ssl=True)
        failure = retry.aiohttp.ClientConnectorError(host, socket.gaierror(socket.EAI_AGAIN, "Temporary failure"))

        async def save(path, metadata=None):
            Path(path).write_bytes(self.mp3)

        with patch.object(retry, "OriginalCommunicate", side_effect=[failure, SimpleNamespace(save=save)]) as provider, \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock) as wait:
            result = self.generate()

        self.assertEqual((result["ready"], result["error"], provider.call_count), (1, None, 2))
        wait.assert_awaited_once_with(retry.DNS_RETRY_DELAY)

    def test_dns_outage_reports_host_and_retains_clips_for_resume(self):
        self.distinct_lines(3)
        key = dubbing.voice_key("សួស្តី 0", self.male, 0)
        clip = self.voices / f"{key}.mp3"
        clip.write_bytes(self.mp3)
        host = SimpleNamespace(host="speech.platform.bing.com", port=443, ssl=True)
        failure = retry.aiohttp.ClientConnectorError(host, socket.gaierror(socket.EAI_NONAME, "Name not known"))

        async def save(path, metadata=None):
            Path(path).write_bytes(self.mp3)

        with patch.object(retry, "OriginalCommunicate", side_effect=failure) as provider, \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock) as wait:
            stopped = self.generate()
        self.assertIn(host.host, stopped["error"])
        self.assertEqual((stopped["ready"], stopped["remaining"], provider.call_count), (1, 2, 1))
        wait.assert_not_awaited()

        with patch.object(retry, "OriginalCommunicate", return_value=SimpleNamespace(save=save)) as provider:
            resumed = self.generate()
        self.assertEqual((resumed["generated"], resumed["ready"], resumed["error"], provider.call_count), (2, 3, None, 2))
        self.assertEqual(clip.read_bytes(), self.mp3)

    def test_provider_connection_limit_is_shared_across_simultaneous_saves(self):
        active = peak = 0
        async def download(path, metadata=None):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            await asyncio.sleep(0)
            Path(path).write_bytes(self.mp3)
            active -= 1
        async def run():
            with patch.object(retry, "OriginalCommunicate") as provider:
                provider.return_value.save = download
                await asyncio.gather(*(retry.RetryCommunicate().save(self.voices / f"{i}.mp3") for i in range(16)))
        asyncio.run(run())
        self.assertEqual(peak, retry.MAX_VOICE_REQUESTS)

    def test_short_update_check_does_not_interrupt_the_next_project_batch(self):
        import main

        async def run(request, handle):
            asyncio.get_running_loop().call_later(0.01, fcntl.flock, handle, fcntl.LOCK_UN)
            operation = main.guard_project_operation(request)
            await anext(operation)
            await operation.aclose()

        request = SimpleNamespace(method="POST", path_params={"pid": self.pid})
        with patch.object(main, "PROJECTS", self.path.parent), self.path.with_suffix(".lock").open("a") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            asyncio.run(run(request, handle))
            # A still-active exclusive operation keeps its protection.
            fcntl.flock(handle, fcntl.LOCK_EX)
            with self.assertRaises(main.HTTPException) as blocked:
                asyncio.run(anext(main.guard_project_operation(request)))
            self.assertEqual(blocked.exception.status_code, 409)

    def test_video_replacement_stops_requests_before_or_during_audio_generation(self):
        self.distinct_lines(3)
        with patch.object(retry, "OriginalCommunicate") as provider:
            with self.assertRaises(dubbing.HTTPException) as mismatch:
                asyncio.run(dubbing.generate_next_voices(self.pid, dubbing.DubRequest(video="/other.mp4")))
            provider.assert_not_called()
            self.assertEqual(mismatch.exception.status_code, 409)
            async def save(path, metadata=None):
                project = json.loads(self.path.read_text())
                project["video"] = "/other.mp4"
                self.path.write_text(json.dumps(project))
                Path(path).write_bytes(self.mp3)
            provider.return_value.save = save
            with self.assertRaises(dubbing.HTTPException) as changed:
                asyncio.run(dubbing.generate_next_voices(self.pid, dubbing.DubRequest(video="/movie.mp4")))
            self.assertEqual(changed.exception.status_code, 409)
        self.assertEqual(list(self.voices.iterdir()), [])
        self.assertFalse(any(row.get("audio") for row in json.loads(self.path.read_text())["segments"]))

    def test_exhausted_empty_line_keeps_the_other_voices_and_only_retries_the_missing_line(self):
        self.distinct_lines(12)
        calls, retries = [], []
        unavailable = True
        def provider(*, text, **settings):
            async def save(path, metadata=None):
                calls.append(text)
                if unavailable and text == "សួស្តី 2":
                    raise retry.edge_tts.exceptions.NoAudioReceived("No audio")
                Path(path).write_bytes(self.mp3)
            return SimpleNamespace(save=save)
        with patch.object(retry, "OriginalCommunicate", side_effect=provider), \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            result = asyncio.run(dubbing.generate_voice_batch(self.pid, dubbing.DubRequest(),
                                                              on_retry=lambda: retries.append(1)))
            self.assertEqual((result["generated"], result["remaining"], len(retries)), (11, 1, 3))
            self.assertIn("subtitle 3", result["error"])
            self.assertFalse(result["segments"][2].get("audio"))
            self.assertTrue(all(row.get("audio") for i, row in enumerate(result["segments"]) if i != 2))
            self.assertEqual(calls.count("សួស្តី 2"), 4)
            unavailable = False
            calls.clear()
            self.assertEqual(self.generate()["generated"], 1)
            self.assertEqual(calls, ["សួស្តី 2"])

    def test_backing_off_lines_release_capacity_to_the_next_voice(self):
        self.distinct_lines(8)
        tried = set()
        async def run():
            next_line = asyncio.Event()
            async def backoff(seconds):
                await asyncio.wait_for(next_line.wait(), 3)
            def provider(*, text, **settings):
                async def save(path, metadata=None):
                    if text in ("សួស្តី 1", "សួស្តី 2") and text not in tried:
                        tried.add(text)
                        raise retry.edge_tts.exceptions.NoAudioReceived("No audio")
                    if text == "សួស្តី 3":
                        next_line.set()
                    Path(path).write_bytes(self.mp3)
                return SimpleNamespace(save=save)
            with patch.object(dubbing, "VOICE_WORKERS", 2), patch.object(retry, "MAX_VOICE_REQUESTS", 2), \
                    patch.object(retry, "OriginalCommunicate", side_effect=provider), patch.object(retry.asyncio, "sleep", backoff):
                return await dubbing.generate_next_voices(self.pid, dubbing.DubRequest())
        result = asyncio.run(run())
        self.assertIsNone(result["error"])
        self.assertEqual((result["generated"], len(tried)), (8, 2))

    def test_unavailable_first_cue_does_not_block_the_project_but_an_outage_stops_after_two_probes(self):
        self.distinct_lines(8)
        working = False
        calls = []
        def provider(*, text, **settings):
            async def save(path, metadata=None):
                calls.append(text)
                if not working or text == "សួស្តី 0":
                    raise retry.edge_tts.exceptions.NoAudioReceived("No audio")
                Path(path).write_bytes(self.mp3)
            return SimpleNamespace(save=save)
        with patch.object(retry, "OriginalCommunicate", side_effect=provider), \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            result = self.generate()
            self.assertEqual(result["generated"], 0)
            self.assertEqual(set(calls), {"សួស្តី 0", "សួស្តី 1"})
            self.assertEqual(len(calls), 4)
            working = True
            result = self.generate()
            self.assertEqual((result["generated"], result["remaining"]), (7, 1))
            self.assertIn("subtitle 1", result["error"])
            self.assertFalse(result["segments"][0].get("audio"))

    def test_outage_saves_cached_lines_first_and_resumes_with_different_subtitles(self):
        self.distinct_lines(84)
        project = json.loads(self.path.read_text())
        for i, row in enumerate(project["segments"]):
            if i >= 77 and i not in (81, 83):
                continue
            key = dubbing.voice_key(row["translated"], self.male, 0)
            name = f"{key}.mp3"
            (self.voices / name).write_bytes(self.mp3)
            if i < 77:
                row.update(tts_key=key, audio=f"/media/{self.pid}/voices/{name}", tts_rate=0)
        self.path.write_text(json.dumps(project))
        calls, saved_before_request = [], []
        silent = {77, 78}

        def provider(*, text, **settings):
            index = int(text.split()[-1])
            async def save(path, metadata=None):
                calls.append(index)
                rows = json.loads(self.path.read_text())["segments"]
                saved_before_request.append(sum(bool(r.get("audio")) for r in rows))
                if index in silent:
                    raise retry.edge_tts.exceptions.NoAudioReceived("No audio")
                Path(path).write_bytes(self.mp3)
            return SimpleNamespace(save=save)

        with patch.object(retry, "OriginalCommunicate", side_effect=provider), \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            async def stream():
                response = await dubbing.stream_next_voices(self.pid, dubbing.DubRequest())
                return [json.loads(chunk) async for chunk in response.body_iterator]
            events = asyncio.run(stream())
            self.assertEqual(events[-1]["event"], "done")
            first = events[-1]["result"]
            self.assertEqual((first["generated"], first["ready"], first["remaining"]), (2, 79, 5))
            self.assertEqual(saved_before_request[0], 79)
            self.assertCountEqual(calls, [77, 77, 78, 78])
            self.assertEqual(events[-1]["retries"], 2)
            self.assertIn(2, [event["saved"] for event in events if event["event"] == "progress"])
            self.assertIn("78, 79", first["error"])
            calls.clear()
            second = self.generate()
            self.assertNotIn(calls[0], silent)
            self.assertEqual((second["generated"], second["ready"], second["remaining"]), (3, 82, 2))
            silent.clear()
            calls.clear()
            self.assertEqual(self.generate()["ready"], 84)
            self.assertCountEqual(calls, [77, 78])

    def test_empty_audio_cannot_report_the_previous_movie_as_ready_after_a_video_change(self):
        self.distinct_lines(3)
        changed = False
        async def empty(path, metadata=None):
            nonlocal changed
            if not changed:
                project = json.loads(self.path.read_text())
                project["video"] = "/replacement.mp4"
                self.path.write_text(json.dumps(project))
                changed = True
            raise retry.edge_tts.exceptions.NoAudioReceived("No audio")
        with patch.object(retry, "OriginalCommunicate") as provider, \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            provider.return_value.save = empty
            with self.assertRaises(dubbing.HTTPException) as conflict:
                asyncio.run(dubbing.generate_next_voices(self.pid, dubbing.DubRequest(video="/movie.mp4")))
        self.assertEqual(conflict.exception.status_code, 409)
        self.assertFalse(list(self.voices.iterdir()))

    def test_one_empty_probe_can_recover_on_its_third_attempt_when_the_other_speaks(self):
        self.distinct_lines(3)
        attempts = []
        def provider(*, text, **settings):
            async def save(path, metadata=None):
                attempts.append(text)
                if text.endswith(" 0") and attempts.count(text) <= 2:
                    raise retry.edge_tts.exceptions.NoAudioReceived("No audio")
                Path(path).write_bytes(self.mp3)
            return SimpleNamespace(save=save)
        with patch.object(retry, "OriginalCommunicate", side_effect=provider), \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            result = self.generate()
        self.assertIsNone(result["error"])
        self.assertEqual(result["ready"], 3)
        self.assertEqual(attempts.count("សួស្តី 0"), 3)

    def test_provider_stop_saves_later_audio_that_already_arrived(self):
        self.distinct_lines(8)
        async def run():
            can_fail = asyncio.Event()
            def provider(*, text, **settings):
                index = int(text.split()[-1])
                async def save(path, metadata=None):
                    if index == 1:
                        await can_fail.wait()
                        raise retry.VoiceServiceCooldown(90)
                    if index >= 6:
                        await asyncio.Event().wait()
                    Path(path).write_bytes(self.mp3)
                return SimpleNamespace(save=save)

            def received(count):
                if count == 5:
                    can_fail.set()

            with patch.object(retry, "OriginalCommunicate", side_effect=provider), \
                    patch.object(dubbing, "VOICE_FLUSH_SECONDS", 0.03):
                return await asyncio.wait_for(dubbing.generate_voice_batch(
                    self.pid, dubbing.DubRequest(), on_audio_ready=received), 3)
        result = asyncio.run(run())
        self.assertIn("90 seconds", result["error"])
        self.assertEqual((result["generated"], result["ready"], result["remaining"]), (5, 5, 3))
        self.assertEqual([i for i, row in enumerate(result["segments"]) if row.get("audio")], [0, 2, 3, 4, 5])

    def test_interruption_reuses_validated_later_audio_and_discards_audio_for_changed_text(self):
        self.distinct_lines(12)
        calls = []
        async def run():
            hold = asyncio.Event()
            enough = asyncio.Event()
            def provider(*, text, **settings):
                async def save(path, metadata=None):
                    calls.append(text)
                    if text.endswith(" 1"): await hold.wait()
                    Path(path).write_bytes(self.mp3)
                return SimpleNamespace(save=save)
            def received(n):
                if n >= 11: enough.set()
            with patch.object(retry, "OriginalCommunicate", side_effect=provider):
                job = asyncio.create_task(dubbing.generate_voice_batch(self.pid, dubbing.DubRequest(), on_audio_ready=received))
                await asyncio.wait_for(enough.wait(), 3)
                project = json.loads(self.path.read_text())
                project["segments"][3]["translated"] = "បានកែ"
                self.path.write_text(json.dumps(project))
                job.cancel()
                with self.assertRaises(asyncio.CancelledError): await job
                self.assertFalse(list(self.voices.glob(".*.mp3")))
                self.assertEqual(len(list(self.voices.glob("*.mp3"))), 10)
                calls.clear()
                hold.set()
                result = await dubbing.generate_next_voices(self.pid, dubbing.DubRequest())
                self.assertEqual(result["ready"], 12)
                self.assertCountEqual(calls, ["សួស្តី 1", "បានកែ"])
        asyncio.run(run())

    def test_unavailable_first_line_still_attaches_later_cached_audio(self):
        self.distinct_lines(3)
        for i in [1, 2]:
            key = dubbing.voice_key(f"សួស្តី {i}", self.male, 0)
            (self.voices / f"{key}.mp3").write_bytes(self.mp3)
        with patch.object(retry, "OriginalCommunicate") as provider, \
                patch.object(retry.asyncio, "sleep", new_callable=AsyncMock):
            provider.return_value.save = AsyncMock(side_effect=retry.edge_tts.exceptions.NoAudioReceived("No audio"))
            result = self.generate()
        self.assertEqual(provider.call_count, 4)
        self.assertEqual((result["generated"], result["ready"], result["remaining"]), (2, 2, 1))
        self.assertIn("subtitle 1", result["error"])

    def test_throttled_provider_defers_other_workers_and_honours_retry_after(self):
        with patch.object(retry, "_next_request", 0), patch.object(retry.time, "monotonic", return_value=10), \
                patch.object(retry.time, "time", return_value=0):
            limited = retry.aiohttp.ClientResponseError(None, (), status=429, headers={"Retry-After": "40"})
            self.assertEqual(retry.provider_backoff(limited, 5), 40)
            self.assertEqual(retry._next_request, 50)
            busy = retry.aiohttp.ClientResponseError(None, (), status=503,
                                                     headers={"Retry-After": "Thu, 01 Jan 1970 00:00:20 GMT"})
            self.assertEqual(retry.provider_backoff(busy, 5), 20)
            self.assertEqual(retry._next_request, 50)
            self.assertEqual(retry.provider_backoff(ValueError(), 5), 5)
            self.assertEqual(retry._next_request, 50)

    def test_identical_voices_share_raw_audio_and_keep_per_line_settings(self):
        downloads = []

        async def download(path, metadata=None):
            downloads.append(path)
            Path(path).write_bytes(self.mp3)

        with patch.object(retry, "OriginalCommunicate") as provider:
            provider.return_value.save = download
            result = self.generate()
            first, second, third = result["segments"]
            self.assertEqual((result["generated"], result["ready"], result["error"]), (3, 3, None))
            self.assertEqual(first["audio"], second["audio"])
            self.assertNotEqual(first["audio"], third["audio"])
            self.assertEqual((third["voice"], third["tts_rate"]), (self.female, 10))
            self.assertGreater(first["dub_seconds"], 0)
            self.assertEqual(self.generate()["generated"], 0)
            self.assertEqual(len(downloads), 2)

            # Timing edits can omit generated fields, including information saved by older versions.
            data = json.loads(self.path.read_text())
            data["segments"][0]["fit_speed"] = 1.2
            self.path.write_text(json.dumps(data))
            edits = [{k: row[k] for k in ("id", "start", "end", "original")} for row in data["segments"]]
            edits[0]["start"] = 0.05
            edits[1]["translated"] = "អរគុណ"
            updated = subtitles.update_subtitles(self.pid, subtitles.SubtitleUpdate(segments=edits))["segments"]
            self.assertEqual((updated[0]["fit_speed"], updated[0]["audio"]), (1.2, first["audio"]))
            self.assertFalse(updated[1].get("audio"))
            self.assertEqual(updated[2]["tts_rate"], 10)
            result = asyncio.run(tuning.regenerate_dialogue_line(self.pid, "1", tuning.VoiceSettings()))
            self.assertNotEqual(result["segment"]["audio"], first["audio"])
            self.assertEqual(len(downloads), 3)

    def test_legacy_clips_partial_failure_and_retry(self):
        key = dubbing.voice_key("សួស្តី", self.male, 0)
        old_name = hashlib.sha256(f"0-{key}".encode()).hexdigest()[:24] + ".mp3"
        (self.voices / old_name).write_bytes(self.mp3)
        with patch.object(retry, "OriginalCommunicate", side_effect=ValueError("Unavailable voice")) as provider:
            result = self.generate()
        provider.assert_called_once()
        self.assertEqual((result["generated"], result["ready"]), (1, 1))
        self.assertIn("Unavailable voice", result["error"])
        self.assertEqual(Path(result["segments"][0]["audio"]).name, old_name)

        async def download(path, metadata=None):
            Path(path).write_bytes(self.mp3)

        # A truncated cached file must be replaced after a valid download.
        (self.voices / f"{key}.mp3").write_bytes(b"broken" * 100)
        with patch.object(retry, "OriginalCommunicate") as provider:
            provider.return_value.save = download
            result = self.generate()
        self.assertEqual((result["generated"], result["ready"], result["error"]), (2, 3, None))
        self.assertEqual((self.voices / f"{key}.mp3").read_bytes(), self.mp3)
        self.assertEqual((self.voices / old_name).read_bytes(), self.mp3)

    def test_edit_during_download_cannot_reattach_an_old_voice(self):
        async def download(path, metadata=None):
            data = json.loads(self.path.read_text())
            data["segments"][0]["translated"] = "អរគុណ"
            self.path.write_text(json.dumps(data))
            Path(path).write_bytes(self.mp3)

        with patch.object(retry, "OriginalCommunicate") as provider:
            provider.return_value.save = download
            result = self.generate()
        self.assertIn("dialogue changed", result["error"])
        self.assertEqual(result["ready"], 0)
        self.assertEqual(result["segments"][0]["translated"], "អរគុណ")
        self.assertEqual(list(self.voices.iterdir()), [])

    def test_invalid_downloads_use_one_retry_budget_and_leave_no_partial_files(self):
        async def truncated(path, metadata=None):
            Path(path).write_bytes(b"partial")

        with patch.object(retry, "OriginalCommunicate") as provider, patch.object(
            retry.asyncio, "sleep", new_callable=AsyncMock
        ) as backoff:
            provider.return_value.save = truncated
            result = self.generate()
        self.assertEqual(provider.call_count, 4)
        self.assertEqual([call.args[0] for call in backoff.await_args_list], [5, 12, 25])
        self.assertEqual((result["generated"], result["ready"]), (0, 0))
        self.assertIn("4 attempts", result["error"])
        self.assertEqual(list(self.voices.iterdir()), [])

    def test_voice_edited_during_download_cannot_be_marked_ready_by_an_old_key(self):
        self.distinct_lines(1)

        async def edit_and_download(path, metadata=None):
            current = json.loads(self.path.read_text())
            row = current["segments"][0]
            old_key = dubbing.voice_key(row["translated"], self.male, 0)
            (self.voices / "previous.mp3").write_bytes(self.mp3)
            row.update(voice=self.female, audio=f"/media/{self.pid}/voices/previous.mp3", tts_key=old_key)
            self.path.write_text(json.dumps(current))
            Path(path).write_bytes(self.mp3)

        with patch.object(retry, "OriginalCommunicate") as provider:
            provider.return_value.save = edit_and_download
            batch = asyncio.run(dubbing.generate_next_voices(
                self.pid, dubbing.DubRequest(voices={"Speaker 1": self.male})))
        self.assertIn("dialogue changed", batch["error"])
        self.assertEqual((batch["generated"], batch["ready"]), (0, 0))
        self.assertEqual(batch["segments"][0]["voice"], self.female)
        self.assertEqual(list(self.voices.iterdir()), [self.voices / "previous.mp3"])
