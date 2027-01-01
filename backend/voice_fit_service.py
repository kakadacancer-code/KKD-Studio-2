import json
import math
import os
import re
import shutil
import subprocess
import threading
import uuid
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit, unquote

from services.voice_gender import sync_project_genders

ROOT = Path(__file__).resolve().parent
MEDIA = ROOT / "data" / "media"
PROJECTS = ROOT / "data" / "projects"

fit_lock = threading.Lock()


def audio_duration(path):
    stat = path.stat()
    return _probe_duration(path, (stat.st_ino, stat.st_ctime_ns, stat.st_size))


@lru_cache(maxsize=8192)
def _probe_duration(path, version):
    result = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        timeout=30,
    )

    if result.returncode:
        raise ValueError(result.stderr[-200:])

    duration = float(result.stdout.strip())

    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Invalid audio duration")

    return duration


def resolve_voice(pid, url):
    parsed = urlsplit(str(url))
    pathname = unquote(parsed.path)
    prefix = f"/media/{pid}/"

    if parsed.scheme and parsed.scheme not in (
        "http", "https"
    ):
        raise ValueError("Unsupported voice URL")

    if pathname.startswith(prefix):
        relative = pathname[len(prefix):]
    elif not parsed.scheme and not pathname.startswith("/"):
        relative = pathname
    else:
        raise ValueError("Voice path is outside this project")

    root = (MEDIA / pid).resolve()
    path = (root / relative).resolve()

    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError("Voice MP3 missing or inaccessible")

    return path


def tempo_factors(speed):
    while speed > 2:
        yield 2.0
        speed /= 2
    yield speed


def tempo_chain(speed):
    return ",".join(f"atempo={factor:.8f}" for factor in tempo_factors(speed))


def fit_voices(pid, only_id=None):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise ValueError("Invalid project ID")

    if not all(
        shutil.which(name)
        for name in ("ffmpeg", "ffprobe")
    ):
        raise RuntimeError("FFmpeg and ffprobe are required")

    file = PROJECTS / f"{pid}.json"

    if not file.is_file():
        raise FileNotFoundError("Project not found")

    if not fit_lock.acquire(blocking=False):
        raise RuntimeError("Voice fitting already running")

    try:
        project = json.loads(
            file.read_text(encoding="utf-8")
        )

        segments = project.get("segments", [])

        if not isinstance(segments, list):
            raise ValueError("Invalid subtitle data")

        genders_changed = sync_project_genders(project)

        ordered = sorted(
            segments,
            key=lambda row: float(row["start"]),
        )

        movie_duration = float(project.get("duration") or 0)

        if (
            not math.isfinite(movie_duration)
            or movie_duration <= 0
        ):
            raise ValueError("Movie duration is unavailable")

        report = {
            "fixed": [],
            "already_fit": [],
            "needs_edit": [],
            "errors": [],
        }

        changed = genders_changed

        for index, row in enumerate(ordered):
            segment_id = str(row.get("id", ""))

            if only_id is not None and segment_id != str(only_id):
                continue

            if not row.get("audio"):
                continue

            try:
                start = float(row["start"])
                end = float(row["end"])

                next_start = (
                    float(ordered[index + 1]["start"])
                    if index + 1 < len(ordered)
                    else movie_duration
                )

                # Never move the original dialogue start.
                available = (
                    min(end, next_start, movie_duration)
                    - start
                )

                if available <= 0.15:
                    raise ValueError(
                        "No usable dialogue window. "
                        "Check subtitle timing."
                    )

                source = resolve_voice(pid, row["audio"])
                duration = audio_duration(source)

                if duration <= available + 0.01:
                    if abs(
                        float(row.get("dub_seconds") or 0)
                        - duration
                    ) > 0.01:
                        row["dub_seconds"] = round(duration, 3)
                        changed = True

                    report["already_fit"].append(segment_id)
                    continue

                # Leave a little space at the end.
                target = available - 0.055

                if target <= 0.10:
                    raise ValueError("Dialogue window too short")

                speed = duration / target * 1.015

                # Beyond this limit, human editing is safer.
                if speed > 3.0:
                    report["needs_edit"].append({
                        "id": segment_id,
                        "speed_needed": round(speed, 2),
                        "reason": "Shorten Khmer translation",
                    })
                    continue

                output = source.with_name(
                    f"{source.stem}_fitted_"
                    f"{uuid.uuid4().hex[:8]}.mp3"
                )

                temporary_audio = output.with_suffix(".temp.mp3")

                try:
                    command = [
                        "ffmpeg",
                        "-hide_banner", "-loglevel", "error",
                        "-nostdin", "-y",
                        "-i", str(source),
                        "-vn",
                        "-af", tempo_chain(speed),
                        "-c:a", "libmp3lame",
                        "-q:a", "3",
                        str(temporary_audio),
                    ]

                    process = subprocess.run(
                        command,
                        capture_output=True,
                        text=True,
                        timeout=180,
                    )

                    if process.returncode:
                        raise RuntimeError(
                            process.stderr[-300:]
                        )

                    actual = audio_duration(temporary_audio)

                    if actual > available + 0.015:
                        raise ValueError(
                            "Fitted audio still exceeds window"
                        )

                    os.replace(temporary_audio, output)

                finally:
                    temporary_audio.unlink(missing_ok=True)

                relative = output.relative_to(
                    (MEDIA / pid).resolve()
                ).as_posix()

                row["audio"] = f"/media/{pid}/{relative}"
                row["dub_seconds"] = round(actual, 3)
                row["fit_speed"] = round(speed, 3)

                changed = True

                report["fixed"].append({
                    "id": segment_id,
                    "start": start,
                    "before": round(duration, 3),
                    "after": round(actual, 3),
                    "speed": round(speed, 2),
                })

            except Exception as error:
                report["errors"].append({
                    "id": segment_id,
                    "error": str(error)[:250],
                })

        if changed:
            backup = file.with_name(
                file.name
                + ".before_voice_fit_"
                + datetime.now().strftime("%Y%m%d_%H%M%S")
                + ".bak"
            )

            shutil.copy2(file, backup)

            temporary_project = file.with_name(
                file.stem
                + "_fit_"
                + uuid.uuid4().hex[:8]
                + ".tmp"
            )

            try:
                temporary_project.write_text(
                    json.dumps(
                        project,
                        ensure_ascii=False,
                        indent=2,
                    ),
                    encoding="utf-8",
                )

                os.replace(temporary_project, file)

            finally:
                temporary_project.unlink(missing_ok=True)

        report["segments"] = segments
        return report

    finally:
        fit_lock.release()
