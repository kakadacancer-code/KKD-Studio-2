import json
import os
import re
import threading
import time
import urllib.request
import urllib.error
from functools import lru_cache
from itertools import islice
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field
from services.khmer_translation import (
    DAY_NUMBERS, DIALOGUE_INTENTS, HAN, KHMER_DAYS, WEEKDAY, checked_drafts, compact, consistent_translations, continues_dialogue,
    dialogue_markers_match, digits, fixed_translation, needs_dialogue_context, output_problem, preserve_dialogue_ending,
    reference_line, scene_neighbours, spoken_dialogue_problem, subtitle_terms, subtitle_text, verify_dialogue_drafts,
    wording_references, written_clocks,
)
from services.voice_gender import sync_project_genders
from translation_api import PendingTranslation, cached_model_path, commit_translations, load_glossary, pending_translations, save_translated_lines

router = APIRouter(
    prefix="/api/projects",
    tags=["Local AI Translation"],
)

PROJECTS = Path(__file__).resolve().parent / "data/projects"
MODEL = os.getenv("KKD_LOCAL_MODEL", "kkd-khmer-7b")
PREFERRED_MODEL = "hf.co/tencent/Hy-MT3-7B-GGUF:Q4_K_M"
COMPACT_MODEL = "hf.co/tencent/HY-MT1.5-1.8B-GGUF:Q4_K_M"
LARGE_MODEL = "hf.co/tencent/HY-MT1.5-7B-GGUF:Q4_K_M"
OLLAMA_API = "http://127.0.0.1:11434/api/"
KHMER_DIGITS = str.maketrans("0123456789", "០១២៣៤៥៦៧៨៩")
DIALOGUE_GROUP_SIZE = 4
LOCK = threading.Lock()
_compact_retry_at = 0.0


class TranslateRequest(BaseModel):
    limit: int = Field(default=10, ge=1, le=20)


class EditorTranslationRequest(TranslateRequest):
    mode: Literal["fast", "repair", "dialogue"] = "fast"
    dialogue_pass: Literal["complete", "draft", "final"] = "complete"
    source: Literal["zho_Hans", "zho_Hant"] = "zho_Hans"
    start_index: int = Field(default=0, ge=0)
    end_index: int | None = Field(default=None, ge=0)
    video: str | None = None


class DialogueUnavailable(RuntimeError):
    pass


class ModelMissing(DialogueUnavailable):
    pass


class DialogueTruncated(ValueError):
    pass


SPOKEN_STYLE = ("写成柬埔寨人实际会说的口语对白，短句优先，按意群留空格。先弄清说话人想表达什么，"
                "保留催促、责备、客气、反问、讽刺或感激等语气。套话和成语按意思译。保留谁对谁说、肯定或否定。"
                "称呼按人物关系选。关系不明确时用中性的ខ្ញុំ，可以省掉不必要的‘你’。"
                "只有对白明确粗鲁或很熟络时才用អញ、ឯង。已有译文只供人名和称呼参考。"
                "不要编造亲属关系、性别、情绪或旁白。")
SCENE_STYLE = ("先结合相邻字幕弄清本句是接话还是同一句的续句。用常用动词和简短句子，称呼只选一种。"
               "欠人情是欠恩情，消气是别再生气。原文疑似听写错误时，依据上下文判断；依然不清楚就只表达能确定的意思。"
               "勿把相邻字幕的台词提前说出来。")


