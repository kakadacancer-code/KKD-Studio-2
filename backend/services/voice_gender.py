"""Character gender to Khmer AI voice rules.

Every character has one gender (``"female"`` or ``"male"``) and the AI voice
is always derived from that gender, so a female character can never be
generated or rendered with the male voice and a male character can never be
generated or rendered with the female voice:

    female -> Sreymom (km-KH-SreymomNeural)
    male   -> Piseth  (km-KH-PisethNeural)

Named characters keep one gender in ``project["speaker_genders"]`` and all of
their lines are kept in sync.  Generic placeholder labels such as
"Speaker 1" (created by transcription) are not real character names; each of
their lines can be assigned its own gender.

Older projects without any gender metadata keep working with the voice saved
on each line until a gender is assigned or a speaker is given a character name.
"""

from __future__ import annotations

import re
from collections import Counter

from .voice_metadata import clear_voice

MALE_VOICE = "km-KH-PisethNeural"
FEMALE_VOICE = "km-KH-SreymomNeural"
DEFAULT_VOICE = MALE_VOICE
GENDER_VOICES = {
    "female": FEMALE_VOICE,
    "male": MALE_VOICE,
}
VOICE_GENDERS = {voice: gender for gender, voice in GENDER_VOICES.items()}
SUPPORTED_VOICES = frozenset(GENDER_VOICES.values())
GENDER_SOURCE_MANUAL = "manual"
GENDER_SOURCE_DETECTED = "detected"

_GENDER_ALIASES = {
    "female": "female",
    "f": "female",
    "woman": "female",
    "girl": "female",
    "ស្រី": "female",
    "male": "male",
    "m": "male",
    "man": "male",
    "boy": "male",
    "ប្រុស": "male",
}

_GENERIC_SPEAKER = re.compile(r"(?:speaker|说话人|人物)\s*#?\s*\d*", re.IGNORECASE)

_FEMALE_NAME_WORDS = (
    "woman", "women", "female", "girl", "lady", "mother", "mom", "mum", "mommy",
    "sister", "daughter", "wife", "queen", "princess", "grandmother", "grandma",
    "aunt", "niece", "girlfriend", "bride", "widow", "mrs", "ms", "miss",
    "she", "her", "hers", "sreymom",
)
_MALE_NAME_WORDS = (
    "man", "men", "male", "boy", "guy", "father", "dad", "daddy", "brother",
    "son", "husband", "king", "prince", "grandfather", "grandpa", "uncle",
    "nephew", "boyfriend", "groom", "mr", "sir", "he", "him", "his", "piseth",
)
_FEMALE_NAME_PATTERNS = tuple(
    re.compile(rf"(?<![a-z]){re.escape(word)}(?![a-z])", re.IGNORECASE)
    for word in _FEMALE_NAME_WORDS
) + tuple(
    re.compile(word)
    for word in (
        "女", "女人", "女孩", "女生", "女士", "小姐", "夫人", "太太", "老婆",
        "妻子", "妈妈", "母亲", "姐姐", "妹妹", "女儿", "女王", "公主", "皇后",
        "妃", "娘娘", "姑娘", "阿姨", "姑姑", "婶婶", "婆婆", "奶奶", "外婆",
        "师姐", "师妹",
    )
)
_MALE_NAME_PATTERNS = tuple(
    re.compile(rf"(?<![a-z]){re.escape(word)}(?![a-z])", re.IGNORECASE)
    for word in _MALE_NAME_WORDS
) + tuple(
    re.compile(word)
    for word in (
        "男", "男人", "男孩", "男生", "先生", "少爷", "公子", "爸爸", "父亲",
        "哥哥", "弟弟", "儿子", "国王", "王子", "皇帝", "皇上", "王爷", "叔叔",
        "舅舅", "伯伯", "爷爷", "外公", "师兄", "师弟",
    )
)


def normalize_gender(value):
    if not isinstance(value, str):
        return ""
    return _GENDER_ALIASES.get(value.strip().lower(), "")


def voice_for_gender(gender):
    return GENDER_VOICES.get(normalize_gender(gender), "")


def gender_for_voice(voice):
    return VOICE_GENDERS.get(str(voice or ""), "")


def speaker_name(row):
    return str(row.get("speaker") or "").strip()


def speaker_label(row):
    return speaker_name(row) or "Speaker 1"


def is_generic_speaker(speaker):
    name = str(speaker or "").strip()
    if not name:
        return True
    return bool(_GENERIC_SPEAKER.fullmatch(name))


def infer_gender_from_speaker(speaker):
    name = str(speaker or "").strip()
    if not name or is_generic_speaker(name):
        return ""
    female = any(pattern.search(name) for pattern in _FEMALE_NAME_PATTERNS)
    male = any(pattern.search(name) for pattern in _MALE_NAME_PATTERNS)
    if female and not male:
        return "female"
    if male and not female:
        return "male"
    return ""


