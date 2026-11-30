import { useEffect, useState } from "react";

type Reply = Record<string, unknown>;

const MAX_BATCHES = 10;

function voiceCount(data: Reply): number | null {
  const project = data.project as Reply | undefined;
  const segments = data.segments ?? project?.segments;

  if (!Array.isArray(segments)) return null;

  return segments.filter(
    (row) => row && typeof row === "object" && row.audio
  ).length;
}

function generatedCount(data: Reply): number | null {
  for (const key of [
    "generated_now",
    "generated",
    "generated_count",
    "new_voices",
  ]) {
    const value = data[key];

    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }

  return null;
}

function notify(message: string) {
  window.dispatchEvent(
    new CustomEvent("kkd-1000-voice-progress", {
      detail: message,
    })
  );
}

async function runBatches(
  request: () => Promise<Reply>,
  initialCount: number | null = null
): Promise<Reply> {
  let previousCount = initialCount;
  let newVoices = 0;
  let last: Reply | null = null;

  notify("Starting up to 1,000 Khmer voices...");

  for (let batch = 1; batch <= MAX_BATCHES; batch++) {
    notify(
      `Generating Khmer voices — batch ${batch} of ${MAX_BATCHES}. ` +
      `${newVoices} new voices counted.`
    );

    let data: Reply;

    try {
      data = await request();
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : String(error);

      throw new Error(
        `Stopped after ${newVoices} new voices counted. ` +
        `${reason}. Completed batches remain saved.`
      );
    }

    last = data;

    const currentCount = voiceCount(data);
    const reported = generatedCount(data);

    const gained =
      previousCount !== null && currentCount !== null
        ? Math.max(0, currentCount - previousCount)
        : reported;

    if (gained !== null) {
      newVoices += gained;
    }

    previousCount = currentCount ?? previousCount;

    notify(
      `Batch ${batch}/${MAX_BATCHES} completed · ` +
      `${newVoices} new voices counted` +
      (currentCount !== null
        ? ` · ${currentCount} total voice files`
        : "")
    );

    // No missing voices remain, or no further progress.
    if (gained === 0) break;

    // Yield briefly to the UI between requests.
    if (batch < MAX_BATCHES) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, 500)
      );
    }
  }

  if (!last) {
    throw new Error("No voice generation response received.");
  }

  const result = { ...last };

  // Keep the original backend response format.
  for (const key of [
    "generated_now",
    "generated",
    "generated_count",
    "new_voices",
  ]) {
    if (typeof result[key] === "number") {
      result[key] = newVoices;
    }
  }

  notify(
    `Finished. ${newVoices} new voices counted. ` +
    "Completed batches are saved."
  );

  return result;
}

export async function runVoice1000Fetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  let initialCount: number | null = null;

  // Obtain the saved count before the first batch.
  const url = typeof input === "string" ? input : input.toString();

  if (url.endsWith("/dub-next")) {
    try {
      const response = await fetch(
        url.slice(0, -"/dub-next".length)
      );

      if (response.ok) {
        initialCount = voiceCount(
          (await response.json()) as Reply
        );
      }
    } catch {
      // Generation can still work without a baseline.
    }
  }

  const result = await runBatches(async () => {
    const response = await fetch(input, init);

    let data: Reply;

    try {
      data = (await response.json()) as Reply;
    } catch {
      throw new Error("Invalid backend response");
    }

    if (!response.ok) {
      throw new Error(
        typeof data.detail === "string"
          ? data.detail
          : `Voice API error ${response.status}`
      );
    }

    if (typeof data.error === "string" && data.error) {
      throw new Error(data.error);
    }

    return data;
  }, initialCount);

  return new Response(JSON.stringify(result), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

export async function runVoice1000Send<T>(
  sendOneBatch: () => Promise<T>
): Promise<T> {
  const result = await runBatches(async () => {
    const data = await sendOneBatch();

    if (!data || typeof data !== "object") {
      throw new Error("Invalid backend response");
    }

    const reply = data as Reply;

    if (typeof reply.error === "string" && reply.error) {
      throw new Error(reply.error);
    }

    return reply;
  });

  return result as T;
}

export function VoiceBatchProgress() {
  const [message, setMessage] = useState("");

  useEffect(() => {
    const listener = (event: Event) => {
      setMessage((event as CustomEvent<string>).detail);
    };

    window.addEventListener(
      "kkd-1000-voice-progress",
      listener
    );

    return () => {
      window.removeEventListener(
        "kkd-1000-voice-progress",
        listener
      );
    };
  }, []);

  return message ? (
    <p
      role="status"
      style={{
        marginTop: 12,
        color: "#b8d8f9",
        fontSize: 13,
        lineHeight: 1.6,
      }}
    >
      {message}
    </p>
  ) : null;
}
