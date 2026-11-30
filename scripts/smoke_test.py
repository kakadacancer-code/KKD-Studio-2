#!/usr/bin/env python3

import json
import subprocess
import tempfile
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
API = "http://127.0.0.1:8000"


def check(message):
    print(f"[PASS] {message}", flush=True)


def request(method, path, **kwargs):
    try:
        response = requests.request(
            method,
            API + path,
            timeout=kwargs.pop("timeout", 180),
            **kwargs,
        )
    except requests.RequestException as error:
        raise RuntimeError(
            f"Cannot connect to {path}: {error}"
        )

    if not response.ok:
        raise RuntimeError(
            f"{method} {path} failed "
            f"({response.status_code}): "
            f"{response.text[:600]}"
        )

    return response


def api(method, path, **kwargs):
    return request(method, path, **kwargs).json()


def make_test_video(path):
    command = [
        "ffmpeg", "-y",
        "-hide_banner", "-loglevel", "error",
        "-f", "lavfi",
        "-i", "testsrc2=size=640x360:rate=24:duration=12",
        "-f", "lavfi",
        "-i", "sine=frequency=440:sample_rate=44100:duration=12",
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-shortest",
        str(path),
    ]

    subprocess.run(
        command,
        check=True,
        capture_output=True,
        text=True,
        timeout=120,
    )


def probe_duration(path):
    process = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    return float(process.stdout.strip())


def main():
    print("\n=== KKD STUDIO END-TO-END TEST ===\n")

    health = api("GET", "/api/health")
    check(f"Backend connected: {health}")

    schema = api("GET", "/openapi.json")
    paths = schema.get("paths", {})

    required = [
        "/api/projects",
        "/api/projects/{pid}/upload",
        "/api/projects/{pid}/segments",
        "/api/projects/{pid}/edits",
        "/api/projects/{pid}/export-edits",
        "/api/projects/{pid}/edited-subtitles.srt",
    ]

    missing = [path for path in required if path not in paths]

    if missing:
        raise RuntimeError(
            "Missing backend routes:\n" +
            "\n".join(missing) +
            "\nRestart the updated KKD backend."
        )

    check("Required API routes registered")

    with tempfile.TemporaryDirectory(
        prefix="kkd_test_"
    ) as folder:
        sample = Path(folder) / "kkd_sample.mp4"

        make_test_video(sample)
        check("Generated 12-second sample video")

        project = api(
            "POST",
            "/api/projects",
            json={"name": "KKD Step 15 Test"},
        )

        pid = project["id"]
        print(f"Test project ID: {pid}")

        check("Created test project")

        with sample.open("rb") as file:
            uploaded = api(
                "POST",
                f"/api/projects/{pid}/upload",
                files={
                    "file": ("kkd_sample.mp4", file, "video/mp4")
                },
            )

        assert uploaded.get("video")
        assert 11.5 <= uploaded["duration"] <= 12.5

        check("Uploaded video and measured its duration")

        segments = [
            {
                "id": "test-line-1",
                "start": 1.0,
                "end": 2.0,
                "original": "你好",
                "translated": "សួស្តី",
                "speaker": "Speaker 1",
                "voice": "km-KH-PisethNeural",
            },
            {
                "id": "test-line-2",
                "start": 8.0,
                "end": 9.0,
                "original": "谢谢",
                "translated": "អរគុណ",
                "speaker": "Speaker 1",
                "voice": "km-KH-PisethNeural",
            },
        ]

        updated = api(
            "PUT",
            f"/api/projects/{pid}/segments",
            json={"segments": segments},
        )

        assert len(updated["segments"]) == 2
        check("Saved two test subtitle lines")

        clips = [
            {"id": "clip-a", "start": 0, "end": 3},
            {"id": "clip-b", "start": 7, "end": 11},
        ]

        edits = api(
            "PUT",
            f"/api/projects/{pid}/edits",
            json={"clips": clips},
        )

        assert len(edits["clips"]) == 2
        check("Saved video cuts: 0–3s and 7–11s")

        srt = request(
            "GET",
            f"/api/projects/{pid}/edited-subtitles.srt",
        ).text

        if (
            "00:00:01,000" not in srt
            or "00:00:04,000" not in srt
            or "សួស្តី" not in srt
            or "អរគុណ" not in srt
        ):
            raise RuntimeError(
                "Subtitle retiming or Khmer text is incorrect:\n"
                + srt
            )

        check("Subtitles correctly retimed after cuts")

        exported = api(
            "POST",
            f"/api/projects/{pid}/export-edits",
            json={"use_dubbed": False},
            timeout=300,
        )

        video_url = exported["edited"]

        if not video_url.startswith(
            f"/media/{pid}/renders/"
        ):
            raise RuntimeError("Unexpected export path")

        exported_file = Path(folder) / "edited.mp4"

        response = request("GET", video_url, timeout=120)
        exported_file.write_bytes(response.content)

        duration = probe_duration(exported_file)

        if not 6.5 <= duration <= 8.5:
            raise RuntimeError(
                f"Edited video duration should be ~7 seconds, "
                f"but was {duration:.2f}s"
            )

        check(
            f"Exported playable MP4: {duration:.2f}s"
        )

        print("\n=== ALL CORE VIDEO TESTS PASSED ===")
        print(f"Test project: {pid}")
        print(f"Export URL: {API}{video_url}")
        print(
            "Open this project in KKD Studio "
            "to inspect the saved test data."
        )


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"\n[FAIL] {error}")
        raise SystemExit(1)
