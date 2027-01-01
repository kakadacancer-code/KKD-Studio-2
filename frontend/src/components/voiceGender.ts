export type VoiceGender = "female" | "male";

export const FEMALE_VOICE = "km-KH-SreymomNeural";
export const MALE_VOICE = "km-KH-PisethNeural";

export const GENDER_OPTIONS: ReadonlyArray<{
  value: VoiceGender;
  label: string;
  shortLabel: string;
  voice: string;
}> = [
  { value: "female", label: "Female — Sreymom voice", shortLabel: "Female", voice: FEMALE_VOICE },
  { value: "male", label: "Male — Piseth voice", shortLabel: "Male", voice: MALE_VOICE },
];

export function normalizeGender(value: unknown): VoiceGender | "" {
  if (typeof value !== "string") return "";
  const gender = value.trim().toLowerCase();
  if (["female", "f", "woman", "girl", "ស្រី"].includes(gender)) return "female";
  if (["male", "m", "man", "boy", "ប្រុស"].includes(gender)) return "male";
  return "";
}

export function genderForVoice(voice: unknown): VoiceGender {
  return voice === FEMALE_VOICE ? "female" : "male";
}

export function genderForRow(row: { gender?: string | null; voice?: string | null }): VoiceGender {
  return normalizeGender(row.gender) || genderForVoice(row.voice);
}

export function voiceForGender(gender: unknown): string {
  return normalizeGender(gender) === "female" ? FEMALE_VOICE : MALE_VOICE;
}

export function genderLabel(gender: unknown): string {
  return normalizeGender(gender) === "female" ? "Female — Sreymom voice" : "Male — Piseth voice";
}

export function speakerLabel(speaker: unknown): string {
  const name = typeof speaker === "string" ? speaker.trim() : "";
  return name || "Speaker 1";
}

export function isGenericSpeaker(speaker: unknown): boolean {
  const name = typeof speaker === "string" ? speaker.trim() : "";
  return !name || /^(?:speaker|说话人|人物)\s*#?\s*\d*$/i.test(name);
}

export function genderRowIds<T extends { id: string; speaker?: string | null }>(
  rows: ReadonlyArray<T>,
  row: T,
): string[] {
  const name = (row.speaker || "").trim();
  if (isGenericSpeaker(name)) return [row.id];
  return rows
    .filter(target => (target.speaker || "").trim() === name)
    .map(target => target.id);
}

export function clearGenderDrafts<T extends { gender?: string }>(
  drafts: Record<string, T>,
  ids: Iterable<string>,
): Record<string, T> {
  const next = { ...drafts };
  for (const id of ids) {
    const draft = next[id];
    if (!draft) continue;
    const copy = { ...draft };
    delete copy.gender;
    if (Object.keys(copy).length) next[id] = copy;
    else delete next[id];
  }
  return next;
}

export async function waitForGenderWrites(): Promise<void> {
  while (pendingGenderWrites.size) {
    const results = await Promise.allSettled([...pendingGenderWrites]);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure) throw failure.reason;
  }
}

export function trackGenderWrite<T>(write: Promise<T>): Promise<T> {
  const tracked = write.finally(() => {
    pendingGenderWrites.delete(tracked);
  });
  pendingGenderWrites.add(tracked);
  return tracked;
}

const pendingGenderWrites = new Set<Promise<unknown>>();
