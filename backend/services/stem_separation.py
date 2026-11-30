import hashlib
import shutil
import subprocess
import tempfile

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MEDIA = ROOT / "data" / "media"


def separate_stems(
    pid: str,
    source_video: Path,
    original_wav: Path,
):
    """
    Separate estimated vocals and accompaniment.
    Cache results for later renders of the same source.
    """

    python = ROOT / ".venv-demucs" / "bin" / "python"

    if not python.is_file():
        raise RuntimeError(
            "Demucs environment not found. "
            "Install .venv-demucs first."
        )

    source_info = source_video.stat()

    fingerprint = (
        f"{source_video.resolve()}|"
        f"{source_info.st_size}|"
        f"{source_info.st_mtime_ns}|htdemucs"
    )

    cache_key = hashlib.sha256(
        fingerprint.encode("utf-8")
    ).hexdigest()[:20]

    cache = MEDIA / pid / "stems" / cache_key

    vocals = cache / "vocals.wav"
    background = cache / "no_vocals.wav"

    if (
        vocals.is_file()
        and vocals.stat().st_size > 0
        and background.is_file()
        and background.stat().st_size > 0
    ):
        print("Using cached separated audio.", flush=True)
        return vocals, background

    cache.parent.mkdir(
        parents=True,
        exist_ok=True,
    )

    print(
        "Running Demucs vocal separation on CPU...",
        flush=True,
    )

    with tempfile.TemporaryDirectory(
        prefix="kkd_stems_",
        dir=cache.parent,
    ) as temporary:
        command = [
            str(python),
            "-m",
            "demucs",
            "--two-stems=vocals",
            "-n",
            "htdemucs",
            "-d",
            "cpu",
            "-o",
            temporary,
            str(original_wav),
        ]

        try:
            process = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=3600,
            )
        except subprocess.TimeoutExpired:
            raise RuntimeError(
                "Demucs timed out. Try a shorter video."
            )

        if process.returncode != 0:
            details = (
                process.stderr
                or process.stdout
                or "Unknown Demucs error"
            )

            raise RuntimeError(
                "Audio separation failed:\n"
                + details[-1200:]
            )

        stems = (
            Path(temporary)
            / "htdemucs"
            / original_wav.stem
        )

        source_vocals = stems / "vocals.wav"
        source_background = stems / "no_vocals.wav"

        if (
            not source_vocals.is_file()
            or not source_background.is_file()
        ):
            raise RuntimeError(
                "Demucs did not create both audio stems."
            )

        cache.mkdir(
            parents=True,
            exist_ok=True,
        )

        # Copy to temporary files before publishing
        # the cached results.
        vocals_temp = cache / "vocals.wav.tmp"
        background_temp = cache / "no_vocals.wav.tmp"

        shutil.copy2(
            source_vocals,
            vocals_temp,
        )
        shutil.copy2(
            source_background,
            background_temp,
        )

        vocals_temp.replace(vocals)
        background_temp.replace(background)

    print("Audio stems saved to cache.", flush=True)

    return vocals, background
