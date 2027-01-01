
import json
import logging
import math
import re
import uuid
from functools import lru_cache
from pathlib import Path

from faster_whisper import WhisperModel
from faster_whisper.utils import download_model
from fastapi import APIRouter, HTTPException
from fastapi.responses import PlainTextResponse
from huggingface_hub.errors import LocalEntryNotFoundError
from pydantic import BaseModel, ConfigDict
from project_activity import json_write_lock, write_json_file
from services.voice_gender import (
    GENDER_SOURCE_DETECTED,
    reconcile_genders,
    sync_project_genders,
    voice_for_gender,
)
from services.voice_gender_detection import detect_segment_genders
from services.voice_metadata import clear_voice, voice_key, voice_settings

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
PROJECTS = DATA / "projects"
MEDIA = DATA / "media"
logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/api/projects",
    tags=["AI Transcription"],
)


class Subtitle(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    start: float
    end: float
    original: str
    translated: str = ""
    speaker: str = "Speaker 1"
    gender: str | None = None
    voice: str = "km-KH-PisethNeural"
    audio: str | None = None
    tts_key: str | None = None
    tts_rate: int = 0
    dub_seconds: float | None = None


class SubtitleUpdate(BaseModel):
    segments: list[Subtitle]


def project_file(pid: str):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    path = PROJECTS / f"{pid}.json"

    if not path.is_file():
        raise HTTPException(404, "Project not found")

    return path


def load_project(pid: str):
    path = project_file(pid)
    project = json.loads(path.read_text(encoding="utf-8"))
    sync_project_genders(project)
    return project


def save_project(project: dict):
    write_json_file(project_file(project["id"]), project)


def complete_whisper_snapshot(path: Path) -> bool:
    return (all((path / name).is_file() for name in ("config.json", "model.bin", "tokenizer.json"))
            and any((path / name).is_file() for name in ("vocabulary.txt", "vocabulary.json")))


@lru_cache(maxsize=2)
def get_model(size: str):
    try:
        cached = Path(download_model(size, local_files_only=True))
    except LocalEntryNotFoundError:
        cached = None

    if cached is None or not complete_whisper_snapshot(cached):
        try:
            cached = Path(download_model(size))
        except Exception as error:
            logger.warning("Could not download Whisper %s", size, exc_info=True)
            raise HTTPException(503, f"Could not download the Whisper {size} model. Check the connection and retry.") from error
        if not complete_whisper_snapshot(cached):
            raise HTTPException(503, f"The Whisper {size} model download is incomplete. Try again when the model server is reachable.")

    return WhisperModel(str(cached), device="cpu", compute_type="int8", local_files_only=True)


@router.post("/{pid}/transcribe")
def transcribe_video(
    pid: str,
    model_size: str = "base",
):
    if model_size not in ("tiny", "base", "small"):
        raise HTTPException(400, "Invalid Whisper model")

    project = load_project(pid)
    video = project.get("video")

    if not video:
        raise HTTPException(400, "Upload a video first")

    if not video.startswith(f"/media/{pid}/"):
        raise HTTPException(400, "Invalid media location")

    source = MEDIA / pid / Path(video).name

    if not source.is_file():
        raise HTTPException(404, "Video file not found")

    try:
        model = get_model(model_size)

        segments, info = model.transcribe(
            str(source),
            language="zh",
            beam_size=5,
            vad_filter=True,
        )

        result = []

        for segment in segments:
            text = segment.text.strip()

            if not text:
                continue

            result.append({
                "id": uuid.uuid4().hex[:12],
                "start": round(segment.start, 3),
                "end": round(segment.end, 3),
                "original": text,
                "translated": "",
                "speaker": "Speaker 1",
            })

        # Match every subtitle to the original speaker's gender in the movie:
        # female movie voice -> female Khmer voice, male -> male Khmer voice.
        try:
            detected = detect_segment_genders(source, result)
        except Exception:
            logger.warning("Speaker gender detection failed for %s", source, exc_info=True)
            detected = [None] * len(result)
        for row, gender in zip(result, detected):
            gender = gender or "male"
            row["gender"] = gender
            row["voice"] = voice_for_gender(gender)
            row["gender_source"] = GENDER_SOURCE_DETECTED

        with json_write_lock(project_file(pid)):
            current = load_project(pid)
            if current.get("video") != video or current.get("segments") != project.get("segments"):
                raise HTTPException(409, "The video or subtitles changed during transcription. Retry to use the edits.")
            current["segments"] = result
            current.pop("speaker_genders", None)
            save_project(current)

        return {
            "detected_language": info.language,
            "segments": result,
        }

    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(
            500,
            f"Transcription failed: {error}",
        )


@router.put("/{pid}/segments")
def update_subtitles(
    pid: str,
    body: SubtitleUpdate,
):
    if len(body.segments) > 10000:
        raise HTTPException(400, "Too many subtitles")

    for subtitle in body.segments:
        if not (0 <= subtitle.start < subtitle.end and math.isfinite(subtitle.end)):
            raise HTTPException(400, "Subtitle timing is invalid")

    with json_write_lock(project_file(pid)):
        project = load_project(pid)
        previous = {}
        for row in project.get("segments", []):
            line_id = str(row.get("id"))
            # Older projects can contain duplicate IDs. Only inherit metadata from a unique match.
            previous[line_id] = row if line_id not in previous else None
        result = []
        for subtitle in body.segments:
            old = previous.get(subtitle.id) or {}
            row = subtitle.model_dump()
            # Keep legacy rows without gender metadata exactly as they were.
            if "gender" not in subtitle.model_fields_set and "gender" not in old:
                row.pop("gender", None)
            # Editing dialogue or timing does not require resending generated metadata.
            for key in old.keys() - subtitle.model_fields_set:
                row[key] = old[key]
            result.append(row)
        project["segments"] = result
        try:
            reconcile_genders(project, result, previous)
        except ValueError as error:
            raise HTTPException(400, str(error)) from error
        for row in result:
            if row.get("audio"):
                settings = voice_settings(row)
                if row.get("tts_key"):
                    stale = row["tts_key"] != voice_key(*settings)
                else:
                    old = previous.get(str(row.get("id"))) or {}
                    stale = old.get("audio") == row["audio"] and voice_settings(old) != settings
                if stale:
                    clear_voice(row)
        project["segments"] = result
        save_project(project)

    return {"segments": result, "speaker_genders": project.get("speaker_genders") or {}}


def srt_time(value: float):
    milliseconds = round(value * 1000)

    hours, milliseconds = divmod(
        milliseconds, 3600000
    )
    minutes, milliseconds = divmod(
        milliseconds, 60000
    )
    seconds, milliseconds = divmod(
        milliseconds, 1000
    )

    return (
        f"{hours:02}:{minutes:02}:"
        f"{seconds:02},{milliseconds:03}"
    )


@router.get("/{pid}/subtitles.srt")
def download_subtitles(pid: str):
    project = load_project(pid)
    blocks = []

    for index, item in enumerate(
        project.get("segments", []),
        start=1,
    ):
        text = (
            item.get("translated")
            or item.get("original")
            or ""
        )

        blocks.append(
            f"{index}\n"
            f"{srt_time(item['start'])} --> "
            f"{srt_time(item['end'])}\n"
            f"{text}"
        )

    return PlainTextResponse(
        "\n\n".join(blocks) + "\n",
        headers={
            "Content-Disposition": (
                'attachment; filename="KKD_subtitles.srt"'
            )
        },
    )
