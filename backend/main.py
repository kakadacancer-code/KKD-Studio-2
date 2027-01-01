import asyncio
import json
import re
import shutil
import subprocess
import uuid
from contextlib import ExitStack
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from project_activity import json_write_lock, project_activity, write_json_file
from services.voice_gender import sync_project_genders


ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
PROJECTS = DATA / "projects"
MEDIA = DATA / "media"

PROJECTS.mkdir(parents=True, exist_ok=True)
MEDIA.mkdir(parents=True, exist_ok=True)

async def guard_project_operation(request: Request):
    pid = request.path_params.get("pid")
    if pid and (request.method in {"POST", "PUT", "PATCH", "DELETE"} or request.url.path.endswith("/waveform")):
        path = get_path(pid)
        if not path.is_file():
            if request.method != "DELETE":
                raise HTTPException(404, "Project not found")
        else:
            deleting = request.method == "DELETE"
            with ExitStack() as activity:
                try:
                    activity.enter_context(project_activity(path, deleting=deleting))
                except HTTPException as exc:
                    if deleting or exc.status_code != 409:
                        raise
                    # A Studio update briefly tests this lock between requests.
                    # Give it time to release before rejecting the next batch.
                    await asyncio.sleep(0.05)
                    activity.enter_context(project_activity(path))
                yield
            return
    yield


app = FastAPI(title="KKD Studio 2.0", dependencies=[Depends(guard_project_operation)])

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:4173",
        "http://127.0.0.1:4173",
        "http://localhost:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5173",
        "http://127.0.0.1:5174",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/media", StaticFiles(directory=MEDIA), name="media")


class ProjectInput(BaseModel):
    name: str = "Untitled Project"


def get_path(pid):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    return PROJECTS / f"{pid}.json"


def load(pid):
    path = get_path(pid)

    if not path.exists():
        raise HTTPException(404, "Project not found")

    return json.loads(path.read_text(encoding="utf-8"))


def save(project):
    write_json_file(get_path(project["id"]), project)


def probe(path):
    result = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
    )

    if result.returncode != 0:
        raise ValueError("Could not read video information")

    return float(result.stdout.strip())


@app.get("/api/health")
@app.get("/health")
def health():
    return {"status": "Connected", "app": "KKD Studio"}


@lru_cache(maxsize=512)
def project_summary(path, version):
    # The stat signature changes for both in-place writes and atomic replacements.
    project = json.loads(path.read_text(encoding="utf-8"))
    summary = {key: project.get(key) for key in ("id", "name", "created_at", "video", "duration")}
    summary["segment_count"] = len(project.get("segments") or [])
    return summary


@app.get("/api/projects")
def list_projects(summary: bool = False):
    result = []

    for path in PROJECTS.glob("*.json"):
        try:
            if summary:
                stat = path.stat()
                version = (stat.st_ino, stat.st_ctime_ns, stat.st_size)
                result.append(project_summary(path, version))
            else:
                result.append(json.loads(path.read_text(encoding="utf-8")))
        except Exception:
            pass

    return sorted(
        result,
        key=lambda p: p.get("created_at", ""),
        reverse=True,
    )


@app.post("/api/projects")
def create_project(body: ProjectInput):
    pid = uuid.uuid4().hex[:12]

    project = {
        "id": pid,
        "name": body.name.strip() or "Untitled Project",
        "created_at": datetime.now(timezone.utc).isoformat(),
        "video": None,
        "duration": 0,
        "segments": [],
    }

    save(project)
    return project


@app.get("/api/projects/{pid}")
def get_project(pid: str):
    project = load(pid)
    sync_project_genders(project)
    if project.get("dubbed_outputs") and project.get("dubbed_revision") != render_revision(project):
        project["dubbed_outputs"] = {}
    return project


