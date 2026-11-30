import json
import math
import re
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent
PROJECTS = ROOT / "data" / "projects"

router = APIRouter(
    prefix="/api/projects",
    tags=["Subtitle Saving"],
)


class SubtitleUpdate(BaseModel):
    segments: list[dict[str, Any]]


@router.put("/{pid}/segments")
def save_subtitles(pid: str, body: SubtitleUpdate):

    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(
            status_code=400,
            detail="Invalid project ID",
        )

    project_path = PROJECTS / f"{pid}.json"

    if not project_path.is_file():
        raise HTTPException(
            status_code=404,
            detail="Project not found",
        )

    if len(body.segments) > 10000:
        raise HTTPException(
            status_code=400,
            detail="Too many subtitles",
        )

    for index, segment in enumerate(body.segments, 1):
        try:
            start = float(segment["start"])
            end = float(segment["end"])
        except (KeyError, TypeError, ValueError):
            raise HTTPException(
                status_code=400,
                detail=f"Invalid timing in subtitle {index}",
            )

        if (
            not math.isfinite(start)
            or not math.isfinite(end)
            or start < 0
            or end <= start
        ):
            raise HTTPException(
                status_code=400,
                detail=f"Invalid timing in subtitle {index}",
            )

    project = json.loads(
        project_path.read_text(encoding="utf-8")
    )

    # Keep all subtitle fields, including generated voice metadata.
    project["segments"] = body.segments

    temporary = project_path.with_suffix(".tmp")

    temporary.write_text(
        json.dumps(
            project,
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    temporary.replace(project_path)

    return {
        "message": "Subtitles saved successfully",
        "segments": project["segments"],
    }
