#!/usr/bin/env python3

import json
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
PYTHON = BACKEND / ".venv/bin/python"

results = {"PASS": 0, "WARN": 0, "FAIL": 0}


def report(level, message):
    results[level] += 1
    print(f"[{level}] {message}", flush=True)


def section(title):
    print(f"\n========== {title} ==========", flush=True)


def command(args, cwd=None, timeout=120):
    return subprocess.run(
        args,
        cwd=cwd,
        text=True,
        capture_output=True,
        timeout=timeout,
    )


def last_lines(text, count=15):
    return "\n".join(text.strip().splitlines()[-count:])


# ========================================
# 1. CHECK PROJECT STRUCTURE
# ========================================

section("PROJECT FILES")

required = [
    "backend/main.py",
    "backend/transcription_api.py",
    "backend/translation_api.py",
    "backend/dubbing_api.py",
    "backend/editor_api.py",
    "backend/timeline_features_api.py",
    "backend/review_api.py",
    "backend/gallery_api.py",
    "backend/copyright_api.py",
    "frontend/package.json",
    "frontend/src/App.tsx",
    "frontend/src/components/SubtitleEditor.tsx",
    "frontend/src/components/DubbingPanel.tsx",
    "frontend/src/components/TimelineEditor.tsx",
    "frontend/src/components/TimelineExtras.tsx",
    "frontend/src/components/DubbingReview.tsx",
    "frontend/src/components/PlatformGallery.tsx",
    "frontend/src/components/CopyrightReview.tsx",
]

for filename in required:
    exists = (ROOT / filename).is_file()
    report("PASS" if exists else "FAIL", filename)


# ========================================
# 2. CHECK PYTHON ENVIRONMENT
# ========================================

section("PYTHON ENVIRONMENT")

if PYTHON.is_file():
    version = command([str(PYTHON), "--version"])
    report(
        "PASS",
        version.stdout.strip() or version.stderr.strip(),
    )
else:
    report("FAIL", "Backend virtual environment missing")


# ========================================
# 3. CHECK PYTHON SYNTAX
# ========================================

section("BACKEND SYNTAX")

python_files = sorted(BACKEND.glob("*.py"))

for path in python_files:
    try:
        compile(path.read_bytes(), str(path), "exec")
        report("PASS", path.name)
    except (SyntaxError, OSError) as error:
        report("FAIL", f"{path.name}: {error}")


# ========================================
# 4. CHECK PYTHON PACKAGES
# ========================================

section("PYTHON DEPENDENCIES")

packages = [
    "fastapi",
    "uvicorn",
    "multipart",
    "faster_whisper",
    "av",
    "sentencepiece",
    "ctranslate2",
    "huggingface_hub",
    "edge_tts",
    "pydub",
    "yt_dlp",
    "requests",
]

if PYTHON.is_file():
    check_code = """
import importlib.util
import json

names = """ + repr(packages) + """

print(json.dumps({
    name: bool(importlib.util.find_spec(name))
    for name in names
}))
"""

    result = command(
        [str(PYTHON), "-c", check_code],
        cwd=BACKEND,
    )

    if result.returncode == 0:
        found = json.loads(result.stdout)

        for package in packages:
            installed = found.get(package, False)

            report(
                "PASS" if installed else "FAIL",
                f"{package}: "
                f"{'installed' if installed else 'missing'}",
            )
    else:
        report("FAIL", last_lines(result.stderr))
else:
    report("FAIL", "Cannot check packages without .venv")


# ========================================
# 5. CHECK FFMPEG
# ========================================

section("VIDEO & AUDIO TOOLS")

for program in ["ffmpeg", "ffprobe"]:
    location = shutil.which(program)

    report(
        "PASS" if location else "FAIL",
        f"{program}: {location or 'not installed'}",
    )

if shutil.which("ffmpeg"):
    filters = command(
        ["ffmpeg", "-hide_banner", "-filters"],
        timeout=20,
    )

    report(
        "PASS" if " subtitles " in filters.stdout else "WARN",
        "FFmpeg subtitle rendering support",
    )