@app.delete("/api/projects/{pid}")
def delete_project(pid: str):
    path = get_path(pid)
    if path.is_file():
        media = MEDIA / pid
        try:
            # Remove only this ID's studio media. Saved URLs may refer elsewhere.
            if media.is_symlink():
                media.unlink()
            elif media.exists():
                shutil.rmtree(media)
            path.unlink()
        except OSError:
            raise HTTPException(500, "Could not finish deleting the project files. Please retry.")
    return {"id": pid}


@app.post("/api/projects/{pid}/upload")
def upload_video(pid: str, file: UploadFile = File(...)):
    path = get_path(pid)
    if not path.is_file():
        raise HTTPException(404, "Project not found")

    extension = Path(file.filename or "").suffix.lower()

    if extension not in {".mp4", ".webm", ".mkv", ".mov"}:
        raise HTTPException(400, "Use MP4, WebM, MKV or MOV")

    folder = MEDIA / pid
    folder.mkdir(parents=True, exist_ok=True)

    filename = f"{uuid.uuid4().hex[:12]}{extension}"
    destination = folder / filename

    size = 0
    max_size = 10 * 1024 * 1024 * 1024

    try:
        with destination.open("wb") as output:
            while chunk := file.file.read(1024 * 1024):
                size += len(chunk)

                if size > max_size:
                    raise ValueError("Video exceeds the 10 GB limit")

                output.write(chunk)

        video_path = destination

        # Convert formats commonly unsupported in browsers.
        if extension in {".mkv", ".mov"}:
            converted = folder / f"{uuid.uuid4().hex[:12]}.mp4"

            subprocess.run(
                [
                    "ffmpeg", "-y",
                    "-i", str(destination),
                    "-c:v", "libx264",
                    "-preset", "veryfast",
                    "-crf", "23",
                    "-c:a", "aac",
                    "-movflags", "+faststart",
                    str(converted),
                ],
                check=True,
                capture_output=True,
            )

            video_path = converted

        duration = probe(video_path)

    except Exception as error:
        destination.unlink(missing_ok=True)
        raise HTTPException(400, str(error))

    with json_write_lock(path):
        project = load(pid)
        project["video"] = f"/media/{pid}/{video_path.name}"
        project["duration"] = duration
        project["segments"] = []
        project["rendered"] = None
        project.pop("speaker_genders", None)
        project.pop("dubbed_outputs", None)
        project.pop("dubbed_revision", None)
        project.pop("source_range", None)
        save(project)

    return project

from translation_api import router as translation_router
app.include_router(translation_router)

from dubbing_api import render_revision, router as dubbing_router
app.include_router(dubbing_router)

from editor_api import router as editor_router
app.include_router(editor_router)

from timeline_features_api import router as timeline_features_router
app.include_router(timeline_features_router)

from gallery_api import router as gallery_router
app.include_router(gallery_router)

from review_api import router as review_router
app.include_router(review_router)

from copyright_api import router as copyright_router
app.include_router(copyright_router)

from transcription_api import router as transcription_router
app.include_router(transcription_router)

from voice_tuning_api import router as voice_tuning_router
app.include_router(voice_tuning_router)


# KKD universal platform search
from platform_search_api import router as kkd_platform_search_router
app.include_router(kkd_platform_search_router)


# KKD Gemini Khmer Translation
from gemini_translation_api import router as kkd_gemini_router
app.include_router(kkd_gemini_router)


# KKD movie search, episodes and long-video imports
from movie_browser_api import router as kkd_movie_browser_router
app.include_router(kkd_movie_browser_router)


# KKD_LOCAL_TRANSLATION_ROUTE
from local_translation_api import router as local_router
app.include_router(local_router)


# Production serves the Vite build from the same origin as the API. This keeps
# browser requests and uploaded media on the deployed service rather than localhost.
frontend_dist = ROOT.parent / "frontend" / "dist"
if frontend_dist.is_dir():
    app.mount("/", StaticFiles(directory=frontend_dist, html=True), name="frontend")
