import json
import re

from pathlib import Path
from fastapi import APIRouter, HTTPException
from services.voice_gender import segment_gender, sync_project_genders, voice_for_gender
from services.voice_metadata import voice_key, voice_settings

ROOT = Path(__file__).resolve().parent
PROJECTS = ROOT / "data" / "projects"
MEDIA = ROOT / "data" / "media"

router = APIRouter(
    prefix="/api/projects",
    tags=["Dubbing Review"],
)


@router.get("/{pid}/dubbing-review")
def dubbing_review(pid: str):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    project_file = PROJECTS / f"{pid}.json"

    if not project_file.is_file():
        raise HTTPException(404, "Project not found")

    project = json.loads(
        project_file.read_text(encoding="utf-8")
    )
    sync_project_genders(project)

    segments = project.get("segments") or []
    result = []
    previous_end = -1.0

    for index, row in enumerate(
        sorted(
            segments,
            key=lambda s: float(s["start"]),
        ),
        start=1,
    ):
        start = float(row["start"])
        end = float(row["end"])
        window = max(0, end - start)

        translated, voice, rate = voice_settings(row)
        gender = segment_gender(project, row)
        if gender and voice != voice_for_gender(gender):
            voice = voice_for_gender(gender)
        audio_url = row.get("audio") or ""

        duration = float(
            row.get("dub_seconds") or 0
        )

        expected_key = voice_key(translated, voice, rate)

        audio_valid = (
            isinstance(audio_url, str)
            and audio_url.startswith(
                f"/media/{pid}/voices/"
            )
            and (
                MEDIA / pid / "voices"
                / Path(audio_url).name
            ).is_file()
        )

        ratio = duration / window if window > 0 else 0

        if not translated:
            status = "Needs Khmer translation"
        elif not audio_url:
            status = "Generate voice"
        elif row.get("tts_key") != expected_key:
            status = "Regenerate changed voice"
        elif not audio_valid:
            status = "Voice file missing"
        elif start < previous_end - 0.03:
            status = "Overlapping dialogue"
        elif duration <= 0:
            status = "Unknown voice length"
        elif ratio > 1.35:
            status = "Voice too long"
        elif ratio > 1.0:
            status = "Needs speed adjustment"
        else:
            status = "Ready"

        result.append({
            "id": row["id"],
            "number": index,
            "status": status,
            "voice_seconds": round(duration, 2),
            "window_seconds": round(window, 2),
            "speed_ratio": round(ratio, 2),
            "audio_ready": audio_valid,
        })

        previous_end = max(previous_end, end)

    return {
        "items": result,
        "total": len(result),
    }
