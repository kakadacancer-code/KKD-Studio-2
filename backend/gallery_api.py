import json
import re
import subprocess
import tempfile
import uuid

from pathlib import Path

import requests
import yt_dlp

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
from project_activity import json_write_lock, write_json_file

ROOT = Path(__file__).resolve().parent
PROJECTS = ROOT / "data" / "projects"
MEDIA = ROOT / "data" / "media"

router = APIRouter(tags=["Video Platforms"])

BVID_PATTERN = r"BV[A-Za-z0-9]{10}"
MAX_DURATION = 10800
MAX_SIZE = 1024 * 1024 * 1024


class ImportRequest(BaseModel):
    bvid: str
    permission_confirmed: bool = False


def load_project(pid):
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(400, "Invalid project ID")

    path = PROJECTS / f"{pid}.json"

    if not path.is_file():
        raise HTTPException(404, "Project not found")

    return json.loads(path.read_text(encoding="utf-8"))


def save_project(project):
    write_json_file(PROJECTS / f"{project['id']}.json", project)


def video_duration(path):
    result = subprocess.run(
        [
            "ffprobe", "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(result.stdout.strip())


@router.get("/api/platforms/bilibili/videos")
def bilibili_videos(
    page: int = Query(default=1, ge=1, le=20),
):
    try:
        response = requests.get(
            "https://api.bilibili.com/x/web-interface/popular",
            params={"pn": page, "ps": 12},
            headers={
                "User-Agent": "Mozilla/5.0",
                "Referer": "https://www.bilibili.com/",
                "Accept": "application/json",
            },
            timeout=15,
        )

        response.raise_for_status()
        payload = response.json()

    except (requests.RequestException, ValueError):
        raise HTTPException(
            502,
            "Bilibili is unreachable. Please try again later.",
        )

    if payload.get("code") != 0:
        raise HTTPException(
            502,
            "Bilibili did not provide its video listing. "
            "It may be rate-limiting requests.",
        )

    data = payload.get("data") or {}
    videos = []

    for item in data.get("list") or []:
        bvid = item.get("bvid", "")

        if not re.fullmatch(BVID_PATTERN, bvid):
            continue

        cover = item.get("pic") or ""

        if cover.startswith("//"):
            cover = "https:" + cover
        elif cover.startswith("http://"):
            cover = "https://" + cover[7:]

        if not cover.startswith("https://"):
            cover = ""

        videos.append({
            "id": bvid,
            "title": item.get("title") or "Untitled video",
            "cover": cover,
            "creator": (item.get("owner") or {}).get(
                "name", "Unknown creator"
            ),
            "duration": item.get("duration") or 0,
            "views": (item.get("stat") or {}).get(
                "view", 0
            ),
            "url": (
                "https://www.bilibili.com/video/"
                + bvid + "/"
            ),
        })

    return {
        "videos": videos,
        "page": page,
        "has_more": not data.get("no_more", True),
    }


@router.post("/api/projects/{pid}/import-bilibili")
def import_bilibili(pid: str, body: ImportRequest):
    project = load_project(pid)

    if not body.permission_confirmed:
        raise HTTPException(
            400,
            "Confirm you have permission to import this video.",
        )

    if not re.fullmatch(BVID_PATTERN, body.bvid):
        raise HTTPException(400, "Invalid Bilibili video ID")

    url = (
        f"https://www.bilibili.com/video/{body.bvid}/"
    )

    folder = MEDIA / pid
    folder.mkdir(parents=True, exist_ok=True)

    destination = (
        folder /
        f"bilibili_{body.bvid}_{uuid.uuid4().hex[:8]}.mp4"
    )

    try:
        with tempfile.TemporaryDirectory(
            prefix="kkd_import_", dir=folder
        ) as temp:
            work = Path(temp)

            def check_download(progress):
                downloaded = progress.get(
                    "downloaded_bytes", 0
                )

                total = (
                    progress.get("total_bytes")
                    or progress.get("total_bytes_estimate")
                    or 0
                )

                if max(downloaded, total) > MAX_SIZE:
                    raise RuntimeError(
                        "Video exceeds the 1 GB download limit"
                    )

            options = {
                "format": "bv*+ba/b",
                "merge_output_format": "mp4",
                "outtmpl": str(work / "source.%(ext)s"),
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "socket_timeout": 20,
                "retries": 2,
                "fragment_retries": 2,
                "progress_hooks": [check_download],
            }

            with yt_dlp.YoutubeDL(options) as downloader:
                info = downloader.extract_info(
                    url, download=True
                )

            if not info:
                raise ValueError(
                    "Video information was not available"
                )

            declared_duration = float(
                info.get("duration") or 0
            )

            if declared_duration > MAX_DURATION:
                raise ValueError(
                    "This importer currently supports "
                    "videos up to 3 hours."
                )

            candidates = [
                file
                for file in work.iterdir()
                if file.is_file()
                and file.suffix.lower()
                in {".mp4", ".mkv", ".webm", ".flv", ".mov"}
            ]

            if not candidates:
                raise ValueError(
                    "Bilibili did not provide a downloadable "
                    "video file. The content may be restricted."
                )

            source = max(
                candidates,
                key=lambda file: file.stat().st_size,
            )

            if source.stat().st_size > MAX_SIZE:
                raise ValueError("Video is too large")

            duration = video_duration(source)

            if duration <= 0 or duration > MAX_DURATION:
                raise ValueError(
                    "Only videos up to 3 hours are supported."
                )

            command = [
                "ffmpeg", "-hide_banner",
                "-loglevel", "error", "-y",
                "-i", str(source),
                "-map", "0:v:0",
                "-map", "0:a:0?",
                "-vf",
                "scale='trunc(min(1280,iw)/2)*2':-2",
                "-c:v", "libx264",
                "-preset", "veryfast",
                "-crf", "24",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac",
                "-movflags", "+faststart",
                str(destination),
            ]

            result = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=1800,
            )

            if result.returncode != 0:
                raise RuntimeError(
                    "Video conversion failed: "
                    + result.stderr[-400:]
                )

            if destination.stat().st_size > MAX_SIZE:
                raise ValueError(
                    "Converted video exceeds 1 GB"
                )

        # Update only after successful conversion.
        # Preserve the original media files.
        duration = video_duration(destination)
        with json_write_lock(PROJECTS / f"{pid}.json"):
            project = load_project(pid)
            project["video"] = f"/media/{pid}/{destination.name}"
            project["duration"] = duration
            project.pop("source_range", None)
            project["segments"] = []
            project.pop("speaker_genders", None)
            project["edits"] = []
            project["rendered"] = None
            project.pop("dubbed_outputs", None)
            project.pop("dubbed_revision", None)
            project["edited"] = None
            project["captioned"] = None
            project["source"] = {
                "platform": "bilibili",
                "bvid": body.bvid,
                "url": url,
            }
            save_project(project)

        return project

    except Exception as error:
        destination.unlink(missing_ok=True)

        raise HTTPException(
            422,
            "Import failed: " + str(error)[:500],
        )