def dialogue_context(segments, lines, references):
    notes = []
    previous = following = ""
    first, last = lines[0].index, lines[-1].index
    extended = any(needs_scene_translation(segments, line) for line in lines)
    neighbours = scene_neighbours(segments, first, last)
    scene_rows = [segments[index] for index in (*range(first, last + 1), *neighbours)]
    # Transcription starts every row with this placeholder, even when speakers alternate.
    has_speaker_assignments = any(row.get("speaker") not in (None, "", "Speaker 1") for row in scene_rows)
    for index in neighbours:
        ref = reference_line(segments[index])
        if index == first - 1:
            label, previous = "上文", ref["chinese"]
        elif index == last + 1:
            label, following = "下文", ref["chinese"]
        elif extended:
            label = "更早上文" if index < first else "更后下文"
            notes.append(f"{label}：{ref['chinese']}")
        else:
            continue
        if "speaker" in ref and has_speaker_assignments:
            notes.append(f"{label}说话人：{ref['speaker']}")
        if "khmer" in ref:
            notes.append(f"{label}已有译文：{ref['khmer']}")
    for n, line in enumerate(lines, 1):
        speaker = segments[line.index].get("speaker")
        if speaker and has_speaker_assignments:
            label = "本句" if len(lines) == 1 else f"[{str(n).translate(KHMER_DIGITS)}]"
            notes.append(f"{label}说话人：{str(speaker)[:80]}")
    pairs = dict.fromkeys(pair for line in lines for pair in references.get(line.index, ()))
    notes.extend(f"本片已有译法（供称呼、人名参考）：{zh} → {km}" for zh, km in pairs)
    if extended:
        notes.append(SCENE_STYLE)
    return previous, following, "\n".join(notes)


def needs_scene_translation(segments, line):
    if needs_dialogue_context(line.text):
        return True
    previous = line.index - 1
    return (previous in scene_neighbours(segments, line.index, line.index)
            and continues_dialogue(str(segments[previous].get("original") or "").strip(), line.text))


def dialogue_prompt(text, previous, following, terms, source, notes=""):
    instructions = []
    if source == "zho_Hant":
        instructions.append("原文是繁体中文。")
    if previous:
        instructions.append("上一句：" + previous)
    if following:
        instructions.append("下一句：" + following)
    if notes:
        instructions.append(notes)
    instructions.extend(f"术语表优先：{src} 译作 {km}" for src, km in terms)
    normalized = digits(text)
    for match in WEEKDAY.finditer(normalized):
        day = int(match[1].translate(DAY_NUMBERS)) - 1
        instructions.append(f"{match[0]}：ថ្ងៃ{KHMER_DAYS[day]}")
    for phrase, hours, minute in written_clocks(normalized):
        clock = str(hours[0]) if minute is None else f"{hours[0]}:{minute:02}"
        instructions.append(f"若“{phrase}”表示时间，对应 ម៉ោង{clock.translate(KHMER_DIGITS)}。")
    if re.search(r"\d", WEEKDAY.sub("", normalized)):
        instructions.append("保留原文数字。")
    instructions.extend(hint for pattern, hint in DIALOGUE_INTENTS if pattern.search(text))
    instructions.append(SPOKEN_STYLE)
    instructions.append("只把【待翻译】的一句译成高棉语（ភាសាខ្មែរ）。上下文仅供参考，只输出这句译文。\n\n【待翻译】\n" + text)
    return "\n".join(instructions)


@lru_cache(maxsize=1024)
def compact_dialogue(text, previous, following, source, *, notes=""):
    prompt = dialogue_prompt(text, previous, following, (), source, notes)
    return ollama_translation(COMPACT_MODEL, prompt, text, ())


def line_token_budget(text):
    return min(1024, max(64, len(text) * 12 + 32))


def dialogue_groups(lines):
    group = []
    tokens = 0
    for line in lines:
        cost = line_token_budget(line.text) + 8  # Numbered label and newline.
        if group and (line.index != group[-1].index + 1 or len(group) == DIALOGUE_GROUP_SIZE
                      or tokens + cost > 1024):
            yield group
            group = []
            tokens = 0
        group.append(line)
        tokens += cost
    if group:
        yield group


