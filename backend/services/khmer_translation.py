"""Checks and batch inference for Chinese-to-Khmer subtitles."""
import math
import re
import unicodedata
from collections import Counter, OrderedDict
from difflib import SequenceMatcher
from functools import lru_cache

from translation_api import TARGET, cached_model_path, load_translation_model, model_candidates, translation_lock


HAN = re.compile(r"[\u3400-\u9fff\uf900-\ufaff\U00020000-\U0002fa1f]")
KHMER_LETTER = re.compile(r"[\u1780-\u17b3]")
THAI_OR_LAO = re.compile(r"[\u0e00-\u0eff]+")
NUMBERS = re.compile(r"[+-]?\d+(?:[.:/-]\d+)*")
IDENTIFIERS = re.compile(r"[A-Za-z]+[-_]?\d+[A-Za-z\d_-]*")
WEEKDAY = re.compile(r"(?:星期|礼拜|禮拜|周|週)([一二三四五六七天日]|[1-7](?!\d))")
DAY_NUMBERS = str.maketrans("一二三四五六七天日", "123456777")
KHMER_DAYS = ("ចន្ទ", "អង្គារ", "ពុធ", "ព្រហស្បតិ៍", "សុក្រ", "សៅរ៍", "អាទិត្យ")
ZH_DIGITS = dict(zip("〇零一二两兩三四五六七八九", (0, 0, 1, 2, 2, 2, 3, 4, 5, 6, 7, 8, 9), strict=True))
COUNT_UNITS = {"十": 10, "百": 100, "千": 1000}
WRITTEN_COUNT = re.compile(
    r"(?<![〇零一二两兩三四五六七八九十百千万萬亿億点點\d])"
    r"[〇零一二两兩三四五六七八九十百千万萬亿億]+"
    r"(?=(?:多|余|餘)?(?:[岁歲年天人件个個位次层層名本张張辆輛倍颗顆枚]|公里|分钟|分鐘)|(?<=[万萬亿億])(?:$|[，。,.!?！？]))"
)
COUNTED_UNITS = {"岁": "ឆ្នាំ", "歲": "ឆ្នាំ", "年": "ឆ្នាំ", "天": "ថ្ងៃ", "人": "នាក់",
                 "分钟": "នាទី", "分鐘": "នាទី", "公里": "គីឡូម៉ែត្រ"}
KHMER_TENS = ("", "ដប់", "ម្ភៃ", "សាមសិប", "សែសិប", "ហាសិប", "ហុកសិប", "ចិតសិប", "ប៉ែតសិប", "កៅសិប")
ZH_NUMBER = "[〇零一二两兩三四五六七八九十]{1,3}"
WRITTEN_CLOCK = re.compile(
    rf"(?<![〇零一二两兩三四五六七八九十百千万萬\d])({ZH_NUMBER})[点點]([钟鐘])?"
    rf"(?:(半)|({ZH_NUMBER}|\d{{1,2}})分|([一三])刻)?"
)
KHMER_ONES = ("សូន្យ", "មួយ", "ពីរ", "បី", "បួន", "ប្រាំ", "ប្រាំមួយ", "ប្រាំពីរ", "ប្រាំបី", "ប្រាំបួន")
KHMER_HOURS = (*KHMER_ONES, "ដប់", *("ដប់" + n for n in KHMER_ONES[1:]),
               "ម្ភៃ", *("ម្ភៃ" + n for n in KHMER_ONES[1:5]))
SPOKEN_KHMER_HOUR = re.compile("ម៉ោង(" + "|".join(sorted(KHMER_HOURS, key=len, reverse=True)) + ")")
# NLLB's average beam log score is used to route uncertain drafts for another check.
CHECK_SCORE = -0.8
CONTEXT_SCORE = -1.25
_draft_cache = OrderedDict()


def digits(text):
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"\d", lambda m: str(unicodedata.decimal(m[0])), text)
    return re.sub(r"(?<=\d),(?=\d{3}(?:\D|$))", "", text)


