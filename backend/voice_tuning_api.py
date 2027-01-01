import re
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

import dubbing_api as dubbing
from project_activity import json_write_lock
from services.voice_gender import (
    segment_gender,
    set_speaker_gender,
    sync_project_genders,
    voice_for_gender,
)

router = APIRouter(
    prefix="/api/projects",
    tags=["Voice Tuning"],
)


class VoiceSettings(BaseModel):
    voice: Literal[
        "km-KH-PisethNeural",
        "km-KH-SreymomNeural",
    ] = "km-KH-PisethNeural"

    gender: Literal["female", "male"] | None = None

    rate: int = Field(
        default=0,
        ge=-20,
        le=20,
    )


@router.post("/{pid}/dub-line/{segment_id}")
async def regenerate_dialogue_line(
    pid: str,
    segment_id: str,
    settings: VoiceSettings,
):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    # Reuse the existing project ID validation.
    with json_write_lock(dubbing.PROJECTS / f"{pid}.json"):
        project = dubbing.load_project(pid)
        segments = project.get("segments", [])

        segment = next(
            (
                item
                for item in segments
                if item.get("id") == segment_id
            ),
            None,
        )

        if segment is None:
            raise HTTPException(
                status_code=404,
                detail="Dialogue segment not found",
            )

        translation = str(
            segment.get("translated") or ""
        ).strip()

        if not translation:
            raise HTTPException(
                status_code=400,
                detail="Translate this dialogue to Khmer first",
            )

        if settings.gender:
            try:
                set_speaker_gender(
                    project,
                    settings.gender,
                    segment_id=segment_id,
                )
            except KeyError as error:
                raise HTTPException(404, str(error).strip("'")) from error
            except ValueError as error:
                raise HTTPException(400, str(error)) from error
            sync_project_genders(project)
            dubbing.save_project(project)
            segment = next(
                item for item in project["segments"]
                if item.get("id") == segment_id
            )

    gender = segment_gender(project, segment)
    voice = voice_for_gender(gender) if gender else settings.voice

    try:
        # This function saves the generated MP3,
        # voice selection, rate and duration
        # inside the existing project.
        project, segment = await dubbing.create_voice(
            project,
            segment,
            voice,
            settings.rate,
        )

    except Exception as error:
        raise HTTPException(
            status_code=502,
            detail=(
                "Khmer voice generation failed: "
                + str(error)[:350]
            ),
        )

    return {
        "message": "Voice generated successfully",
        "segment": segment,
        "segments": project["segments"],
        "speaker_genders": project.get("speaker_genders") or {},
    }


# KKD_AUTO_FIT_V1
import json as _fit_json
import re as _fit_re
import subprocess as _fit_subprocess
import shutil as _fit_shutil
import uuid as _fit_uuid
from pathlib import Path as _FitPath
from fastapi import HTTPException as _FitHTTPException