def speaker_genders(project):
    """Return the normalized named-character gender map of a project."""
    raw = project.get("speaker_genders")
    if not isinstance(raw, dict):
        return {}
    result = {}
    for speaker, value in raw.items():
        name = str(speaker or "").strip()
        gender = normalize_gender(value)
        if name and gender:
            result[name] = gender
    return result


def segment_gender(project, row):
    """Return the explicitly assigned gender for this line, if any."""
    name = speaker_name(row)
    if name and not is_generic_speaker(name):
        gender = speaker_genders(project).get(name)
        if gender:
            return gender
    return normalize_gender(row.get("gender"))


def resolved_voice(project, row, fallback=None):
    """Return the only valid voice for this line's character gender."""
    gender = segment_gender(project, row)
    if gender:
        return GENDER_VOICES[gender]
    voice = fallback if fallback in SUPPORTED_VOICES else row.get("voice")
    if voice in SUPPORTED_VOICES:
        return voice
    return DEFAULT_VOICE


def display_gender(project, row):
    """Gender for UI/status display, including legacy lines saved by voice."""
    return segment_gender(project, row) or gender_for_voice(resolved_voice(project, row)) or "male"


def _set_row_gender(row, gender, *, source=None):
    """Set an explicit row gender and keep its voice/clip consistent.

    Returns True when any visible field of the row changed.
    """
    gender = normalize_gender(gender) or "male"
    changed = False
    expected_voice = GENDER_VOICES[gender]
    old_voice = row.get("voice")
    old_supported = old_voice in SUPPORTED_VOICES
    old_effective_voice = old_voice if old_supported else DEFAULT_VOICE
    if old_effective_voice != expected_voice or (old_voice and not old_supported):
        if any(row.get(key) is not None for key in ("audio", "tts_key", "dub_seconds", "fit_speed")):
            clear_voice(row)
            changed = True
    if row.get("gender") != gender:
        row["gender"] = gender
        changed = True
    if row.get("voice") != expected_voice:
        row["voice"] = expected_voice
        changed = True
    if source is not None and row.get("gender_source") != source:
        row["gender_source"] = source
        changed = True
    return changed


def apply_detected_genders(project, detected):
    """Apply movie-audio gender detections to subtitle rows.

    ``detected`` maps a segment id to ``"female"`` or ``"male"``.  Generic
    placeholder lines are updated independently.  A named character receives
    the majority detected gender across its lines and the character map is
    updated, so one character always keeps one voice that matches the movie.
    """
    rows = project.get("segments")
    if not isinstance(rows, list) or not detected:
        return False

    existing_map = speaker_genders(project)
    direct = {}
    named_votes = {}
    for row in rows:
        gender = normalize_gender(detected.get(str(row.get("id"))))
        if not gender:
            continue
        name = speaker_name(row)
        if name and not is_generic_speaker(name):
            named_votes.setdefault(name, []).append(gender)
        else:
            direct[str(row.get("id"))] = gender

    changed = False
    new_map = dict(existing_map)
    for name, votes in named_votes.items():
        counts = Counter(votes)
        top = max(counts.values())
        new_map[name] = next(gender for gender in votes if counts[gender] == top)
    if new_map != existing_map:
        project["speaker_genders"] = new_map
        changed = True

    for row in rows:
        name = speaker_name(row)
        if name and not is_generic_speaker(name):
            if name in new_map and name in named_votes:
                if _set_row_gender(
                    row,
                    new_map[name],
                    source=GENDER_SOURCE_DETECTED,
                ):
                    changed = True
            continue
        gender = direct.get(str(row.get("id")))
        if gender and _set_row_gender(row, gender, source=GENDER_SOURCE_DETECTED):
            changed = True
    return changed


def _named_gender(name, items, old_map):
    """Resolve one named character's gender consistently for all of its lines."""
    if name in old_map:
        return old_map[name]
    explicit = [
        normalize_gender(row.get("gender"))
        for row in items
        if normalize_gender(row.get("gender"))
    ]
    if explicit:
        counts = Counter(explicit)
        top = max(counts.values())
        return next(value for value in explicit if counts[value] == top)
    inferred = infer_gender_from_speaker(name)
    if inferred:
        return inferred
    for row in items:
        voice_gender = gender_for_voice(row.get("voice"))
        if voice_gender:
            return voice_gender
    return "male"


