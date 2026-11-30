import json
import math
import re
import subprocess
import tempfile
import uuid

from pathlib import Path

import numpy as np

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse, PlainTextResponse

ROOT = Path(__file__).resolve().parent
PROJECTS = ROOT / "data" / "projects"
MEDIA = ROOT / "data" / "media"

router = APIRouter(
    prefix="/api/projects",
    tags=["Timeline Audio & Subtitles"],
)


def load_project(pid):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    path = PROJECTS / f"{pid}.json"

    if not path.is_file():
        raise HTTPException(404, "Project not found")

    return json.loads(path.read_text(encoding="utf-8"))


def save_project(project):
    path = PROJECTS / f"{project['id']}.json"
    temporary = path.with_suffix(".tmp")

    temporary.write_text(
        json.dumps(project, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    temporary.replace(path)


def media_file(project, field, subfolder=""):
    pid = project["id"]
    url = project.get(field)
    prefix = f"/media/{pid}/"

    if not url or not url.startswith(prefix):
        raise HTTPException(
            400, f"{field} video is not available"
        )

    relative = url[len(prefix):]
    expected = (
        f"{subfolder}/{Path(relative).name}"
        if subfolder
        else Path(relative).name
    )

    if relative != expected:
        raise HTTPException(400, "Invalid media path")

    file = MEDIA / pid / expected

    if not file.is_file():
        raise HTTPException(404, "Video file missing")

    return file


def waveform_peaks(raw, bins):
    samples = np.frombuffer(raw, dtype="<i2", count=len(raw) // 2)
    count = len(samples)
    peaks = []
    for index in range(bins):
        # Ceiling division preserves the original sample-to-bucket mapping.
        start = (index * count + bins - 1) // bins
        end = ((index + 1) * count + bins - 1) // bins
        section = samples[start:end]
        peaks.append(max(int(section.max()), -int(section.min())) if section.size else 0)

    maximum = max(peaks) or 1
    return [round(value / maximum, 3) for value in peaks]


@router.get("/{pid}/waveform")
def get_waveform(
    pid: str,
    bins: int = Query(default=480, ge=80, le=1200),
):
    project = load_project(pid)
    source = media_file(project, "video")

    cache = MEDIA / pid / f"waveform_{bins}.json"
    stat = source.stat()

    fingerprint = {
        "filename": source.name,
        "size": stat.st_size,
        "modified": stat.st_mtime_ns,
    }

    if cache.is_file():
        try:
            cached = json.loads(cache.read_text())
            if cached.get("fingerprint") == fingerprint:
                return {"peaks": cached["peaks"]}
        except (ValueError, KeyError):
            pass

    process = subprocess.run(
        [
            "ffmpeg", "-hide_banner",
            "-loglevel", "error",
            "-i", str(source),
            "-vn",
            "-ac", "1",
            "-ar", "2000",
            "-f", "s16le",
            "pipe:1",
        ],
        capture_output=True,
        timeout=240,
    )

    normalized = waveform_peaks(process.stdout if process.returncode == 0 else b"", bins)

    cache.write_text(
        json.dumps({
            "fingerprint": fingerprint,
            "peaks": normalized,
        }),
        encoding="utf-8",
    )

    return {"peaks": normalized}


def make_captions(project):
    duration = float(project.get("duration") or 0)

    clips = project.get("edits") or [
        {"start": 0, "end": duration}
    ]

    segments = sorted(
        project.get("segments") or [],
        key=lambda item: float(item["start"]),
    )

    captions = []
    offset = 0.0

    for clip in clips:
        begin = float(clip["start"])
        finish = float(clip["end"])

        if (
            not math.isfinite(begin)
            or not math.isfinite(finish)
            or begin < 0
            or finish > duration + 0.05
            or finish <= begin
        ):
            raise HTTPException(
                400, "Invalid saved timeline"
            )

        for item in segments:
            text = str(
                item.get("translated")
                or item.get("original")
                or ""
            ).strip()

            if not text:
                continue

            source_start = float(item["start"])
            source_end = float(item["end"])

            intersection_start = max(begin, source_start)
            intersection_end = min(finish, source_end)

            if intersection_end - intersection_start < 0.05:
                continue

            captions.append({
                "start": offset + intersection_start - begin,
                "end": offset + intersection_end - begin,
                "text": text,
            })

        offset += finish - begin

    return captions


def srt_time(seconds):
    ms = max(0, round(seconds * 1000))

    hour, ms = divmod(ms, 3600000)
    minute, ms = divmod(ms, 60000)
    second, ms = divmod(ms, 1000)

    return (
        f"{hour:02}:{minute:02}:"
        f"{second:02},{ms:03}"
    )


def make_srt(project):
    captions = make_captions(project)
    blocks = []

    for index, caption in enumerate(captions, 1):
        blocks.append(
            f"{index}\n"
            f"{srt_time(caption['start'])} --> "
            f"{srt_time(caption['end'])}\n"
            f"{caption['text']}"
        )

    return "\n\n".join(blocks) + "\n"


@router.get("/{pid}/edited-subtitles.srt")
def download_edited_subtitles(pid: str):
    project = load_project(pid)

    return PlainTextResponse(
        make_srt(project),
        media_type="application/x-subrip",
        headers={
            "Content-Disposition":
                'attachment; filename="KKD_edited_subtitles.srt"'
        },
    )


@router.post("/{pid}/burn-subtitles")
def burn_subtitles(pid: str):
    project = load_project(pid)
    source = media_file(
        project, "edited", subfolder="renders"
    )

    captions = make_captions(project)

    if not captions:
        raise HTTPException(
            400, "No subtitles available to render"
        )

    render_dir = MEDIA / pid / "renders"
    render_dir.mkdir(parents=True, exist_ok=True)

    name = f"KKD_captioned_{uuid.uuid4().hex[:8]}.mp4"
    output = render_dir / name

    with tempfile.TemporaryDirectory(
        prefix="kkd_subtitles_"
    ) as temporary:
        srt_file = Path(temporary) / "captions.srt"
        srt_file.write_text(
            make_srt(project),
            encoding="utf-8",
        )

        process = subprocess.run(
            [
                "ffmpeg", "-y",
                "-i", str(source),
                "-vf", f"subtitles={srt_file}",
                "-map", "0:v:0",
                "-map", "0:a:0?",
                "-c:v", "libx264",
                "-preset", "veryfast",
                "-crf", "23",
                "-c:a", "copy",
                "-movflags", "+faststart",
                str(output),
            ],
            capture_output=True,
            text=True,
        )

    if process.returncode != 0:
        output.unlink(missing_ok=True)

        raise HTTPException(
            400,
            "Subtitle rendering failed: "
            + process.stderr[-900:],
        )

    project["captioned"] = (
        f"/media/{pid}/renders/{name}"
    )
    save_project(project)

    return {"captioned": project["captioned"]}


@router.get("/{pid}/download-captioned")
def download_captioned(pid: str):
    project = load_project(pid)

    file = media_file(
        project, "captioned", subfolder="renders"
    )

    return FileResponse(
        file,
        media_type="video/mp4",
        filename=file.name,
    )