def _fit_duration(path):
    result = _fit_subprocess.run(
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

    if result.returncode != 0:
        raise _FitHTTPException(
            422, "Cannot read voice duration"
        )

    try:
        duration = float(result.stdout.strip())
    except ValueError:
        raise _FitHTTPException(
            422, "Invalid voice duration"
        )

    if not 0.05 < duration < 1800:
        raise _FitHTTPException(
            422, "Unsupported audio duration"
        )

    return duration


@router.post("/{pid}/auto-fit/{segment_id}")
def auto_fit_voice_line(pid: str, segment_id: str):

    if not _fit_re.fullmatch(r"[0-9a-f]{12}", pid):
        raise _FitHTTPException(400, "Invalid project ID")

    if not (
        _fit_shutil.which("ffmpeg")
        and _fit_shutil.which("ffprobe")
    ):
        raise _FitHTTPException(
            503, "FFmpeg and ffprobe are required"
        )

    root = _FitPath(__file__).resolve().parent
    project_file = root / "data" / "projects" / f"{pid}.json"

    if not project_file.is_file():
        raise _FitHTTPException(404, "Project not found")

    project = _fit_json.loads(
        project_file.read_text(encoding="utf-8")
    )
    sync_project_genders(project)

    segment = next(
        (
            row for row in project.get("segments", [])
            if str(row.get("id")) == segment_id
        ),
        None,
    )

    if segment is None:
        raise _FitHTTPException(404, "Subtitle not found")

    window = (
        float(segment["end"])
        - float(segment["start"])
    )

    if window <= 0:
        raise _FitHTTPException(
            422, "Invalid subtitle timing"
        )

    base_url = f"/media/{pid}/voices/"
    audio_url = str(segment.get("audio") or "")

    if not audio_url.startswith(base_url):
        raise _FitHTTPException(
            422, "Generate the voice before using Auto Fit"
        )

    voice_dir = (
        root / "data" / "media" / pid / "voices"
    ).resolve()

    source = (
        voice_dir / audio_url[len(base_url):]
    ).resolve()

    if (
        not source.is_relative_to(voice_dir)
        or not source.is_file()
    ):
        raise _FitHTTPException(
            404, "Voice audio file not found"
        )

    duration = _fit_duration(source)

    if duration <= window + 0.02:
        ratio = 1.0
        segment["dub_seconds"] = round(duration, 3)
        message = "Voice already fits"

    else:
        ratio = (duration / window) * 1.015

        # Avoid extremely unnatural speech.
        if ratio > 1.9:
            raise _FitHTTPException(
                422,
                "Required speed exceeds 1.9x. "
                "Shorten the Khmer translation or "
                "extend its subtitle timing."
            )

        output = voice_dir / (
            source.stem
            + "_fit_"
            + _fit_uuid.uuid4().hex[:8]
            + ".mp3"
        )

        command = [
            "ffmpeg",
            "-hide_banner",
            "-loglevel", "error",
            "-y",
            "-i", str(source),
            "-vn",
            "-af", f"atempo={ratio:.6f}",
            "-codec:a", "libmp3lame",
            "-q:a", "3",
            str(output),
        ]

        result = _fit_subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=180,
        )

        if result.returncode != 0 or not output.is_file():
            output.unlink(missing_ok=True)
            raise _FitHTTPException(
                502,
                "FFmpeg failed: " + result.stderr[-400:]
            )

        fitted_duration = _fit_duration(output)

        if fitted_duration > window + 0.05:
            output.unlink(missing_ok=True)
            raise _FitHTTPException(
                422, "Fitted voice is still too long"
            )

        # Point this subtitle to the new fitted voice.
        # The original MP3 remains untouched.
        segment["audio"] = base_url + output.name
        segment["dub_seconds"] = round(fitted_duration, 3)
        segment["fit_speed"] = round(ratio, 3)

        message = "Voice fitted successfully"

    temporary = project_file.with_suffix(".fit_tmp")

    temporary.write_text(
        _fit_json.dumps(
            project,
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    temporary.replace(project_file)

    return {
        "message": message,
        "speed": round(ratio, 3),
        "segment": segment,
        "segments": project["segments"],
        "speaker_genders": project.get("speaker_genders") or {},
    }


# KKD_SMART_VOICE_FIT_V1
from voice_fit_service import fit_voices


@router.post("/{pid}/fit-voices")
def fit_all_project_voices(pid: str):
    try:
        return fit_voices(pid)
    except FileNotFoundError as error:
        raise HTTPException(404, str(error))
    except ValueError as error:
        raise HTTPException(400, str(error))
    except RuntimeError as error:
        raise HTTPException(409, str(error))


@router.post("/{pid}/fit-voices/{segment_id}")
def fit_one_project_voice(pid: str, segment_id: str):
    try:
        result = fit_voices(pid, only_id=segment_id)

        result["speed"] = (
            result["fixed"][0]["speed"]
            if result["fixed"]
            else 1.0
        )

        result["message"] = (
            "Voice fitted successfully"
            if result["fixed"]
            else "Voice fitting checked"
        )

        return result

    except FileNotFoundError as error:
        raise HTTPException(404, str(error))
    except ValueError as error:
        raise HTTPException(400, str(error))
    except RuntimeError as error:
        raise HTTPException(409, str(error))
