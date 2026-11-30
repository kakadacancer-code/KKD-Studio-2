import json
import math
import re
import shutil
import subprocess
import tempfile
import uuid

from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent
MEDIA = ROOT / "data" / "media"
PROJECTS = ROOT / "data" / "projects"

router = APIRouter(
    prefix="/api/projects",
    tags=["Video Timeline"],
)


class SourceRange(BaseModel):
    start: float
    end: float


class Clip(SourceRange):
    id: str = Field(min_length=1, max_length=64)


class TimelineInput(BaseModel):
    clips: list[Clip]


class ExportInput(BaseModel):
    use_dubbed: bool = False


def load(pid):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    path = PROJECTS / f"{pid}.json"

    if not path.exists():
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


def validate(clips, duration):
    if not 1 <= len(clips) <= 60:
        raise HTTPException(400, "Use between 1 and 60 clips")

    total = 0
    ids = set()

    for clip in clips:
        if clip.id in ids:
            raise HTTPException(400, "Duplicate clip ID")
        ids.add(clip.id)

        if not math.isfinite(clip.start) or not math.isfinite(clip.end):
            raise HTTPException(400, "Invalid clip timing")

        if (
            clip.start < 0
            or clip.end > duration + 0.05
            or clip.end < clip.start + 0.1
        ):
            raise HTTPException(400, "Clip is outside video duration")

        total += clip.end - clip.start

    if len(clips) > 1 and total > 10800:
        raise HTTPException(
            400,
            "Multi-clip sequences can be up to 3 hours long",
        )


def run(command):
    result = subprocess.run(
        command,
        capture_output=True,
        text=True,
    )

    if result.returncode != 0:
        raise RuntimeError(result.stderr[-1200:])

    return result.stdout.strip()


def get_media(pid, project, use_dubbed=False):
    if use_dubbed:
        url = project.get("rendered")
        prefix = f"/media/{pid}/renders/"
        directory = MEDIA / pid / "renders"
    else:
        url = project.get("video")
        prefix = f"/media/{pid}/"
        directory = MEDIA / pid

    if not url or not url.startswith(prefix):
        raise HTTPException(
            400,
            "Requested video source is unavailable",
        )

    path = directory / Path(url).name

    if not path.is_file():
        raise HTTPException(404, "Video file missing")

    return path


def has_audio(path):
    output = run([
        "ffprobe", "-v", "error",
        "-select_streams", "a:0",
        "-show_entries", "stream=index",
        "-of", "csv=p=0",
        str(path),
    ])
    return bool(output)


def media_duration(source):
    return float(run([
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        str(source),
    ]))


def render_clip(source, clip, output, audio, *, faststart=True):
    length = clip.end - clip.start

    command = [
        "ffmpeg", "-hide_banner",
        "-loglevel", "error", "-y",
        "-ss", f"{clip.start:.3f}",
        "-i", str(source),
        "-t", f"{length:.3f}",
        "-map", "0:v:0",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "23",
        "-vf", "fps=30,format=yuv420p",
    ]

    if audio:
        command += [
            "-map", "0:a:0",
            "-c:a", "aac",
            "-ar", "48000",
            "-ac", "2",
        ]
    else:
        command += ["-an"]

    if faststart:
        command += ["-movflags", "+faststart"]
    command.append(str(output))
    run(command)


@router.post("/{pid}/clip-project", status_code=201)
def create_clip_project(pid: str, body: SourceRange):
    parent = load(pid)
    source = get_media(pid, parent)
    clip = Clip(id="source", start=body.start, end=body.end)
    validate([clip], media_duration(source))
    if not has_audio(source):
        raise HTTPException(400, "Choose a source video with an audio track to transcribe.")

    clip_id = uuid.uuid4().hex[:12]
    folder = MEDIA / clip_id
    folder.mkdir()
    output = folder / "clip.mp4"
    try:
        render_clip(source, clip, output, audio=True)
        project = {
            "id": clip_id,
            "name": f"{parent['name']} · {timedelta(seconds=clip.start)}–{timedelta(seconds=clip.end)}",
            "created_at": datetime.now(timezone.utc).isoformat(),
            "video": f"/media/{clip_id}/{output.name}",
            "duration": media_duration(output),
            "segments": [],
            "source_range": {"project_id": pid, "start": clip.start, "end": clip.end},
        }
        save(project)
        return project
    except Exception as error:
        shutil.rmtree(folder)
        raise HTTPException(400, f"Could not prepare the clip: {error}") from error


@router.put("/{pid}/edits")
def save_edits(pid: str, body: TimelineInput):
    project = load(pid)
    clips = body.clips

    validate(clips, float(project.get("duration") or 0))

    project["edits"] = [
        clip.model_dump() for clip in clips
    ]

    save(project)
    return {"clips": project["edits"]}


@router.post("/{pid}/export-edits")
def export_edits(pid: str, body: ExportInput):
    project = load(pid)
    duration = float(project.get("duration") or 0)

    clips = project.get("edits") or [
        {
            "id": "original",
            "start": 0,
            "end": duration,
        }
    ]

    parsed = [Clip(**clip) for clip in clips]
    validate(parsed, duration)

    source = get_media(pid, project, body.use_dubbed)

    source_duration = media_duration(source)

    if any(clip.end > source_duration + 0.05 for clip in parsed):
        raise HTTPException(400, "Clip exceeds source duration")

    render_dir = MEDIA / pid / "renders"
    render_dir.mkdir(parents=True, exist_ok=True)

    filename = f"KKD_edited_{uuid.uuid4().hex[:8]}.mp4"
    output = render_dir / filename

    try:
        audio = has_audio(source)

        with tempfile.TemporaryDirectory() as tempdir:
            folder = Path(tempdir)
            parts = []

            for index, clip in enumerate(parsed):
                part = output if len(parsed) == 1 else folder / f"part_{index:03d}.mp4"
                render_clip(source, clip, part, audio, faststart=part == output)
                parts.append(part)

            if len(parts) > 1:
                manifest = folder / "concat.txt"
                manifest.write_text(
                    "\n".join(
                        f"file '{part}'" for part in parts
                    ) + "\n",
                    encoding="utf-8",
                )

                run([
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
        # A long export can finish after other project edits have been saved.
        project = load(pid)
        project["edited"] = url
        save(project)

        return {"edited": url}

    except Exception as error:
        output.unlink(missing_ok=True)
        raise HTTPException(400, str(error))


@router.get("/{pid}/download-edited")
def download_edited(pid: str):
    project = load(pid)
    url = project.get("edited")
    prefix = f"/media/{pid}/renders/"

    if not url or not url.startswith(prefix):
        raise HTTPException(404, "No edited video available")

    path = MEDIA / pid / "renders" / Path(url).name

    if not path.is_file():
        raise HTTPException(404, "Edited video missing")

    return FileResponse(
        path,
        media_type="video/mp4",
        filename=path.name,
    )