# ========================================
# 6. CHECK REACT BUILD
# ========================================

section("REACT FRONTEND")

if not shutil.which("node") or not shutil.which("npm"):
    report("FAIL", "Node.js or npm is not installed")

elif not (FRONTEND / "node_modules").is_dir():
    report("FAIL", "Run npm install in frontend")

else:
    print("Running npm run build...", flush=True)

    try:
        build = command(
            ["npm", "run", "build"],
            cwd=FRONTEND,
            timeout=180,
        )

        if build.returncode == 0:
            report("PASS", "React production build")
        else:
            report("FAIL", "React production build")
            print(last_lines(
                build.stdout + "\n" + build.stderr,
                25,
            ))
    except subprocess.TimeoutExpired:
        report("FAIL", "React build timed out")


# ========================================
# 7. TEST FASTAPI ROUTES
# ========================================

section("BACKEND API ROUTES")

routes = [
    ("get", "/api/health"),
    ("get", "/api/projects"),
    ("delete", "/api/projects/{pid}"),
    ("post", "/api/projects/{pid}/transcribe"),
    ("post", "/api/projects/{pid}/translate"),
    ("post", "/api/projects/{pid}/dub-next"),
    ("post", "/api/projects/{pid}/render-dubbed"),
    ("post", "/api/projects/{pid}/render-dubbed/v2"),
    ("post", "/api/projects/{pid}/render-dubbed/v3"),
    ("put", "/api/projects/{pid}/edits"),
    ("post", "/api/projects/{pid}/export-edits"),
    ("get", "/api/projects/{pid}/waveform"),
    ("get", "/api/projects/{pid}/dubbing-review"),
    ("get", "/api/projects/{pid}/rights"),
    ("post", "/api/projects/{pid}/export-rights"),
    ("get", "/api/platforms/bilibili/videos"),
    ("post", "/api/projects/{pid}/import-bilibili"),
]

if PYTHON.is_file() and (BACKEND / "main.py").is_file():

    # Automatically choose a free port.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]

    server = subprocess.Popen(
        [
            str(PYTHON),
            "-m", "uvicorn",
            "main:app",
            "--host", "127.0.0.1",
            "--port", str(port),
            "--log-level", "error",
        ],
        cwd=BACKEND,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    started = False

    try:
        for attempt in range(30):
            if server.poll() is not None:
                break

            try:
                with urlopen(
                    f"http://127.0.0.1:{port}/api/health",
                    timeout=1,
                ) as response:
                    health = json.load(response)

                if isinstance(health, dict):
                    started = True
                    break
            except Exception:
                time.sleep(0.5)

        if not started:
            report("FAIL", "Backend could not start")
        else:
            report("PASS", "FastAPI startup successful")

            with urlopen(
                f"http://127.0.0.1:{port}/openapi.json",
                timeout=5,
            ) as response:
                schema = json.load(response)

            available = schema.get("paths", {})

            for method, path in routes:
                exists = method in available.get(path, {})

                report(
                    "PASS" if exists else "FAIL",
                    f"{method.upper()} {path}",
                )

    except Exception as error:
        report("FAIL", f"API test error: {error}")

    finally:
        if server.poll() is None:
            server.terminate()

        try:
            logs, _ = server.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()
            logs, _ = server.communicate()

        if not started and logs.strip():
            print("\nBackend error details:")
            print(last_lines(logs, 25))

else:
    report("FAIL", "Backend API cannot be tested")


# ========================================
# 8. SUMMARY
# ========================================

section("FINAL RESULT")

for name, count in results.items():
    print(f"{name}: {count}")

if results["FAIL"] == 0:
    print("\nKKD Studio passed the core checks.")
    print("Individual AI processing still needs real tests.")
else:
    print("\nSome features need fixing.")
    print("Copy the FAIL messages for troubleshooting.")

sys.exit(1 if results["FAIL"] else 0)
