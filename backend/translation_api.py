import json
import os
import re
import shutil
import threading
from functools import lru_cache
from itertools import islice, takewhile
from pathlib import Path
from typing import NamedTuple

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field
from project_activity import json_write_lock, write_json_file
from services.voice_gender import sync_project_genders
from services.voice_metadata import clear_voice

ROOT = Path(__file__).resolve().parent
PROJECTS = ROOT / "data" / "projects"

MODEL_ID = "osa911/nllb-200-distilled-600M-ct2-int8"
TRANSLATION_BATCH_SIZE = 10
MODEL_FILES = ("config.json", "model.bin", "shared_vocabulary.json", "sentencepiece.bpe.model")
MAX_TRANSLATION_TOKENS = 160

router = APIRouter(
    prefix="/api/projects",
    tags=["Offline Translation"],
)

translation_lock = threading.Lock()

LANGUAGES = {
    "zho_Hans": "Chinese Simplified",
    "zho_Hant": "Chinese Traditional",
}

TARGET = "khm_Khmr"
GLOSSARY_FILE = ROOT / "data" / "translation_glossary.json"


def project_path(pid: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{12}", pid):
        raise HTTPException(
            status_code=400,
            detail="Invalid project ID",
        )

    path = PROJECTS / f"{pid}.json"

    if not path.is_file():
        raise HTTPException(
            status_code=404,
            detail="Project not found",
        )

    return path


def load_project(pid: str) -> dict:
    path = project_path(pid)

    project = json.loads(
        path.read_text(encoding="utf-8")
    )
    sync_project_genders(project)
    return project


def save_project(project: dict) -> None:
    write_json_file(project_path(project["id"]), project)


@lru_cache(maxsize=1)
def cached_model_path():
    from huggingface_hub import snapshot_download
    from huggingface_hub.errors import LocalEntryNotFoundError

    try:
        model_path = snapshot_download(MODEL_ID, allow_patterns=list(MODEL_FILES), local_files_only=True)
    except LocalEntryNotFoundError as exc:
        raise FileNotFoundError("The offline translation model is not installed.") from exc
    if not all((Path(model_path) / name).is_file() for name in MODEL_FILES):
        raise FileNotFoundError("The offline translation model is incomplete.")
    return model_path


@lru_cache(maxsize=1)
def load_translation_model():
    import ctranslate2
    import sentencepiece as spm
    from huggingface_hub import snapshot_download

    try:
        model_path = cached_model_path()
    except FileNotFoundError:
        model_path = snapshot_download(MODEL_ID, allow_patterns=list(MODEL_FILES))

    available_cpus = getattr(os, "process_cpu_count", os.cpu_count)() or 2
    translator = ctranslate2.Translator(
        model_path,
        device="cpu",
        compute_type="int8",
        inter_threads=1,
        intra_threads=min(4, available_cpus),
    )

    tokenizer = spm.SentencePieceProcessor(
        model_file=str(
            Path(model_path) / "sentencepiece.bpe.model"
        )
    )

    return translator, tokenizer


def model_candidates(texts, source, target=TARGET, *, scored=False):
    if not texts:
        return
    translator, tokenizer = load_translation_model()
    inputs = [[source, *tokenizer.encode(text, out_type=str), "</s>"] for text in texts]
    try:
        results = translator.translate_batch(
            inputs,
            target_prefix=[[target] for _ in inputs],
            beam_size=5,
            repetition_penalty=1.05,
            max_decoding_length=MAX_TRANSLATION_TOKENS,
            return_scores=scored,
        )
    except RuntimeError:
        if len(texts) == 1:
            raise
        # A failing line must not discard successful lines earlier in this batch.
        for text in texts:
            yield from model_candidates([text], source, target, scored=scored)
        return

    for text, result in zip(texts, results, strict=True):
        hypothesis = result.hypotheses[0]
        tokens = [token for token in hypothesis if token not in {target, "</s>", "<pad>"}]
        translated = tokenizer.decode(tokens).strip()
        yield text, translated, result.scores[0] if scored else None, len(hypothesis) >= MAX_TRANSLATION_TOKENS


def model_translations(texts, source, glossary=None):
    from services.khmer_translation import output_problem, subtitle_terms, subtitle_text

    if glossary is None:
        glossary = load_glossary()
    for text, translated, _, truncated in model_candidates(texts, source):
        if not translated:
            raise RuntimeError("The translation model returned empty text.")
        if translated == text and re.search(r"[\u3400-\u9fff]", text):
            raise RuntimeError("The translation model repeated the Chinese dialogue. Review this line.")
        if truncated:
            raise ValueError("The offline translation ended before the subtitle was complete.")
        translated = subtitle_text(translated)
        problem = output_problem(text, translated, subtitle_terms(text, glossary))
        if problem:
            raise ValueError(problem)
        yield text, translated


def translate_text(text: str, source: str) -> str:
    from services.khmer_translation import fixed_translation

    text = text.strip()
    glossary = load_glossary()
    known = fixed_translation(text, glossary)
    return known if known is not None else next(model_translations([text], source, glossary))[1]


class PendingTranslation(NamedTuple):
    index: int
    segment_id: str | None
    text: str
    speaker: str | None = None


def pending_translations(segments, start=0, stop=None):
    for index in range(start, len(segments) if stop is None else min(stop, len(segments))):
        row = segments[index]
        text = str(row.get("original") or "").strip()
        if text and not str(row.get("translated") or "").strip():
            yield PendingTranslation(index, row.get("id"), text, row.get("speaker"))


def save_translated_lines(path, video, results, *, backup=None):
    # Inference runs outside the lock. Save only the prefix whose context is still current.
    with json_write_lock(path):
        project = json.loads(path.read_text(encoding="utf-8"))
        if project.get("video") != video:
            return project, []
        sync_project_genders(project)
        segments = project.get("segments", [])
        changes = []
        for line, translated in results:
            index, line_id, text, speaker = line
            if index >= len(segments):
                break
            row = segments[index]
            if (row.get("id") != line_id or row.get("speaker") != speaker or str(row.get("original") or "").strip() != text
                    or str(row.get("translated") or "").strip()):
                break
            row["translated"] = translated
            clear_voice(row)
            changes.append({"index": index, "id": line_id, "original": text, "translated": translated})
        if changes:
            if backup is not None and not backup.exists():
                shutil.copy2(path, backup)
            write_json_file(path, project)
    return project, changes


def commit_translations(path, video, batch, translations, *, backup=None):
    prefix = takewhile(lambda line: line.text in translations, batch)
    project, changes = save_translated_lines(path, video, ((line, translations[line.text]) for line in prefix), backup=backup)
    return project, len(changes)


@router.post("/{pid}/translate")
def translate_project(
    pid: str,
    source: str = "zho_Hans",
    limit: int = Query(default=10, ge=1, le=30),
):
    from services.khmer_translation import fixed_translation

    if source not in LANGUAGES:
        raise HTTPException(
            status_code=400,
            detail="Unsupported Chinese language variant",
        )

    # Only one translation job runs at a time.
    # Another request receives a clear busy error.
    if not translation_lock.acquire(blocking=False):
        raise HTTPException(
            status_code=409,
            detail="Translation is already running",
        )

    try:
        project = load_project(pid)
        video = project.get("video")
        pending = list(islice(pending_translations(project.get("segments", [])), limit))
        translated_now = 0
        error = None
        if pending:
            try:
                glossary = load_glossary()
                resolved = {}
                path = project_path(pid)
                for offset in range(0, len(pending), TRANSLATION_BATCH_SIZE):
                    batch = pending[offset:offset + TRANSLATION_BATCH_SIZE]
                    missing = []
                    for text in dict.fromkeys(line.text for line in batch if line.text not in resolved):
                        known = fixed_translation(text, glossary)
                        if known is None:
                            missing.append(text)
                        else:
                            resolved[text] = known
                    try:
                        resolved.update(model_translations(missing, source, glossary))
                    except Exception as exc:
                        error = str(exc)
                    project, saved = commit_translations(path, video, batch, resolved)
                    translated_now += saved
                    if error or saved != len(batch) or project.get("video") != video:
                        break
            except (OSError, ValueError) as exc:
                error = str(exc)

        segments = project.get("segments", [])
        return {
            "segments": segments,
            "translated_now": translated_now,
            "remaining": sum(1 for _ in pending_translations(segments)),
            "error": error,
            "model": MODEL_ID,
        }

    finally:
        translation_lock.release()


# KKD_TRANSLATION_QUALITY_V1
# Subtitle translation preview and terminology glossary.

def load_glossary() -> dict:
    if not GLOSSARY_FILE.is_file():
        return {}

    data = json.loads(
        GLOSSARY_FILE.read_text(encoding="utf-8")
    )

    if not isinstance(data, dict):
        raise ValueError("Glossary must be a JSON object")

    return {text: value.strip() for text, value in data.items() if isinstance(value, str) and value.strip()}


def get_segment(project: dict, segment_id: str):
    for row in project.get("segments", []):
        if str(row.get("id")) == segment_id:
            return row

    raise HTTPException(404, "Subtitle line not found")


class TranslationCorrection(BaseModel):
    translated: str = Field(
        min_length=1,
        max_length=1500,
    )


class GlossaryEntry(BaseModel):
    chinese: str = Field(
        min_length=1,
        max_length=300,
    )
    khmer: str = Field(
        min_length=1,
        max_length=1000,
    )


@router.post("/{pid}/translate-preview/{segment_id}")
def preview_translation(
    pid: str,
    segment_id: str,
    source: str = "zho_Hans",
):
    if source not in LANGUAGES:
        raise HTTPException(400, "Invalid Chinese language")

    project = load_project(pid)
    segment = get_segment(project, segment_id)

    original = str(
        segment.get("original") or ""
    ).strip()

    if not original:
        raise HTTPException(
            400, "Chinese subtitle is empty"
        )

    if not translation_lock.acquire(blocking=False):
        raise HTTPException(
            409, "Translation is already running"
        )

    try:
        try:
            candidate = translate_text(original, source)
        except Exception as error:
            raise HTTPException(
                502,
                "Translation failed: " + str(error)[:300],
            ) from error
    finally:
        translation_lock.release()

    # Do not change existing subtitles.
    return {
        "segment_id": segment_id,
        "original": original,
        "current": segment.get("translated") or "",
        "suggestion": candidate,
        "message": "Preview only. Nothing overwritten.",
    }


@router.post("/{pid}/translate-apply/{segment_id}")
def apply_translation(
    pid: str,
    segment_id: str,
    body: TranslationCorrection,
):
    from services.khmer_translation import literal_cue

    translated = body.translated.strip()

    with json_write_lock(project_path(pid)):
        project = load_project(pid)
        segment = get_segment(project, segment_id)
        original = str(segment.get("original") or "").strip()
        if not re.search(r"[\u1780-\u17ff]", translated) and not (original and literal_cue(original) and translated == original):
            raise HTTPException(400, "Translation must contain Khmer text")
        changed = segment.get("translated") != translated
        if changed:
            segment["translated"] = translated
            clear_voice(segment)
            save_project(project)

    return {
        "message": "Khmer translation saved",
        "segments": project["segments"],
        "regenerate_voice": changed,
    }


@router.post("/{pid}/translate-glossary")
def save_glossary_entry(
    pid: str,
    body: GlossaryEntry,
):
    load_project(pid)

    chinese = body.chinese.strip()
    khmer = body.khmer.strip()

    if not chinese or not khmer:
        raise HTTPException(400, "Empty glossary entry")

    if not re.search(r"[\u1780-\u17ff]", khmer):
        raise HTTPException(
            400, "Khmer translation required"
        )

    GLOSSARY_FILE.parent.mkdir(parents=True, exist_ok=True)
    with json_write_lock(GLOSSARY_FILE):
        glossary = load_glossary()
        glossary[chinese] = khmer
        write_json_file(GLOSSARY_FILE, glossary)

    return {
        "message": "Preferred translation saved",
        "glossary": glossary,
    }
