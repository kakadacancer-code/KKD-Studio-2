import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import movie_browser_api as movie


class FakeResponse:
    ok = True
    text = ""

    def json(self):
        return {
            "id": "abcdef123456",
            "name": "Imported video",
            "video": "/media/abcdef123456/imported_movie.mp4",
            "duration": 10,
        }


class MovieImportDownloadTest(unittest.TestCase):
    def setUp(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.media = folder / "media"
        self.projects = folder / "projects"
        self.media.mkdir()
        self.projects.mkdir()
        self.enterContext(patch.object(movie, "MEDIA", self.media))
        self.enterContext(patch.object(movie, "PROJECTS", self.projects))

    def prepare_job(self, job_id):
        movie.jobs[job_id] = {
            "stage": "queued",
            "percent": None,
            "message": "",
            "project": None,
        }
        return movie.jobs[job_id]

    def test_extract_retries_youtube_with_alternate_clients(self):
        calls = []

        class FakeYDL:
            def __init__(self, options):
                self.options = options

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def extract_info(self, url, download=False):
                calls.append(
                    self.options.get("extractor_args", {})
                    .get("youtube", {})
                    .get("player_client")
                )
                if len(calls) == 1:
                    raise RuntimeError(
                        "Sign in to confirm you're not a bot"
                    )
                return {
                    "id": "abcdefghijk",
                    "title": "Working video",
                    "webpage_url": "https://www.youtube.com/watch?v=abcdefghijk",
                }

        with patch.object(movie.yt_dlp, "YoutubeDL", FakeYDL):
            info = movie.extract_page(
                "https://www.youtube.com/watch?v=abcdefghijk",
                1,
            )

        self.assertEqual(info["title"], "Working video")
        self.assertEqual(calls, [None, ["web_embedded"]])

    def test_download_retries_after_forbidden_error(self):
        job = self.prepare_job("fallback-job")
        calls = []

        class FakeYDL:
            def __init__(self, options):
                self.options = options

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def download(self, urls):
                calls.append(self.options["format"])
                if len(calls) < 3:
                    raise RuntimeError(
                        "ERROR: unable to download video data: "
                        "HTTP Error 403: Forbidden"
                    )
                output = Path(
                    self.options["outtmpl"]
                    .replace("%(id)s", "video")
                    .replace("%(ext)s", "mp4")
                )
                output.write_bytes(b"fake mp4 data")

        with (
            patch.object(movie.yt_dlp, "YoutubeDL", FakeYDL),
            patch.object(movie.requests, "post", return_value=FakeResponse()),
        ):
            movie.download_project_video(
                "fallback-job",
                "abcdef123456",
                "https://www.youtube.com/watch?v=abcdefghijk",
            )

        self.assertEqual(job["stage"], "done")
        self.assertEqual(len(calls), 3)
        self.assertEqual(list((self.media / "abcdef123456").iterdir()), [])

    def test_download_reports_actionable_403_message(self):
        job = self.prepare_job("failing-job")

        class FailingYDL:
            def __init__(self, options):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def download(self, urls):
                raise RuntimeError(
                    "ERROR: unable to download video data: "
                    "HTTP Error 403: Forbidden"
                )

        with patch.object(movie.yt_dlp, "YoutubeDL", FailingYDL):
            movie.download_project_video(
                "failing-job",
                "abcdef123456",
                "https://www.youtube.com/watch?v=abcdefghijk",
            )

        self.assertEqual(job["stage"], "error")
        self.assertIn("403", job["message"])
        self.assertIn("cookies.txt", job["message"])

    def test_runtime_options_use_cookie_file_when_configured(self):
        cookie_file = self.projects / "cookies.txt"
        cookie_file.write_text("# Netscape HTTP Cookie File\n")

        with patch.dict(
            os.environ,
            {"KKD_YTDLP_COOKIES": str(cookie_file)},
            clear=False,
        ):
            options = movie.ytdlp_runtime_options()

        self.assertEqual(options.get("cookiefile"), str(cookie_file))

    def test_runtime_options_ignore_missing_default_cookie_file(self):
        with patch.dict(os.environ, {"KKD_YTDLP_COOKIES": ""}, clear=False):
            options = movie.ytdlp_runtime_options()

        self.assertNotIn("cookiefile", options)


if __name__ == "__main__":
    unittest.main()