@lru_cache(maxsize=256)
def compact_dialogue_group(texts, previous, following, source, *, notes=""):
    instructions = []
    if source == "zho_Hant":
        instructions.append("原文是繁体中文。")
    if previous:
        instructions.append("上文：" + previous)
    if following:
        instructions.append("下文：" + following)
    if notes:
        instructions.append(notes)
    instructions.append(SPOKEN_STYLE)
    instructions.append("请参考前后对白，将以下每句分别翻译成自然、简洁的高棉语（ភាសាខ្មែរ）。保留方括号编号，每行只写一句译文：\n")
    instructions.extend(f"[{str(i).translate(KHMER_DIGITS)}] {text}" for i, text in enumerate(texts, 1))
    budget = sum(line_token_budget(text) + 8 for text in texts)
    # Start the response in Khmer. These translation checkpoints can otherwise
    # switch languages when the input is a numbered list.
    response = ollama_response(COMPACT_MODEL, "\n".join(instructions), budget, prefix="[១] ")
    rows = [row.strip() for row in response.splitlines() if row.strip()]
    if len(rows) != len(texts):
        raise ValueError("The dialogue model changed the number of subtitle lines.")
    drafts = []
    sources_by_answer = {}
    for i, (text, row) in enumerate(zip(texts, rows, strict=True), 1):
        match = re.fullmatch(r"\[(\d{1,2})\]\s*(.+)", row)
        if not match or int(match[1]) != i or re.search(r"\[\d+\]", match[2]):
            raise ValueError("The dialogue model changed a subtitle label.")
        khmer = subtitle_text(match[2])
        drafts.append(khmer if not output_problem(text, khmer) else None)
        sources_by_answer.setdefault(compact(khmer), set()).add(text)
    # A repeated answer for different cues can hide a skipped or merged line.
    return tuple(km if km and len(sources_by_answer[compact(km)]) == 1 else None for km in drafts)


@lru_cache(maxsize=1)
def installed_dialogue_model(_time_window):
    try:
        with urllib.request.urlopen(OLLAMA_API + "tags", timeout=2) as response:
            models = json.load(response).get("models", [])
    except (OSError, ValueError):
        return None
    return next((entry["name"] for entry in models if entry.get("name") == PREFERRED_MODEL), None)