def sync_project_genders(project):
    """Normalize character genders and enforce one gender per named character.

    All lines of a named character get the same gender and the matching voice.
    Legacy generic placeholder lines (such as "Speaker 1") without an explicit
    gender are left untouched so old projects keep their saved voices.
    Whenever a line's voice changes, its old clip is cleared so it has to be
    regenerated with the correct gender voice.
    """
    changed = False
    rows = project.get("segments")
    if not isinstance(rows, list):
        return False

    old_raw_map = project.get("speaker_genders")
    old_map = speaker_genders(project)
    named_rows = {}
    for row in rows:
        name = speaker_name(row)
        if not name or is_generic_speaker(name):
            continue
        named_rows.setdefault(name, []).append(row)

    new_map = {
        name: _named_gender(name, items, old_map)
        for name, items in named_rows.items()
    }
    if new_map or "speaker_genders" in project:
        if old_raw_map != new_map:
            project["speaker_genders"] = new_map
            changed = True

    for row in rows:
        name = speaker_name(row)
        if name and not is_generic_speaker(name):
            if _set_row_gender(row, new_map[name]):
                changed = True
            continue
        # Generic placeholders are per-line. Only explicit metadata is enforced.
        explicit = normalize_gender(row.get("gender"))
        if explicit and _set_row_gender(row, explicit):
            changed = True

    return changed


def reconcile_genders(project, incoming_rows, old_rows_by_id):
    """Update project character genders from an edited segment list.

    A gender change on any line of a named character applies to every line of
    that character.  Generic placeholder rows keep their own line gender.
    Raises ``ValueError`` if two lines of one character request different
    genders in the same save.
    """
    old_map = speaker_genders(project)
    named_rows = {}
    order = []
    for row in incoming_rows:
        name = speaker_name(row)
        if not name or is_generic_speaker(name):
            continue
        if name not in named_rows:
            named_rows[name] = []
            order.append(name)
        named_rows[name].append(row)

    requested = {}
    for name, items in named_rows.items():
        previous_gender = old_map.get(name, "")
        for row in items:
            old = old_rows_by_id.get(str(row.get("id")))
            incoming = normalize_gender(row.get("gender"))
            if not incoming:
                continue
            before = normalize_gender(old.get("gender")) if old else previous_gender
            if incoming != before:
                requested.setdefault(name, set()).add(incoming)

    new_map = {}
    for name in order:
        options = requested.get(name)
        if options:
            if len(options) > 1:
                raise ValueError(
                    f"All lines for character '{name}' must use the same gender voice."
                )
            new_map[name] = next(iter(options))
            continue
        if name in old_map:
            new_map[name] = old_map[name]
            continue
        values = {
            normalize_gender(row.get("gender"))
            for row in named_rows[name]
            if normalize_gender(row.get("gender"))
        }
        if len(values) > 1:
            raise ValueError(
                f"All lines for character '{name}' must use the same gender voice."
            )
        if len(values) == 1:
            new_map[name] = next(iter(values))
        else:
            new_map[name] = _named_gender(name, named_rows[name], old_map)

    if new_map or "speaker_genders" in project:
        project["speaker_genders"] = new_map

    for row in incoming_rows:
        name = speaker_name(row)
        old = old_rows_by_id.get(str(row.get("id")))
        incoming_gender = normalize_gender(row.get("gender"))
        explicit_change = (
            incoming_gender
            and (old is None or normalize_gender(old.get("gender")) != incoming_gender)
        )
        source = GENDER_SOURCE_MANUAL if explicit_change else None
        if name and not is_generic_speaker(name):
            _set_row_gender(row, new_map[name], source=source)
        else:
            explicit = normalize_gender(row.get("gender"))
            if explicit:
                _set_row_gender(row, explicit, source=source)

    return new_map


def set_speaker_gender(project, gender, *, speaker=None, segment_id=None):
    """Set explicit gender for one named character or one placeholder line.

    ``segment_id`` updates the whole named character, or only that line when
    the speaker is a generic placeholder such as "Speaker 1".
    ``speaker`` updates every line carrying that speaker label.
    Returns the list of changed row ids.
    """
    target_gender = normalize_gender(gender)
    if not target_gender:
        raise ValueError("Gender must be male or female.")

    rows = project.get("segments")
    if not isinstance(rows, list):
        rows = []

    if segment_id is not None:
        row = next((item for item in rows if str(item.get("id")) == str(segment_id)), None)
        if row is None:
            raise KeyError("Dialogue segment not found")
        name = speaker_name(row)
        if name and not is_generic_speaker(name):
            targets = [item for item in rows if speaker_name(item) == name]
            genders = project.get("speaker_genders")
            if not isinstance(genders, dict):
                genders = {}
                project["speaker_genders"] = genders
            genders[name] = target_gender
        else:
            targets = [row]
    elif speaker is not None:
        name = str(speaker).strip()
        targets = [item for item in rows if speaker_label(item) == (name or "Speaker 1")]
        if not targets:
            raise KeyError("Speaker not found")
        if name and not is_generic_speaker(name):
            genders = project.get("speaker_genders")
            if not isinstance(genders, dict):
                genders = {}
                project["speaker_genders"] = genders
            genders[name] = target_gender
    else:
        raise ValueError("Choose a speaker or dialogue line.")

    changed = []
    for row in targets:
        if _set_row_gender(row, target_gender, source=GENDER_SOURCE_MANUAL):
            changed.append(str(row.get("id")))
    return changed