def clock_number(word):
    if word.isdecimal():
        return int(word)
    if word.startswith(("零", "〇")) and len(word) == 2:
        return ZH_DIGITS.get(word[1])
    tens, ten, ones = word.partition("十")
    if ten:
        high = ZH_DIGITS.get(tens) if tens else 1
        low = ZH_DIGITS.get(ones) if ones else 0
        return high * 10 + low if high is not None and low is not None else None
    return ZH_DIGITS.get(word)


def counted_value(word):
    """Read clear cardinal quantities. Leave ranges like 二三十 and colloquial 一百二 ambiguous."""
    for variants, scale in (("亿億", 100000000), ("万萬", 10000)):
        match = re.search(f"[{variants}]", word)
        if match:
            high, low = word[:match.start()], word[match.end():]
            if not high or re.search(f"[{variants}]", low) or (len(low) == 1 and low in ZH_DIGITS):
                return None
            high = counted_value(high)
            low = counted_value(low.lstrip("零〇")) if low.strip("零〇") else 0
            return high * scale + low if high is not None and low is not None and low < scale else None
    if not any(c in COUNT_UNITS for c in word):
        return ZH_DIGITS.get(word) if len(word) == 1 else None
    total, digit, previous_unit = 0, None, 10000
    for char in word:
        if char in ZH_DIGITS:
            if digit not in (None, 0):
                return None
            digit = ZH_DIGITS[char]
        else:
            unit = COUNT_UNITS[char]
            if unit >= previous_unit or (digit is None and (unit != 10 or total)):
                return None
            total += (digit if digit is not None else 1) * unit
            previous_unit, digit = unit, None
    if digit and previous_unit > 10 and "零" not in word and "〇" not in word:
        return None
    return total + (digit or 0)


@lru_cache(maxsize=1024)
def written_clocks(text):
    clocks = []
    for match in WRITTEN_CLOCK.finditer(text):
        hour_word, oclock, half, mins, quarter = match.groups()
        hour = clock_number(hour_word)
        minute = clock_number(mins) if mins else None
        if half:
            minute = 30
        elif quarter:
            minute = ZH_DIGITS[quarter] * 15
        if hour is None or hour > 24 or (mins and (minute is None or minute >= 60)):
            continue
        tail = text[match.end():]
        before = text[:match.start()]
        # 一点 can mean "a little". Decimals and numbered points are also common in dialogue.
        if re.match(r"[〇零一二两兩三四五六七八九十\d点點]|意[见見]|建[议議]|要求|理由|原因", tail):
            continue
        if hour == 1 and not oclock and minute is None:
            if not (re.search(r"(?:凌晨|上午|中午|下午|晚上|早上|半夜|午夜|等到)$", before)
                    or re.match(r"整|左右|出[发發]|[见見]面", tail)):
                continue
        elif not oclock and minute is None:
            time_before = re.search(
                r"(?:凌晨|上午|中午|下午|晚上|早上|半夜|午夜|傍晚|等到|直到|快到|[从從]|[现現]在|已[经經])$", before)
            time_after = re.match(
                r"整|左右|[前后後]|(?:就|才|准时|準時)?(?:[到走去见見]|出[发發]|集合|起床|上班|下班|睡[觉覺])"
                r"|的(?:[车車]|航班|班次)", tail)
            if not (time_before or time_after or text.strip(" ，。！？,.!?") == match[0]):
                continue
        hours = (hour,)
        if 0 < hour < 12 and (re.search(r"(?:下午|晚上|傍晚|夜[里裡間间])$", before)
                              or (hour <= 2 and before.endswith("中午"))):
            hours += (hour + 12,)
        elif hour == 12 and re.search(r"(?:半夜|午夜|凌晨|晚上)$", before):
            hours += (0, 24)
        clocks.append((match[0], hours, minute))
    return tuple(clocks)


