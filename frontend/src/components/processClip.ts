import type { SubtitleSegment } from "./SubtitleEditor";
import { generateKhmerVoices } from "./khmerVoiceClient";

type Batch = {
  segments: SubtitleSegment[];
  error?: string | null;
};

export async function processClip(
  projectId: string,
  saved: SubtitleSegment[],
  request: <T>(path: string, options: RequestInit) => Promise<T>,
  onSegments: (rows: SubtitleSegment[]) => void,
  onStatus: (text: string) => void,
  shouldPause: () => boolean,
  video?: string | null,
) {
  const base = `/api/projects/${projectId}`;
  let rows = saved;
  let stage = "Transcription";
  const paused = "Clip processing paused. Continue from the saved step when ready.";
  try {
    if (shouldPause()) return paused;
    if (!rows.length) {
      onStatus("Transcribing Chinese dialogue in the clip…");
      const result = await request<Batch>(`${base}/transcribe`, { method: "POST" });
      rows = result.segments;
      onSegments(rows);
      if (!rows.length) return "No dialogue was detected in this clip.";
    }

    stage = "Translation";
    let remaining = rows.filter(row => row.original.trim() && !row.translated.trim()).length;
    while (remaining > 0) {
      if (shouldPause()) return paused;
      onStatus(`Translating the clip into Khmer · ${remaining} lines remaining`);
      const result = await request<Batch & { remaining: number }>(
        `${base}/translate-local-next`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ limit: 4 }),
        },
      );
      rows = result.segments;
      onSegments(rows);
      if (result.error) throw new Error(result.error);
      if (result.remaining >= remaining) throw new Error("No more lines were translated.");
      remaining = result.remaining;
    }

    stage = "Voice generation";
    let translated = rows.filter(row => row.translated.trim()).length;
    let ready = rows.filter(row => row.translated.trim() && row.audio).length;
    while (translated > 0) {
      if (shouldPause()) return paused;
      onStatus(`Generating Khmer voices · ${ready} of ${translated} ready`);
      const result = await generateKhmerVoices(projectId, { video }, onSegments, onStatus);
      if (result.error) throw new Error(result.error);
      ready = result.ready;
      translated = result.segments.filter(row => row.translated.trim()).length;
      if (ready >= translated) break;
      if (!result.generated) throw new Error("No more voice clips were generated.");
    }
    return `Clip ready · ${ready} Khmer voice clips. You can review or export the dubbed video.`;
  } catch (error) {
    throw new Error(`${stage} stopped. ${error instanceof Error ? error.message : String(error)}`);
  }
}