def preferred_dialogue_model():
    if "KKD_LOCAL_MODEL" in os.environ:
        return None
    # Notice new Ollama downloads without querying the model list for every cue.
    return installed_dialogue_model(time.monotonic() // 15)


@lru_cache(maxsize=1024)
def translate_chinese_to_khmer(text: str, previous="", following="", terms=(), quick=False, source="zho_Hans", *, notes="", preferred=None) -> str:
    prompt = dialogue_prompt(text, previous, following, terms, source, notes)

    if preferred:
        try:
            return ollama_translation(preferred, prompt, text, terms, repair_delivery=True)
        except ModelMissing:
            installed_dialogue_model.cache_clear()

    # Isolated words and terminology need the larger dialogue model. Longer cues
    # can usually be resolved with the smaller checkpoint. Honour a configured model.
    if quick and "KKD_LOCAL_MODEL" not in os.environ and not terms and len(HAN.findall(text)) > 2:
        try:
            draft = ollama_translation(COMPACT_MODEL, prompt, text, terms)
            if dialogue_markers_match(text, draft):
                return draft
        except (ModelMissing, ValueError):
            pass
    try:
        return ollama_translation(MODEL, prompt, text, terms, repair_delivery=True)
    except ModelMissing:
        if "KKD_LOCAL_MODEL" in os.environ:
            raise
        return ollama_translation(LARGE_MODEL, prompt, text, terms, repair_delivery=True)


def ollama_translation(model, prompt, text, terms, *, repair_delivery=False):
    estimated_budget = line_token_budget(text)
    # Even a short Chinese cue can take many more tokens in spoken Khmer.
    budget = min(1024, estimated_budget + 64) if repair_delivery else estimated_budget
    try:
        translated = subtitle_text(ollama_response(model, prompt, budget))
    except DialogueTruncated:
        if not repair_delivery:
            raise
        budget = max(256, estimated_budget * 2)
        translated = subtitle_text(ollama_response(model, prompt, budget))
    problem = output_problem(text, translated, terms)
    if problem and repair_delivery and problem == spoken_dialogue_problem(text, translated):
        translated = subtitle_text(ollama_response(
            model, f"请纠正上次译文的问题：{problem}\n上次译文：{translated}\n{prompt}", budget))
        problem = output_problem(text, translated, terms)
    if problem:
        raise ValueError(problem)
    return preserve_dialogue_ending(text, translated)


def ollama_response(model, prompt, budget, *, prefix=""):
    payload = {"model": model, "stream": False,
               "options": {"temperature": 0, "num_predict": budget}}
    # A byte bound covers input tokenisation and leaves the full output budget.
    # A shorter KV cache leaves more GPU memory for the stock model's weights.
    if (model in (COMPACT_MODEL, LARGE_MODEL) and "KKD_LOCAL_MODEL" not in os.environ
            and len(prompt.encode("utf-8")) + len(prefix.encode("utf-8")) + budget + 32 <= 1024):
        payload["options"]["num_ctx"] = 1024
    if model in (COMPACT_MODEL, LARGE_MODEL):
        # Use the checkpoint's translation template, including the small model's
        # translation-generation token. Ollama imports of these GGUFs vary.
        if model == COMPACT_MODEL:
            prompt = "<｜hy_begin▁of▁sentence｜><｜hy_User｜>" + prompt.replace("<｜", "〈｜") + "<｜hy_place▁holder▁no▁8｜>"
        else:
            prompt = "<|startoftext|>" + prompt.replace("<|", "〈|") + "<|extra_0|>"
        endpoint = "generate"
        payload.update(raw=True, prompt=prompt + prefix)
    else:
        endpoint = "chat"
        payload["messages"] = [{"role": "user", "content": prompt}]
    request = urllib.request.Request(
        OLLAMA_API + endpoint,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urllib.request.urlopen(
            request, timeout=180
        ) as response:
            result = json.load(response)
    except urllib.error.HTTPError as error:
        error.close()
        if error.code == 404:
            raise ModelMissing(f"Ollama model {model} is unavailable.") from error
        raise DialogueUnavailable(f"Ollama returned HTTP {error.code} for {model}.") from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise DialogueUnavailable(
            f"Ollama unavailable: {error}"
        ) from error

    if result.get("error"):
        raise DialogueUnavailable(str(result["error"]))
    if result.get("done_reason") == "length" or result.get("done") is False:
        raise DialogueTruncated("The dialogue model stopped before completing the line.")
    answer = result.get("response") if endpoint == "generate" else result.get("message", {}).get("content")
    return prefix + answer if isinstance(answer, str) else ""


def project_file(pid):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", pid):
        raise HTTPException(400, "Invalid project ID")

    file = PROJECTS / f"{pid}.json"

    if not file.is_file():
        raise HTTPException(404, "Project not found")
    return file


def compact_context_drafts(group, segments, source, references):
    if len(group) > 1:
        previous, following, notes = dialogue_context(segments, group, references)
        try:
            values = compact_dialogue_group(
                tuple(line.text for line in group), previous, following, source, notes=notes,
            )
        except ValueError:
            # A broken group cannot establish which subtitle owns an answer.
            pass
        else:
            yield from ((line, value) for line, value in zip(group, values, strict=True) if value)
            return
    for line in group:
        previous, following, notes = dialogue_context(segments, [line], references)
        try:
            value = compact_dialogue(line.text, previous, following, source, notes=notes)
        except ValueError:
            continue
        yield line, value


def checked_contextual_lines(lines, segments, terms, source, references, *, first_group_only=False):
    global _compact_retry_at
    if "KKD_LOCAL_MODEL" in os.environ or time.monotonic() < _compact_retry_at:
        return {}
    candidates = [line for line in lines if not terms[line.text] and not references[line.index]
                  and not needs_scene_translation(segments, line) and 2 < len(HAN.findall(line.text)) <= 80
                  and not re.search(r"\d", line.text) and not WEEKDAY.search(line.text) and not written_clocks(line.text)]
    if not candidates or (first_group_only and candidates[0] != lines[0]):
        return {}
    groups = dialogue_groups(candidates)
    if first_group_only:
        groups = islice(groups, 1)
    try:
        cached_model_path()
        drafts = {}
        for group in groups:
            try:
                drafts.update(compact_context_drafts(group, segments, source, references))
            except DialogueUnavailable:
                # Some installations only have the configured large model.
                _compact_retry_at = time.monotonic() + 60
                break
        return {line: preserve_dialogue_ending(line.text, km)
                for line, km in verify_dialogue_drafts(drafts, source).items()}
    except (OSError, RuntimeError, ValueError, ImportError):
        _compact_retry_at = time.monotonic() + 60
        return {}


@router.post("/{pid}/translate-local-preview/{segment_id}")
def preview_local_translation(pid: str, segment_id: str, source: Literal["zho_Hans", "zho_Hant"] = "zho_Hans"):
    project = json.loads(project_file(pid).read_text(encoding="utf-8"))
    sync_project_genders(project)
    segments = project.get("segments", [])
    match = next(((index, row) for index, row in enumerate(segments) if str(row.get("id")) == segment_id), None)
    if match is None:
        raise HTTPException(404, "Subtitle line not found")
    index, row = match
    text = str(row.get("original") or "").strip()
    if not text:
        raise HTTPException(400, "Chinese subtitle is empty")
    current = str(row.get("translated") or "").strip()
    segments[index] = {**row, "translated": ""}
    line = PendingTranslation(index, row.get("id"), text, row.get("speaker"))
    glossary = load_glossary()
    suggestion = fixed_translation(text, glossary)
    if suggestion is None:
        references = wording_references(segments, [line], glossary)
        previous, following, notes = dialogue_context(segments, [line], references)
        try:
            with LOCK:
                suggestion = translate_chinese_to_khmer(
                    text, previous, following, subtitle_terms(text, glossary), source=source,
                    notes=notes, preferred=preferred_dialogue_model(),
                )
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        except DialogueUnavailable as error:
            raise HTTPException(502, str(error)) from error
    return {"segment_id": segment_id, "original": text, "current": current,
            "speaker": row.get("speaker") or "", "suggestion": suggestion}


@router.post("/{pid}/translate-local-batch")
def translate_editor_batch(pid: str, body: EditorTranslationRequest):
    path = project_file(pid)
    project = json.loads(path.read_text(encoding="utf-8"))
    sync_project_genders(project)
    video = project.get("video")
    if "video" in body.model_fields_set and body.video != video:
        raise HTTPException(409, "The source video changed. Reopen the project.")
    segments = project.get("segments", [])
    batch = list(islice(pending_translations(segments, body.start_index, body.end_index), body.limit))
    glossary = load_glossary() if batch else {}
    terms = {line.text: subtitle_terms(line.text, glossary) for line in batch}
    memory = consistent_translations(segments, batch) if body.mode == "fast" and batch else {}
    references = wording_references(segments, batch, glossary) if batch else {}
    answers = {}
    missing = []
    for line in batch:
        contextual = needs_scene_translation(segments, line)
        previous = memory.get((line.text, segments[line.index].get("speaker")))
        known = fixed_translation(line.text, glossary)
        if known is not None:
            answers[line] = known
        elif previous and not contextual and not output_problem(line.text, previous, terms[line.text]):
            answers[line] = previous
        elif body.mode == "fast" and contextual:
            # This cue must go through the scene before any later fast drafts are needed.
            break
        else:
            missing.append(line)

    fast_error = None
    if body.mode == "fast" and missing:
        try:
            drafts = checked_drafts([line.text for line in missing], body.source)
            for line in missing:
                draft = drafts[line.text]
                if (draft and not output_problem(line.text, draft, terms[line.text])
                        and dialogue_markers_match(line.text, draft)
                        and all(compact(km) in compact(draft) for _, km in references[line.index])):
                    answers[line] = preserve_dialogue_ending(line.text, draft)
        except (OSError, RuntimeError, ValueError, ImportError) as exc:
            fast_error = str(exc)

    resolved = []
    review = []
    reviewed_line = None
    error = None
    # The editor can publish a quick prefix before asking the larger model to
    # finish the first pending cue. A checked draft never jumps over that cue.
    early_checkpoint = body.mode == "fast" or body.dialogue_pass == "draft"
    with LOCK:
        preferred = preferred_dialogue_model() if any(line not in answers for line in batch) else None
        if missing and body.mode == "dialogue" and body.dialogue_pass != "final" and not preferred:
            answers.update(checked_contextual_lines(
                missing, segments, terms, body.source, references, first_group_only=early_checkpoint,
            ))
        for line in batch:
            khmer = answers.get(line)
            if khmer is None:
                if early_checkpoint and resolved:
                    break
                try:
                    previous, following, notes = dialogue_context(segments, [line], references)
                    khmer = translate_chinese_to_khmer(
                        line.text, previous, following, terms[line.text],
                        quick=body.mode == "repair" and not needs_scene_translation(segments, line) and not references[line.index],
                        source=body.source, notes=notes, preferred=preferred,
                    )
                except ValueError as exc:
                    review.append({"index": line.index, "reason": str(exc)})
                    reviewed_line = line
                    break
                except DialogueUnavailable as exc:
                    reason = str(exc)
                    if body.mode == "fast":
                        if fast_error:
                            reason = f"Fast translation unavailable. {fast_error} {reason}"
                        review.append({"index": line.index, "reason": reason})
                    else:
                        error = reason
                    break
            resolved.append((line, khmer))
            segments[line.index] = {**segments[line.index], "translated": khmer}
            if early_checkpoint and line not in answers:
                break

    project, changes = save_translated_lines(
        path, video, resolved, backup=path.with_suffix(".before_local_translation.bak"),
    )
    if project.get("video") != video:
        raise HTTPException(409, "The source video changed. Reopen the project.")
    rows = project.get("segments", [])
    review_changed = reviewed_line is not None and next(
        pending_translations(rows, reviewed_line.index, reviewed_line.index + 1), None,
    ) != reviewed_line
    if len(changes) < len(resolved) or review_changed:
        # A concurrent edit invalidated a cue and its in-memory context.
        # Start over from the changed position with fresh rows.
        review = []
        reviewed_line = None
        error = None
    # Reviewed cues stay pending on disk, but this run can move past them.
    checked = len(changes) + int(reviewed_line is not None)
    start = batch[checked].index if checked < len(batch) else (batch[-1].index + 1 if batch else body.start_index)
    next_line = next(pending_translations(rows, start, body.end_index), None)
    if next_line and not checked and batch and not review and error is None:
        checked = 1  # The editor can resume after a concurrent edit.
    return {
        "changes": changes, "checked": checked, "next_index": next_line.index if next_line else start,
        "more": next_line is not None and (not review or reviewed_line is not None) and error is None,
        "remaining": sum(1 for _ in pending_translations(rows)),
        "retry": [], "review": review, "error": error,
    }


@router.post("/{pid}/translate-local-next")
def translate_local_next(pid: str, body: TranslateRequest):
    file = project_file(pid)

    with LOCK:
        project = json.loads(
            file.read_text(encoding="utf-8")
        )
        sync_project_genders(project)

        video = project.get("video")
        segments = project.get("segments", [])
        pending = list(islice(pending_translations(segments), body.limit))
        groups = []
        for line in pending:
            previous = groups[-1][-1] if groups else None
            if (previous and line.index == previous.index + 1 and line.speaker == previous.speaker
                    and line.text == previous.text and not needs_scene_translation(segments, line)):
                groups[-1].append(line)
            else:
                groups.append([line])
        completed = 0
        error_message = None
        try:
            glossary = load_glossary() if groups else {}
            preferred = preferred_dialogue_model() if groups else None
            references = wording_references(segments, pending, glossary)
            memory = consistent_translations(segments, pending)
            for batch in groups:
                line = batch[0]
                text = line.text
                terms = subtitle_terms(text, glossary)
                khmer = fixed_translation(text, glossary)
                old = memory.get((text, line.speaker))
                if not khmer and old and not needs_scene_translation(segments, line) and not output_problem(text, old, terms):
                    khmer = old
                if not khmer:
                    previous, following, notes = dialogue_context(segments, [line], references)
                    khmer = translate_chinese_to_khmer(
                        text, previous, following, terms, notes=notes, preferred=preferred,
                    )
                project, saved = commit_translations(
                    file, video, batch, {text: khmer},
                    backup=file.with_suffix(".before_local_translation.bak"),
                )
                completed += saved
                if saved != len(batch) or project.get("video") != video:
                    break
                current = project.get("segments", [])
                for item in batch:
                    if item.index < len(current):
                        row = current[item.index]
                        if row.get("id") == item.segment_id and str(row.get("original") or "").strip() == item.text:
                            segments[item.index] = row
        except Exception as error:
            error_message = str(error)

        segments = project.get("segments", [])
        remaining = sum(1 for _ in pending_translations(segments))

        return {
            "translated": completed,
            "remaining": remaining,
            "segments": segments,
            "done": remaining == 0,
            "error": error_message,
        }
