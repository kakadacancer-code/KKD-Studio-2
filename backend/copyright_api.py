import json
import math
import re
import subprocess
import tempfile
import uuid

from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent
PROJECTS = ROOT / "data" / "projects"
MEDIA = ROOT / "data" / "media"

router = APIRouter(
    prefix="/api/projects",
    tags=["Copyright Review"],
)


class Marker(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    start: float
    end: float
    action: Literal["review", "mute", "cut"]
    reason: str = Field(default="", max_length=300)


class ReviewInput(BaseModel):
    status: Literal[
        "unknown",
        "owned",
        "licensed",
        "permission",
        "public_domain",
    ] = "unknown"
    notes: str = Field(default="", max_length=2000)
    markers: list[Marker] = Field(
        default_factory=list,
        max_length=30,
    )


def load(pid):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    path = PROJECTS / f"{pid}.json"

    if not path.is_file():
        raise HTTPException(404, "Project not found")

    return json.loads(path.read_text(encoding="utf-8"))


def save(project):
    path = PROJECTS / f"{project['id']}.json"
    temp = path.with_suffix(".tmp")

    temp.write_text(
        json.dumps(project, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    temp.replace(path)


def edited_source(project):
    pid = project["id"]
    url = project.get("edited")
    prefix = f"/media/{pid}/renders/"

    if not url or not url.startswith(prefix):
        raise HTTPException(
            400,
            "Export the edited MP4 in Timeline Editor first.",
        )

    filename = Path(url).name

    if url != prefix + filename:
        raise HTTPException(400, "Invalid edited video path")

    source = MEDIA / pid / "renders" / filename

    if not source.is_file():
        raise HTTPException(404, "Edited MP4 not found")

    return url, source


def execute(command, timeout=600):
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError("FFmpeg processing timed out")

    if result.returncode != 0:
        raise RuntimeError(result.stderr[-1200:])

    return result.stdout.strip()


def duration_of(source):
    return float(execute([
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(source),
    ], timeout=30))


def audio_exists(source):
    return bool(execute([
        "ffprobe", "-v", "error",
        "-select_streams", "a:0",
        "-show_entries", "stream=index",
        "-of", "csv=p=0",
        str(source),
    ], timeout=30))


def validate(markers, duration):
    previous_end = 0
    seen = set()

    for mark in sorted(markers, key=lambda m: m.start):
        if mark.id in seen:
            raise HTTPException(400, "Duplicate marker ID")

        seen.add(mark.id)

        if (
            not math.isfinite(mark.start)
            or not math.isfinite(mark.end)
            or mark.start < 0
            or mark.end > duration + 0.02
            or mark.end - mark.start < 0.15
        ):
            raise HTTPException(
                400, "Invalid review marker timing"
            )

        if mark.start < previous_end - 0.001:
            raise HTTPException(
                400, "Review markers must not overlap"
            )

        previous_end = mark.end


@router.get("/{pid}/rights")
def get_review(pid: str):
    project = load(pid)

    review = project.get("copyright_review") or {
        "status": "unknown",
        "notes": "",
        "markers": [],
        "source": None,
    }

    try:
        url, source = edited_source(project)
        duration = duration_of(source)
    except HTTPException:
        url = None
        duration = 0

    return {
        "source": url,
        "duration": duration,
        "stale": bool(
            review.get("source")
            and review["source"] != url
        ),
        "review": review,
    }


@router.put("/{pid}/rights")
def save_review(pid: str, body: ReviewInput):
    project = load(pid)
    source_url, source = edited_source(project)
    duration = duration_of(source)

    validate(body.markers, duration)

    previous = project.get("copyright_review") or {}

    if (
        previous.get("source")
        and previous["source"] != source_url
        and body.markers
    ):
        raise HTTPException(
            409,
            "The edited video changed. Reset old markers "
            "before saving a review of the new export.",
        )

    project["copyright_review"] = {
        **body.model_dump(),
        "source": source_url,
    }

    # An earlier reviewed output is no longer current.
    project["rights_exported"] = None

    save(project)
    return get_review(pid)


def build_sections(markers, duration):
    sections = []
    position = 0.0

    for marker in sorted(
        markers, key=lambda item: item["start"]
    ):
        start = float(marker["start"])
        end = float(marker["end"])

        if start - position >= 0.08:
            sections.append((position, start, "keep"))

        if marker["action"] != "cut":
            sections.append(
                (start, end, marker["action"])
            )

        position = end

    if duration - position >= 0.08:
        sections.append((position, duration, "keep"))

    return sections


@router.post("/{pid}/export-rights")
def export_reviewed(pid: str):
    project = load(pid)
    source_url, source = edited_source(project)

    review = project.get("copyright_review")

    if not review:
        raise HTTPException(
            400, "Save your copyright review first"
        )

    if review.get("source") != source_url:
        raise HTTPException(
            409,
            "The edited video changed. Review it again.",
        )

    duration = duration_of(source)
    marks = [Marker(**item) for item in review["markers"]]
    validate(marks, duration)

    sections = build_sections(
        review["markers"], duration
    )

    if not sections:
        raise HTTPException(
            400, "All footage was removed"
        )

    if len(sections) > 61:
        raise HTTPException(
            400, "Too many export sections"
        )

    folder = MEDIA / pid / "renders"
    folder.mkdir(parents=True, exist_ok=True)

    filename = (
        f"KKD_reviewed_{uuid.uuid4().hex[:8]}.mp4"
    )
    output = folder / filename

    try:
        has_audio = audio_exists(source)

        with tempfile.TemporaryDirectory(
            prefix="kkd_rights_"
        ) as temporary:
            work = Path(temporary)
            parts = []

            for index, (start, end, action) in enumerate(
                sections
            ):
                part = work / f"part_{index:03}.mp4"

                command = [
                    "ffmpeg", "-hide_banner",
                    "-loglevel", "error", "-y",
                    "-ss", f"{start:.3f}",
                    "-i", str(source),
                    "-t", f"{end - start:.3f}",
                    "-map", "0:v:0",
                    "-c:v", "libx264",
                    "-preset", "veryfast",
                    "-crf", "23",
                    "-vf", "fps=30,format=yuv420p",
                ]

                if has_audio:
                    command += [
                        "-map", "0:a:0",
                        "-c:a", "aac",
                        "-ar", "48000",
                        "-ac", "2",
                    ]

                    if action == "mute":
                        command += [
                            "-af", "volume=0"
                        ]
                else:
                    command += ["-an"]

                command.append(str(part))

                execute(command)
                parts.append(part)

            manifest = work / "concat.txt"
            manifest.write_text(
                "\n".join(
                    f"file '{part}'"
                    for part in parts
                ) + "\n",
                encoding="utf-8",
            )

            execute([
                "ffmpeg", "-hide_banner",
                "-loglevel", "error", "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", str(manifest),
                "-c", "copy",
                "-movflags", "+faststart",
                str(output),
            ])

        url = f"/media/{pid}/renders/{filename}"

        project["rights_exported"] = url
        save(project)

        return {"video": url}

    except Exception as error:
        output.unlink(missing_ok=True)
        raise HTTPException(
            400, f"Export failed: {error}"
        )


@router.get("/{pid}/download-reviewed")
def download_reviewed(pid: str):
    project = load(pid)
    url = project.get("rights_exported")
    prefix = f"/media/{pid}/renders/"

    if not url or not url.startswith(prefix):
        raise HTTPException(
            404, "No reviewed export is available"
        )

    if url != prefix + Path(url).name:
        raise HTTPException(400, "Invalid export path")

    file = MEDIA / pid / "renders" / Path(url).name

    if not file.is_file():
        raise HTTPException(
            404, "Reviewed export file is missing"
        )

    return FileResponse(
        file,
        media_type="video/mp4",
        filename=file.name,
    )
