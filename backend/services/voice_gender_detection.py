"""Detect the speaker gender of a subtitle line from the movie audio.

The original movie is the source of truth for which Khmer AI voice a dubbed
line must use: a female movie speaker gets the female voice and a male movie
speaker gets the male voice.  Chinese speech has a clear difference in
fundamental frequency (pitch) between adult male and female voices, so a light
autocorrelation pitch estimate on each dialogue window is enough and needs no
extra model downloads beyond the FFmpeg already required by Studio.
"""

from __future__ import annotations

import logging
import math
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16000
FRAME_SECONDS = 0.04
HOP_SECONDS = 0.02
MIN_PITCH_HZ = 65.0
MAX_PITCH_HZ = 400.0
FEMALE_PITCH_HZ = 165.0
MIN_SEGMENT_SECONDS = 0.08

# If an autocorrelation peak is weaker than this it is probably noise/music, not speech.
_MIN_PERIODICITY = 0.32


def _as_float_samples(samples):
    array = np.asarray(samples)
    if array.ndim > 1:
        array = array.reshape(-1)
    if array.size == 0:
        return np.empty(0, dtype=np.float32)
    if np.issubdtype(array.dtype, np.integer):
        array = array.astype(np.float32) / 32768.0
    else:
        array = array.astype(np.float32, copy=False)
        if float(np.max(np.abs(array))) > 2.0:
            array = array / 32768.0
    return array


def _frame_pitch(frame, sample_rate):
    """Estimate one frame's fundamental frequency with normalized autocorrelation."""
    frame = frame.astype(np.float32, copy=False)
    frame = frame - float(frame.mean())
    if frame.size < 32:
        return None
    n = frame.size
    window = np.hanning(n)
    windowed = frame * window
    # FFT autocorrelation is much faster than O(n^2) correlation for each frame.
    size = 1 << (2 * n - 1).bit_length()
    spectrum = np.fft.rfft(windowed, size)
    correlation = np.fft.irfft(spectrum * np.conj(spectrum), size)[:n]
    if correlation[0] <= 0:
        return None
    correlation = correlation / correlation[0]

    low_lag = max(1, int(sample_rate / MAX_PITCH_HZ))
    high_lag = min(n - 2, int(sample_rate / MIN_PITCH_HZ))
    if high_lag <= low_lag:
        return None
    search = correlation[low_lag:high_lag + 1]
    lag = int(np.argmax(search)) + low_lag
    peak = float(correlation[lag])
    if peak < _MIN_PERIODICITY:
        return None

    # Parabolic interpolation gives sub-sample resolution for pitch classification.
    if 0 < lag < n - 1:
        left, middle, right = correlation[lag - 1], correlation[lag], correlation[lag + 1]
        denominator = left - 2 * middle + right
        if abs(denominator) > 1e-9:
            lag = lag + 0.5 * (left - right) / denominator
    if lag <= 0:
        return None
    frequency = sample_rate / lag
    if not math.isfinite(frequency) or not MIN_PITCH_HZ <= frequency <= MAX_PITCH_HZ:
        return None
    return frequency, peak


def estimate_median_pitch(samples, sample_rate=SAMPLE_RATE):
    """Return the speaker's median fundamental frequency in Hz, or ``None``."""
    audio = _as_float_samples(samples)
    frame_size = max(32, int(sample_rate * FRAME_SECONDS))
    hop = max(1, int(sample_rate * HOP_SECONDS))
    if audio.size < frame_size or audio.size < int(sample_rate * MIN_SEGMENT_SECONDS):
        return None

    frames = [audio[offset:offset + frame_size]
              for offset in range(0, audio.size - frame_size + 1, hop)]
    if not frames:
        return None
    loudest = max(float(np.sqrt(np.mean(frame * frame))) for frame in frames)
    threshold = max(loudest * 0.12, 0.0015)
    pitches = []
    weights = []
    for frame in frames:
        rms = float(np.sqrt(np.mean(frame * frame)))
        if rms < threshold:
            continue
        result = _frame_pitch(frame, sample_rate)
        if result is None:
            continue
        frequency, periodicity = result
        pitches.append(frequency)
        weights.append(periodicity * rms)
    if len(pitches) < 2:
        return None

    # A loud, periodic frame is more trustworthy than a quiet noisy one.
    order = np.argsort(pitches)
    ordered_pitches = np.asarray(pitches, dtype=np.float64)[order]
    ordered_weights = np.asarray(weights, dtype=np.float64)[order]
    midpoint = ordered_weights.sum() / 2.0
    index = int(np.searchsorted(np.cumsum(ordered_weights), midpoint))
    return float(ordered_pitches[min(index, len(ordered_pitches) - 1)])


def gender_from_pitch(pitch):
    if pitch is None or not math.isfinite(pitch):
        return None
    return "female" if pitch >= FEMALE_PITCH_HZ else "male"


def detect_gender_from_samples(samples, sample_rate=SAMPLE_RATE):
    """Return ``"female"``/``"male"`` for audio samples, or ``None`` if uncertain."""
    return gender_from_pitch(estimate_median_pitch(samples, sample_rate))


def _segment_bounds(segment):
    if isinstance(segment, dict):
        start = segment.get("start")
        end = segment.get("end")
    else:
        start = getattr(segment, "start", None)
        end = getattr(segment, "end", None)
    try:
        start = float(start)
        end = float(end)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(start) or not math.isfinite(end) or end <= start:
        return None
    return start, end


def _extract_pcm(media_path, destination):
    command = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y",
        "-i", str(media_path),
        "-vn", "-map", "0:a:0", "-ac", "1", "-ar", str(SAMPLE_RATE),
        "-f", "s16le", str(destination),
    ]
    subprocess.run(
        command,
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        timeout=1800,
    )


def detect_segment_genders(media_path, segments):
    """Detect the speaker gender for each subtitle window in one movie.

    Returns a list aligned with ``segments`` containing ``"male"``,
    ``"female"`` or ``None`` when the audio is missing or too noisy to tell.
    The movie audio is decoded once so a whole movie can be processed quickly.
    """
    rows = list(segments)
    unknown = [None] * len(rows)
    if not rows:
        return unknown
    source = Path(str(media_path or ""))
    if not source.is_file() or not shutil.which("ffmpeg"):
        return unknown

    with tempfile.TemporaryDirectory(prefix="kkd-gender-") as folder:
        pcm_path = Path(folder) / "audio.pcm"
        try:
            _extract_pcm(source, pcm_path)
        except (OSError, subprocess.SubprocessError):
            logger.warning("Could not decode audio for gender detection: %s", source, exc_info=True)
            return unknown
        try:
            sample_count = os.path.getsize(pcm_path) // 2
        except OSError:
            return unknown
        if sample_count <= 0:
            return unknown

        samples = np.memmap(pcm_path, dtype="<i2", mode="r", shape=(sample_count,))
        total_seconds = sample_count / SAMPLE_RATE
        result = []
        for row in rows:
            bounds = _segment_bounds(row)
            if bounds is None:
                result.append(None)
                continue
            start = max(0.0, bounds[0])
            end = min(total_seconds, bounds[1])
            if end - start < MIN_SEGMENT_SECONDS:
                result.append(None)
                continue
            first = int(round(start * SAMPLE_RATE))
            last = min(sample_count, int(round(end * SAMPLE_RATE)))
            if last - first < int(SAMPLE_RATE * MIN_SEGMENT_SECONDS):
                result.append(None)
                continue
            result.append(detect_gender_from_samples(np.asarray(samples[first:last])))
        del samples
        return result
