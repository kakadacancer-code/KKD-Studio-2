#!/usr/bin/env python3

import re
import subprocess
import tempfile
from pathlib import Path

import requests
from smoke_test import make_test_video, probe_duration

API = "http://127.0.0.1:8000"
ROOT = Path(__file__).resolve().parents[1]


def status(label, message):
    print(f"[{label}] {message}", flush=True)


def api(method, path, timeout=120, **kwargs):
    try:
        response = requests.request(
            method,
            API + path,
            timeout=timeout,
            **kwargs,
        )
    except requests.RequestException as error:
        raise RuntimeError(
            f"Cannot reach {path}: {error}"
        )

    if not response.ok:
        raise RuntimeError(
            f"{method} {path} returned "
            f"{response.status_code}: "
            f"{response.text[:900]}"
        )

    return response.json()


def require_routes():
    schema = api("GET", "/openapi.json")
    paths = schema.get("paths", {})

    expected = [
        ("post", "/api/projects/{pid}/translate"),
        ("post", "/api/projects/{pid}/dub-next"),
        ("post", "/api/projects/{pid}/render-dubbed"),
        ("put", "/api/projects/{pid}/segments"),
    ]

    missing = [
        f"{method.upper()} {path}"
        for method, path in expected
        if method not in paths.get(path, {})
    ]

    if missing:
        raise RuntimeError(
            "Missing AI routes:\n" + "\n".join(missing)
            + "\nRestart the latest backend."
        )


def create_project_and_video(sample):
    project = api(
        "POST",
        "/api/projects",
        json={"name": "KKD AI Dubbing Test"},
    )

    pid = project["id"]

    with sample.open("rb") as file:
        uploaded = api(
            "POST",
            f"/api/projects/{pid}/upload",
            files={
                "file": (
                    "ai_test.mp4",
                    file,
                    "video/mp4",
                )
            },
        )

    if not uploaded.get("video"):
        raise RuntimeError("Video upload failed")

    return pid


def add_chinese_subtitles(pid):
    rows = [
        {
            "id": "ai-test-001",
            "start": 1.0,
            "end": 5.0,
            "original": "你好",
            "translated": "",
            "speaker": "Speaker 1",
            "voice": "km-KH-PisethNeural",
        },
        {
            "id": "ai-test-002",
            "start": 6.0,
            "end": 10.5,
            "original": "谢谢",
            "translated": "",
            "speaker": "Speaker 2",
            "voice": "km-KH-SreymomNeural",
        },
    ]

    result = api(
        "PUT",
        f"/api/projects/{pid}/segments",
        json={"segments": rows},
    )

    if len(result.get("segments", [])) != 2:
        raise RuntimeError("Could not save test subtitles")

    return result["segments"]


def test_translation(pid):
    status(
        "INFO",
        "Testing offline Chinese-to-Khmer translation..."
    )
    status(
        "INFO",
        "The first run may download the NLLB model."
    )

    try:
        result = api(
            "POST",
            f"/api/projects/{pid}/translate"
            "?source=zho_Hans&limit=2",
            timeout=900,
        )

        if result.get("error"):
            raise RuntimeError(result["error"])

        rows = result.get("segments", [])

        if len(rows) != 2:
            raise RuntimeError(
                "Translation did not return two subtitles"
            )

        for row in rows:
            text = row.get("translated", "").strip()

            if not re.search(r"[\u1780-\u17FF]", text):
                raise RuntimeError(
                    "Model output did not contain Khmer text: "
                    + repr(text)
                )

            print(
                f"  {row['original']} -> {text}",
                flush=True,
            )

        status(
            "PASS",
            "Chinese-to-Khmer translation returned Khmer text"
        )

        return rows, True

    except Exception as error:
        status(
            "FAIL",
            "Translation test: " + str(error)
        )

        status(
            "INFO",
            "Using example Khmer text to test voice generation"
        )

        current = api(
            "GET",
            f"/api/projects/{pid}"
        )

        rows = current["segments"]
        rows[0]["translated"] = "សួស្តី"
        rows[1]["translated"] = "អរគុណ"

        result = api(
            "PUT",
            f"/api/projects/{pid}/segments",
            json={"segments": rows},
        )

        return result["segments"], False


def test_voices(pid):
    status(
        "INFO",
        "Generating male and female Khmer voices..."
    )

    result = api(
        "POST",
        f"/api/projects/{pid}/dub-next",
        timeout=240,
        json={
            "voices": {
                "Speaker 1": "km-KH-PisethNeural",
                "Speaker 2": "km-KH-SreymomNeural",
            },
            "rate": 0,
        },
    )

    if result.get("error"):
        raise RuntimeError(
            "Voice service error: " + result["error"]
        )

    rows = result.get("segments", [])

    if len(rows) != 2 or not all(
        row.get("audio") and row.get("tts_key")
        for row in rows
    ):
        raise RuntimeError(
            "Expected two generated voice clips"
        )

    status(
        "PASS",
        "Male and female Khmer voices generated"
    )

    for row in rows:
        print(
            f"  {row['speaker']}: "
            f"{row.get('dub_seconds', 0):.2f}s, "
            f"{row['voice']}",
            flush=True,
        )

    return rows


def test_render(pid, folder):
    status(
        "INFO",
        "Rendering dubbed MP4 with basic audio ducking..."
    )

    result = api(
        "POST",
        f"/api/projects/{pid}/render-dubbed",
        timeout=600,
        json={"mode": "duck"},
    )

    url = result.get("rendered", "")
    prefix = f"/media/{pid}/renders/"

    if not url.startswith(prefix):
        raise RuntimeError("Invalid rendered video URL")

    response = requests.get(
        API + url,
        timeout=180,
    )

    response.raise_for_status()

    output = folder / "ai_dubbed_test.mp4"
    output.write_bytes(response.content)

    duration = probe_duration(output)

    if not 11.5 <= duration <= 12.5:
        raise RuntimeError(
            f"Unexpected MP4 duration: {duration:.2f}s"
        )

    audio_stream = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-select_streams", "a:0",
            "-show_entries", "stream=codec_name",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(output),
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()

    if not audio_stream:
        raise RuntimeError(
            "Dubbed video has no audio stream"
        )

    status(
        "PASS",
        f"Dubbed MP4 exported ({duration:.2f}s, "
        f"audio: {audio_stream})"
    )

    print(f"  Preview: {API}{url}")
    return url


def main():
    print("\n=== KKD AI DUBBING TEST ===\n", flush=True)

    health = api("GET", "/api/health")
    status("PASS", f"Backend connected: {health}")

    require_routes()
    status("PASS", "AI API routes registered")

    with tempfile.TemporaryDirectory(
        prefix="kkd_ai_test_"
    ) as temporary:
        folder = Path(temporary)
        sample = folder / "sample.mp4"

        make_test_video(sample)
        status("PASS", "Created test video")

        pid = create_project_and_video(sample)
        status("PASS", f"Project created: {pid}")

        add_chinese_subtitles(pid)
        status("PASS", "Saved Chinese test subtitles")

        _, translation_ok = test_translation(pid)

        test_voices(pid)
        test_render(pid, folder)

        print("\n=== RESULT ===")

        if translation_ok:
            print("AI translation, voice generation and")
            print("dubbed MP4 export all passed.")
        else:
            print("Voice generation and export passed,")
            print("but the translation feature needs fixing.")

        print(f"Test project ID: {pid}")
        print("Open it in KKD Studio to listen.")

        if not translation_ok:
            raise SystemExit(2)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        status("FAIL", str(error))
        raise SystemExit(1)