def numbers_match(source, khmer):
    # A numeric weekday (周5) is spoken as a day name in Khmer.
    remaining_source = WEEKDAY.sub(" ", source)
    clocks = written_clocks(source)
    if len(clocks) == 1 and not re.search(r"\d\s*[:点點時时]", source.replace(clocks[0][0], "", 1)):
        words = SPOKEN_KHMER_HOUR.findall(compact(khmer))
        if len(words) == 1 and KHMER_HOURS.index(words[0]) not in clocks[0][1]:
            return False
    if Counter(NUMBERS.findall(remaining_source)) == Counter(NUMBERS.findall(khmer)):
        return True
    # Recognize the same clock time on both sides before counting other digits,
    # so 九点, for example, can become ម៉ោង៩ without licensing an unrelated ៩.
    khmer = khmer.replace("\u200b", "")
    for phrase, hours, minute in clocks:
        hour_options = "|".join(f"0?{h}" if h < 10 else str(h) for h in hours)
        hour = rf"(?<![\d:.+/\-])(?:{hour_options})"
        if minute is None:
            daypart = r"(?=\s*(?:ព្រឹក|ល្ងាច|យប់|រសៀល|ថ្ងៃត្រង់))"
            clock = rf"(?:ម៉ោង\s*{hour}(?:[:.]00)?|{hour}[:.]00|{hour}{daypart})"
            clock += r"(?!\s*(?:និង\s*)?កន្លះ)"
        else:
            endings = [rf"[:.]{minute:02}", rf"\s*(?:និង\s*|\s+)0?{minute}\s*នាទី"]
            if minute == 30:
                endings.append(r"\s*(?:និង\s*)?កន្លះ")
            clock = hour + "(?:" + "|".join(endings) + ")"
        khmer, count = re.subn(clock + r"(?!\d|[:./]\d)", " ", khmer, count=1)
        if count:
            remaining_source = remaining_source.replace(phrase, " ", 1)
    source_numbers = Counter(NUMBERS.findall(remaining_source))
    target_numbers = Counter(NUMBERS.findall(khmer))
    # A literal source digit can also be spoken as words: 3天 → បីថ្ងៃ.
    spoken = compact(khmer)
    for n, unit in re.findall(r"(?<![\w.:+/-])([0-9]{1,2})(岁|歲|年|天|人|分钟|分鐘|公里)", remaining_source, re.ASCII):
        if source_numbers[n] <= target_numbers[n] or n != str(int(n)):
            continue
        value = int(n)
        word = KHMER_ONES[value] if value < 10 else KHMER_TENS[value // 10] + (KHMER_ONES[value % 10] if value % 10 else "")
        # Avoid matching 'three days' inside 'thirteen days'.
        number_prefix = "|".join((*KHMER_TENS[1:], "ប្រាំ", "រយ", "ពាន់"))
        found = re.search(f"({number_prefix})?{word}{COUNTED_UNITS[unit]}", spoken)
        if found and not found[1]:
            spoken = spoken[:found.start()] + " " + spoken[found.end():]
            source_numbers[n] -= 1
    if source_numbers - target_numbers:
        return False
    # A Chinese written quantity can be spoken in Khmer words or written in Khmer
    # digits, even in a line that also contains a literal number or identifier.
    written = Counter(value for word in WRITTEN_COUNT.findall(remaining_source)
                      if (value := counted_value(word)) is not None)
    extra = target_numbers - source_numbers
    for match in NUMBERS.finditer(khmer):
        token = match[0]
        if extra[token] and len(token) <= 16 and token.isdecimal():
            multiplier = re.match(r"\s*(ម៉ឺន|សែន|លាន)", khmer[match.end():])
            scale = {"ម៉ឺន": 10000, "សែន": 100000, "លាន": 1000000}[multiplier[1]] if multiplier else 1
            value = int(token) * scale
            if written[value]:
                written[value] -= 1
                extra[token] -= 1
    return not +extra


def compact(text):
    return re.sub(r"[\s\u200b]+", "", text)


def subtitle_text(text):
    line = " ".join(text.strip(" \t\r\n\u200b").split())
    line = line.translate(str.maketrans({"？": "?", "؟": "?", "！": "!", "，": ",", "،": ","}))
    return re.sub(r" +(?=[។៕!?,.])", "", line)


def literal_cue(text):
    return bool(IDENTIFIERS.fullmatch(text)) or all(
        char.isspace() or unicodedata.category(char)[0] in "PNS" for char in text
    )


DIALOGUE_END = re.compile(r"([。.!！?？…]+)$")
SPOKEN_CUES = {
    "救命": "ជួយផង", "救命啊": "ជួយផង", "快跑": "រត់ឱ្យលឿន",
    "小心": "ប្រយ័ត្ន", "当心": "ប្រយ័ត្ន", "當心": "ប្រយ័ត្ន", "等一下": "ចាំបន្តិច",
    "救人要紧": "ត្រូវជួយគេសិន", "救人要緊": "ត្រូវជួយគេសិន",
    "就这么办": "ធ្វើតាមហ្នឹងចុះ", "就這麼辦": "ធ្វើតាមហ្នឹងចុះ",
    "今日欠你一份人情": "ថ្ងៃនេះ ខ្ញុំជំពាក់គុណអ្នកហើយ",
    "今天欠你一份人情": "ថ្ងៃនេះ ខ្ញុំជំពាក់គុណអ្នកហើយ",
}
AMBIGUOUS_REPLY = re.compile(r"(?:好[啊呀吧啦]?|行[啊了吧]?|是[啊呀吗嗎]?|是我|老[大二三]|老[东東]西|算了[吧]?|够了|夠了|没事|沒事|哼|唉|嗯)")
OWE_A_FAVOR = re.compile(r"欠[^，。！？,.!?]{0,18}人情")
CALM_DOWN = re.compile(r"消[气氣]|息怒")
QUESTIONING_URGENCY = re.compile(r"急什[么麼]|[着著]什[么麼]急")
MODEST_DENIAL = re.compile(r"我[哪怎](?:里|裡|[么麼])?敢")
DIALOGUE_INTENTS = (
    (QUESTIONING_URGENCY,
     "‘急什么’是在问为什么着急或催促。催促的场景可用 ប្រញាប់អីម្ល៉េះ?"),
    (re.compile(r"少[来來](?:这|這)一?套|[别別][来來](?:这|這)一?套"),
     "‘少来这套’是在拒绝或拆穿对方的说辞，保留不耐烦的口气。"),
    (re.compile(r"人情[^。！？]{0,12}[记記]|[记記][^。！？]{0,8}人情"),
     "记下人情是不会忘记对方的帮助，可用 មិនភ្លេចគុណ 表达感激。"),
    (re.compile(r"[真可][是还還]?[会會]挑[时時]候"),
     "‘真会挑时候’可能是抱怨来得不巧。用上下文判断是真夸还是反话。"),
    (MODEST_DENIAL,
     "‘我哪敢’是说自己不敢，可能是在辩解或客气地否认。‘敢’是 ហ៊ាន。"),
)
EXPRESSIVE_DIALOGUE = re.compile(
    r"难道|難道|怎[么麼]可能|居然|竟然|才怪|[你您](?:没|沒)事[儿兒]?吧|"
    r"[别別]再|不要再|劳驾|勞駕|有[劳勞]|拜[托託]|您|老子|给我留着|給我留著"
)
CONTINUATION = re.compile(
    r"^(?:只要|要是|如果|既然|虽然|雖然|哪怕|就算|除非|与其|與其|因为|因為)|"
    r"(?:但是|可是|所以|只要|不然|要不然|一旦|以免)$"
)
ADDRESS = r"(?:លោក(?:ស្រី)?|អ្នក|ឯង|បង|អូន|គាត់|នាង|ខ្ញុំ|យើង)"
CHOICE_OF_ADDRESS = re.compile(ADDRESS + r"\s*[/／|]\s*" + ADDRESS)


def preserve_dialogue_ending(source, khmer):
    ending = DIALOGUE_END.search(source)
    if not ending or khmer.endswith(("?", "!", "…", "...")):
        return khmer
    marks = ending[0]
    if "?" in marks or "？" in marks:
        return khmer
    if "!" in marks or "！" in marks:
        return khmer.rstrip("។៕. ") + "!"
    if "…" in marks or marks.endswith("..."):
        return khmer.rstrip("។៕. ") + "…"
    return khmer


def needs_dialogue_context(text):
    words = text.strip(" \t\n，,。.!！?？…")
    return bool(AMBIGUOUS_REPLY.fullmatch(words) or EXPRESSIVE_DIALOGUE.search(words)
                or OWE_A_FAVOR.search(words) or CALM_DOWN.search(words) or CONTINUATION.search(words)
                or any(pattern.search(words) for pattern, _ in DIALOGUE_INTENTS))


def continues_dialogue(previous, text):
    return bool(not previous.endswith(("。", "！", "？", ".", "!", "?"))
                and CONTINUATION.search(previous.rstrip(" ，,"))
                and re.match(r"^(?:[我你您他她咱][们們]?)?(?:就|才|便|那[么麼]|也|却|卻|但|可是|否[则則])", text))


def word_by_word_spacing(khmer):
    # A short subject or particle followed by several separately spaced words is
    # characteristic of literal NLLB drafts. Ask for a fluent reading in context.
    return bool(re.search(r"(?:^|[។!?]\s*)(?:ខ្ញុំ|អ្នក|យើង|គាត់|នាង|កុំ|តើ) +"
                          r"(?:[\u1780-\u17d3]{1,7} +){2,}[\u1780-\u17d3]{1,7}(?:[។!?.,]|$)", khmer))


def fixed_translation(text, glossary):
    if text in glossary:
        return glossary[text]
    if literal_cue(text):
        return text
    ending = DIALOGUE_END.search(text)
    base = text[:ending.start()].rstrip() if ending else text
    punctuation = ending[0].translate(str.maketrans("。！？", "។!?")) if ending else ""
    if punctuation == ".":
        punctuation = "។"
    answer = glossary.get(base)
    if answer is None and "?" not in punctuation and "…" not in punctuation:
        answer = SPOKEN_CUES.get(base)
        if answer and any(compact(km) not in compact(answer) for _, km in subtitle_terms(text, glossary)):
            return None
    if answer is None:
        return None
    return answer.rstrip("។៕.!?…") + punctuation if ending else answer


def delivery_problem(source, khmer):
    if re.search(r"[吗嗎][?？!！.。…]*$", source) and not re.search(r"[?？]|តើ|ទេ|ឬ|មែន", khmer):
        return "The Chinese asks a yes/no question. Keep it a question in Khmer."
    prohibition = re.match(r"^(?:[你您]|[请請]|千[万萬])*[，, ]*(?:[别別]|不要|不[许許准])(?:再)?"
                           r"(走|去|[进進][来來]?|[开開][门門]|碰|告[诉訴])", source)
    if prohibition and not re.search(r"កុំ|ហាម|មិន|ពុំ|អត់|ឈប់|ចៀសវាង|ជៀសវាង", khmer):
        # An affirmative paraphrase such as 'stay here' for 别走 is legitimate.
        # Flag only a positive instruction to carry out the very action being forbidden.
        verbs = {"走": "ចេញ|ទៅ", "去": "ទៅ", "进": "ចូល", "進": "ចូល", "开": "បើក", "開": "បើក",
                 "碰": "ប៉ះ", "告": "ប្រាប់"}
        if re.match(r"^(?:(?:សូម|ចូរ|អ្នក|ឯង|លោក|ប្រញាប់)\s*)*(?:" + verbs[prohibition[1][0]] + r")", khmer):
            return "The Khmer gives an instruction that the Chinese forbids."
    return None


def spoken_dialogue_problem(source, khmer):
    delivery = delivery_problem(source, khmer)
    if delivery:
        return delivery
    if CHOICE_OF_ADDRESS.search(khmer):
        return "Choose one form of address for the speaker. Remove slash-separated alternatives."
    if word_by_word_spacing(khmer):
        return "Write natural spoken Khmer with spaces between phrases."
    if re.search(r"(?:ទេ|ឬនៅ)\s*(?:ឬ|រឺ)\s*ទេ[?។]?$", khmer):
        return "Use one natural Khmer question ending."
    if (OWE_A_FAVOR.search(source) and not re.search(r"[钱錢款费費元债債银銀]", source)
            and re.search(r"(?:ជំពាក់|សង|បង់|ជំនួស)\s*(?:លុយ|ប្រាក់|ថ្លៃ)", khmer)):
        return "欠人情 means owing someone a favor. Keep the obligation social."
    if CALM_DOWN.search(source) and "ធ្វើឱ្យខ្លួនអ្នកសម្រាក" in compact(khmer):
        return "Use a natural request to calm down, such as សូមកុំខឹងអី."
    if (QUESTIONING_URGENCY.search(source) and "ភ្ញាក់ផ្អើល" in compact(khmer)
            and not re.search(r"[惊驚吓嚇]|意外", source)):
        return "急什么 asks about being in a hurry or worrying. Use Khmer for urgency, such as ប្រញាប់អីម្ល៉េះ?"
    if MODEST_DENIAL.search(source) and re.search(r"(?:មិន|អត់)ហ៊ុន", compact(khmer)):
        return "For 敢 meaning dare, use the Khmer verb ហ៊ាន."
    return None


def output_problem(source, khmer, terms=()):
    if not KHMER_LETTER.search(khmer) or HAN.search(khmer) or "\ufffd" in khmer:
        return "The model returned incomplete or mixed-language Khmer."
    if re.search(r"```|^\s*(?:translation|khmer(?: translation)?|បកប្រែ|ការបកប្រែ)\s*[:：]", khmer, re.I):
        return "The model included a translation label or formatting in the dialogue."
    spoken = spoken_dialogue_problem(source, khmer)
    if spoken:
        return spoken
    for word in THAI_OR_LAO.findall(khmer):
        if word not in source and not any(word in target for _, target in terms):
            return "The model mixed another language into the Khmer subtitle."
    if len(khmer) > max(64, 15 * len(source)):
        return "The model produced extra text beyond this subtitle."
    normalized_source, normalized_khmer = digits(source), digits(khmer)
    if not numbers_match(normalized_source, normalized_khmer):
        return "The numbers in the translation differ from the source."
    if Counter(IDENTIFIERS.findall(normalized_source)) != Counter(IDENTIFIERS.findall(normalized_khmer)):
        return "An identifier changed in the translation."
    for day in WEEKDAY.findall(normalized_source):
        if KHMER_DAYS[int(day.translate(DAY_NUMBERS)) - 1] not in compact(khmer):
            return "The weekday differs from the source."
    if any(compact(target) not in compact(khmer) for _, target in terms):
        return "The translation missed a preferred glossary term."
    return None


def consistent_translations(segments, lines):
    """Reuse wording when earlier subtitles from this speaker agree, ignoring conflicted entries."""
    wanted = {(line.text, segments[line.index].get("speaker")) for line in lines}
    counts = {}
    for row in segments:
        key = str(row.get("original") or "").strip(), row.get("speaker")
        km = str(row.get("translated") or "").strip()
        if km and key in wanted:
            counts.setdefault(key, Counter())[km] += 1
    return {key: next(iter(versions)) for key, versions in counts.items()
            if len(versions) == 1 and sum(versions.values()) >= 2}


def subtitle_terms(text, glossary):
    # The bundled greetings are whole utterances. For example 你好 inside 祝你好运
    # does not mean "hello". Names and other user terminology can occur inside a cue.
    clauses = set(re.findall(r"[\w\u3400-\u9fff]+", text))
    terms = [src for src in glossary if src and src in text and
             (src not in {"你好", "谢谢", "对不起", "再见"} or src in clauses)]
    covered = [False] * len(text)
    matches = []
    for src in sorted(terms, key=len, reverse=True):
        for match in re.finditer(re.escape(src), text):
            start, end = match.span()
            if not any(covered[start:end]):
                if (src, glossary[src]) not in matches:
                    matches.append((src, glossary[src]))
                covered[start:end] = [True] * (end - start)
    return tuple(matches)


def wording_references(segments, lines, glossary):
    """Find established short source/Khmer pairs from this project and speaker for use as examples."""
    if not lines:
        return {}
    wanted = {line.text for line in lines}
    versions = {}
    for row in segments:
        speaker = row.get("speaker")
        src = str(row.get("original") or "").strip().rstrip("。.!！?？…")
        if (not 2 <= len(src) <= 6 or not all(HAN.fullmatch(c) for c in src)
                or src in glossary or needs_dialogue_context(src) or not any(src in text for text in wanted)):
            continue
        km = str(row.get("translated") or "").strip().rstrip("។៕.!?…").strip()
        if km and len(km) <= 64 and not output_problem(src, km):
            versions.setdefault((speaker, src), Counter())[km] += 1
    by_speaker = {}
    speakers_by_source = {}
    for (speaker, src), counts in versions.items():
        km, n = counts.most_common(1)[0]
        if len(counts) == 1 and n >= 2:
            by_speaker.setdefault(speaker, {})[src] = km
        speakers_by_source.setdefault(src, {})[speaker] = counts
    shared = {}
    for src, speakers in speakers_by_source.items():
        spellings = {km for counts in speakers.values() for km in counts}
        if len([s for s in speakers if s]) >= 2 and len(spellings) == 1:
            shared[src] = next(iter(spellings))
    result = {}
    for line in lines:
        known = shared | by_speaker.get(segments[line.index].get("speaker"), {})
        preferred = subtitle_terms(line.text, glossary)
        result[line.index] = tuple((src, km) for src, km in subtitle_terms(line.text, known)
                                   if not any(src in term or term in src for term, _ in preferred))[:3]
    return result


def reference_line(row):
    """A bounded bilingual neighbour. Its Khmer is a wording reference, never a translation target."""
    source = str(row.get("original") or "").strip()[:240]
    saved = str(row.get("translated") or "").strip()
    info = {"chinese": source}
    if row.get("speaker"):
        info["speaker"] = str(row["speaker"])[:80]
    if source and saved and len(saved) <= 320 and not output_problem(source, saved):
        info["khmer"] = saved
    return info


def scene_neighbours(segments, first, last):
    """Return nearby spoken cues on both sides, stopping at a long silence."""
    nearby = []
    for edge, step in ((first, -1), (last, 1)):
        anchor = segments[edge]
        for index in range(edge + step, edge + 3 * step, step):
            if not 0 <= index < len(segments):
                break
            row = segments[index]
            if not str(row.get("original") or "").strip():
                break
            earlier, later = (row, anchor) if step < 0 else (anchor, row)
            end, start = earlier.get("end"), later.get("start")
            if isinstance(end, (int, float)) and isinstance(start, (int, float)) and start - end > 4:
                break
            nearby.append(index)
            anchor = row
    return nearby


def source_overlap(source, back_translation):
    left = "".join(HAN.findall(source))
    right = "".join(HAN.findall(back_translation))
    return bool(left and right) and SequenceMatcher(None, left, right, autojunk=False).ratio() >= 0.28


NEGATIVE = re.compile(r"[不没沒無无勿未甭]|别(?!人)|別(?!人)|禁止")
QUESTION = re.compile(r"[?？吗嗎谁誰哪幾几]|什[么麼]|怎[么樣麼样]|是否|如何|多少")
PRONOUN = re.compile(r"[我咱你您他她它][们們]?")


def people(text):
    common = str.maketrans("咱您她它們", "我你他他们")
    return {p.translate(common) for p in PRONOUN.findall(text)}


def dialogue_agrees(source, back):
    """A conservative routing check. Synonyms that fail it get the larger contextual model."""
    if bool(NEGATIVE.search(source)) != bool(NEGATIVE.search(back)):
        return False
    if QUESTION.search(source) and not QUESTION.search(back):
        return False
    if people(source) and people(source) != people(back):
        return False
    if [d.translate(DAY_NUMBERS) for d in WEEKDAY.findall(source)] != [d.translate(DAY_NUMBERS) for d in WEEKDAY.findall(back)]:
        return False
    left = "".join(HAN.findall(source))
    right = "".join(HAN.findall(back))
    return bool(left and right) and SequenceMatcher(None, left, right, autojunk=False).ratio() >= 0.55


def dialogue_markers_match(source, khmer):
    # Khmer can omit a subject or use a kinship term. Let the larger model handle
    # those cases when the smaller model cannot account for an explicit speaker.
    pronouns = people(source)
    if "我" in pronouns and not re.search(r"ខ្ញុំ|អញ", khmer):
        return False
    if "我们" in pronouns and "យើង" not in khmer:
        return False
    if "你" in pronouns and not re.search(r"អ្នក|ឯង|លោក|បង|អូន", khmer):
        return False
    if "你们" in pronouns and not re.search(r"អ្នករាល់|អ្នកទាំង|ពួក|រាល់គ្នា", khmer):
        return False
    if "他" in pronouns and not re.search(r"គាត់|នាង|គេ|វា|លោក|ព្រះអង្គ|ទ្រង់", khmer):
        return False
    if "他们" in pronouns and not re.search(r"ពួក|គេ|ទាំងនោះ", khmer):
        return False
    if NEGATIVE.search(source) and not re.search(r"មិន|ពុំ|ទេ|គ្មាន|អត់|ឥត|កុំ|ហាម|លែង", khmer):
        return False
    if not NEGATIVE.search(source) and re.search(r"មិន|ពុំ|គ្មាន|កុំ", khmer):
        return False
    return "ប្រហែល" not in khmer or bool(re.search(r"或[许許]|也[许許]|可能|恐怕|大概|估[计計]", source))


def mean_scores(translator, inputs, targets):
    # Score the supplied translation in one pass. Exclude the forced language token.
    results = translator.score_batch(inputs, targets, offset=1)
    return [sum(r.log_probs) / len(r.log_probs) if r.log_probs else float("-inf") for r in results]


def verify_dialogue_drafts(drafts, source):
    items = [(line, km) for line, km in drafts.items()
             if dialogue_markers_match(line.text, km) and not spoken_dialogue_problem(line.text, km)]
    if not items:
        return {}
    with translation_lock:
        translator, tokenizer = load_translation_model()
        if not callable(getattr(translator, "score_batch", None)):
            raise RuntimeError("The installed translation verifier does not support scoring.")
        chinese = [[source, *tokenizer.encode(line.text, out_type=str)] for line, _ in items]
        khmer = [[TARGET, *tokenizer.encode(km, out_type=str)] for _, km in items]
        forward = mean_scores(translator, [tokens + ["</s>"] for tokens in chinese], khmer)
        backward = mean_scores(translator, [tokens + ["</s>"] for tokens in khmer], chinese)
        baseline = mean_scores(translator, [[TARGET, "</s>"] for _ in items], chinese)
        verified = {}
        borderline = {}
        for (line, km), fwd, back, prior in zip(items, forward, backward, baseline, strict=True):
            if not all(math.isfinite(score) for score in (fwd, back, prior)):
                continue
            # Require evidence for this particular Chinese line in both directions.
            # A fluent generic answer can also score well with an empty source.
            if back - prior >= 0.6 and fwd >= -2.25 and back >= -3.5:
                verified[line] = km
            elif back > prior and fwd >= -2.8 and back >= -3.75:
                borderline.setdefault(km, []).append(line)
        for km, chinese_text, score, clipped in model_candidates(list(borderline), TARGET, source, scored=True):
            if not clipped and score >= CONTEXT_SCORE:
                for line in borderline[km]:
                    if dialogue_agrees(line.text, chinese_text):
                        verified[line] = km
    return verified


def checked_drafts(texts, source):
    """Return a checked draft or None per distinct input. Only model results are cached."""
    answers = {}
    with translation_lock:
        missing = []
        for text in dict.fromkeys(texts):
            key = source, text
            if key in _draft_cache:
                answers[text] = _draft_cache[key]
                _draft_cache.move_to_end(key)
            else:
                missing.append(text)

        if not missing:
            return answers
        # The editor can use Ollama immediately if the offline weights are absent.
        cached_model_path()
        to_check = {}
        for text, khmer, score, truncated in model_candidates(missing, source, scored=True):
            khmer = subtitle_text(khmer)
            if (truncated or score < CONTEXT_SCORE or output_problem(text, khmer)
                    or not dialogue_markers_match(text, khmer)):
                answers[text] = None
            elif score < CHECK_SCORE:
                to_check.setdefault(khmer, []).append(text)
            else:
                answers[text] = khmer

        # Translate doubtful drafts back to the selected Chinese variant. Low overlap
        # is a reason to consult the dialogue model, never proof of a wrong translation.
        for khmer, chinese, _, truncated in model_candidates(list(to_check), TARGET, source):
            for text in to_check[khmer]:
                answers[text] = khmer if not truncated and source_overlap(text, chinese) else None
        for text in missing:
            _draft_cache[source, text] = answers[text]
        while len(_draft_cache) > 2048:
            _draft_cache.popitem(last=False)
    return answers
