import { useState } from "react";
import type { SubtitleSegment } from "./SubtitleEditor";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

const GEMINI_PANEL =
  "mx-0 my-[22px] w-full min-w-0 basis-full rounded-[15px] border border-[rgba(139,92,246,0.32)] p-[22px] text-text shadow-[0_16px_38px_rgba(2,6,18,0.32),0_0_30px_rgba(124,92,255,0.1)] [background:radial-gradient(520px_240px_at_100%_0%,rgba(139,92,246,0.16),transparent_65%),radial-gradient(460px_240px_at_0%_100%,rgba(34,211,238,0.1),transparent_65%),rgba(13,22,40,0.78)]";

const GEMINI_FIELD =
  "grid gap-2 text-xs text-[#bdc9e2] max-[650px]:w-full";

const GEMINI_SELECT =
  "min-w-[170px] rounded-[9px] border border-line-strong bg-[rgba(7,13,25,0.72)] p-[11px] text-white focus:border-[rgba(125,211,252,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.16)] focus:outline-none max-[650px]:w-full";

const GEMINI_BUTTON_BASE =
  "relative isolate cursor-pointer overflow-hidden rounded-[9px] px-[17px] py-3 font-bold text-white transition-[transform,box-shadow,filter] duration-200 ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[45%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.2s_ease-in-out_infinite] before:content-[''] disabled:animate-none disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:brightness-[1.07]";

const GEMINI_AI_BUTTON =
  `${GEMINI_BUTTON_BASE} border border-[rgba(221,214,254,0.42)] bg-[image:var(--grad-ai)] bg-[length:220%_220%] shadow-[var(--glow-primary)] animate-[kkd-gradient-pan_5.6s_ease_infinite] enabled:hover:shadow-[0_12px_30px_rgba(99,102,241,0.45),0_0_24px_rgba(34,211,238,0.3)]`;

const GEMINI_APPLY_BUTTON =
  `${GEMINI_BUTTON_BASE} mx-0 my-1 mb-4 w-full border border-[rgba(153,246,228,0.45)] bg-[image:var(--grad-cool)] bg-[length:220%_220%] shadow-[var(--glow-cool)] animate-[kkd-gradient-pan_5.6s_ease_infinite] enabled:hover:shadow-[0_12px_30px_rgba(45,212,191,0.4),0_0_24px_rgba(56,189,248,0.26)]`;

const GEMINI_PAGE_BUTTON =
  "cursor-pointer rounded-lg border border-[#52617f] bg-[#283752] px-3.5 py-[9px] text-[#e2e6f8] transition-[transform,background,border-color,box-shadow] duration-[180ms] ease-spring enabled:hover:-translate-y-px enabled:hover:border-[rgba(125,211,252,0.5)] enabled:hover:bg-[linear-gradient(120deg,rgba(139,92,246,0.3),rgba(34,211,238,0.2))] enabled:hover:shadow-[0_8px_18px_rgba(2,6,18,0.28)]";

type Suggestion = {
  index: number;
  original: string;
  current: string;
  suggestion: string;
  start: number;
  end: number;
};

type Props = {
  projectId: string;
  onUpdated: (segments: SubtitleSegment[]) => void;
};

export default function GeminiTranslationPanel({
  projectId,
  onUpdated,
}: Props) {
  const [source, setSource] = useState("zho_Hans");
  const [mode, setMode] = useState("improve");
  const [offset, setOffset] = useState(0);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [model, setModel] = useState("");

  async function preview() {
    setBusy(true);
    setNotice("Gemini is preparing Khmer suggestions...");
    setSuggestions([]);

    try {
      const response = await fetch(
        `${API}/api/projects/${projectId}/gemini-translate-preview`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source,
            mode,
            limit: 8,
            offset,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : "Gemini translation failed"
        );
      }

      const incoming = (data.suggestions ?? []) as Suggestion[];

      setSuggestions(incoming);
      setSelected(incoming.map((item) => item.index));
      setModel(data.model ?? "");

      setNotice(
        incoming.length
          ? `Generated ${incoming.length} Khmer suggestions. Review before applying.`
          : "No subtitles found in this batch."
      );
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      setBusy(false);
    }
  }

  function updateSuggestion(index: number, text: string) {
    setSuggestions((old) =>
      old.map((item) =>
        item.index === index
          ? { ...item, suggestion: text }
          : item
      )
    );
  }

  function toggleSelected(index: number, checked: boolean) {
    setSelected((old) =>
      checked
        ? [...new Set([...old, index])]
        : old.filter((item) => item !== index)
    );
  }

  async function apply() {
    const chosen = suggestions.filter((item) =>
      selected.includes(item.index)
    );

    if (!chosen.length) {
      setNotice("Select at least one translation.");
      return;
    }

    const replacing = chosen.some(
      (item) =>
        item.current.trim() &&
        item.current.trim() !== item.suggestion.trim()
    );

    if (
      replacing &&
      !window.confirm(
        "Replace the selected Khmer translations? " +
        "Their previously generated AI voice clips may need " +
        "to be regenerated. A project backup will be saved."
      )
    ) {
      return;
    }

    setBusy(true);
    setNotice("Saving approved Khmer translations...");

    try {
      const response = await fetch(
        `${API}/api/projects/${projectId}/gemini-translate-apply`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: chosen,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : "Could not apply translations"
        );
      }

      onUpdated(data.segments as SubtitleSegment[]);
      setSuggestions([]);
      setSelected([]);

      setNotice(
        `Applied ${data.applied} translations. ` +
        `${data.regenerate_voice} existing voice clips ` +
        "need regeneration."
      );
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={GEMINI_PANEL}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="m-0 w-fit bg-[linear-gradient(105deg,#fff,#d8b4fe_55%,#7dd3fc)] bg-clip-text text-lg font-bold text-transparent">✦ Gemini AI · Natural Khmer Translation</h3>
          <p className="m-0 text-xs leading-[1.7] text-muted">
            Improve Chinese dialogue into clear spoken Khmer.
            Original voice timing stays unchanged.
          </p>
        </div>
        {model && <small className="text-[#c4b5fd]">{model}</small>}
      </div>

      <div className="mt-5 flex flex-wrap items-end gap-3">
        <label className={GEMINI_FIELD}>
          Chinese language
          <select
            className={GEMINI_SELECT}
            value={source}
            disabled={busy}
            onChange={(event) => {
              setSource(event.target.value);
              setSuggestions([]);
            }}
          >
            <option value="zho_Hans">Simplified Chinese</option>
            <option value="zho_Hant">Traditional Chinese</option>
          </select>
        </label>

        <label className={GEMINI_FIELD}>
          Translation mode
          <select
            className={GEMINI_SELECT}
            value={mode}
            disabled={busy}
            onChange={(event) => {
              setMode(event.target.value);
              setOffset(0);
              setSuggestions([]);
            }}
          >
            <option value="improve">
              Improve existing Khmer
            </option>
            <option value="missing">
              Translate missing lines
            </option>
          </select>
        </label>

        <button
          className={GEMINI_AI_BUTTON}
          type="button"
          disabled={busy}
          onClick={() => void preview()}
        >
          {busy ? "Working..." : "✦ Translate with Gemini"}
        </button>
      </div>

      <p className="text-xs leading-[1.7] text-muted">
        Save subtitle edits before using Gemini. Suggestions
        are not saved until you approve them.
      </p>

      {notice && (
        <p
          className="mx-0 my-4 rounded-[9px] border border-[rgba(139,92,246,0.32)] bg-[linear-gradient(105deg,rgba(139,92,246,0.2),rgba(34,211,238,0.1))] p-3 text-[13px] text-[#e7e0ff] animate-[kkd-rise_0.28s_var(--ease-spring)]"
          role="status"
        >
          {notice}
        </p>
      )}

      {suggestions.length > 0 && (
        <>
          <div className="mx-0 my-4 grid max-h-[680px] gap-[15px] overflow-y-auto">
            {suggestions.map((item) => (
              <article
                key={item.index}
                className="min-w-0 rounded-xl border border-line bg-[rgba(25,38,61,0.66)] p-4 transition-[transform,border-color,box-shadow] duration-[220ms] ease-spring hover:-translate-y-0.5 hover:border-[rgba(139,92,246,0.38)] hover:shadow-[0_12px_28px_rgba(2,6,18,0.34),0_0_22px_rgba(124,92,255,0.1)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 font-bold">
                    <input
                      type="checkbox"
                      checked={selected.includes(item.index)}
                      onChange={(event) =>
                        toggleSelected(
                          item.index,
                          event.target.checked
                        )
                      }
                    />
                    Line {item.index + 1}
                  </label>
                  <span className="text-xs text-muted">
                    {Number(item.start).toFixed(2)}s
                    {" – "}
                    {Number(item.end).toFixed(2)}s
                  </span>
                </div>

                <div className="mx-0 my-[15px] grid grid-cols-2 gap-3 max-[650px]:grid-cols-1">
                  <div className="min-w-0 rounded-[9px] border border-[#364460] bg-[rgba(7,13,25,0.72)] p-3">
                    <strong className="text-xs text-[#c4b5fd]">Chinese</strong>
                    <p className="text-sm leading-[1.8] [overflow-wrap:anywhere]">{item.original}</p>
                  </div>

                  <div className="min-w-0 rounded-[9px] border border-[#364460] bg-[rgba(7,13,25,0.72)] p-3">
                    <strong className="text-xs text-[#c4b5fd]">Current Khmer</strong>
                    <p className="text-sm leading-[1.8] [overflow-wrap:anywhere]">{item.current || "Not translated"}</p>
                  </div>
                </div>

                <label className={GEMINI_FIELD}>
                  Gemini suggestion — editable
                  <textarea
                    className="box-border w-full resize-y rounded-[9px] border border-[#675b96] bg-[rgba(7,13,25,0.72)] p-[13px] text-[15px] leading-[1.8] text-white focus:border-[rgba(125,211,252,0.65)] focus:shadow-[0_0_0_3px_rgba(124,92,255,0.16)]"
                    rows={3}
                    value={item.suggestion}
                    onChange={(event) =>
                      updateSuggestion(
                        item.index,
                        event.target.value
                      )
                    }
                  />
                </label>
              </article>
            ))}
          </div>

          <button
            type="button"
            className={GEMINI_APPLY_BUTTON}
            disabled={busy || selected.length === 0}
            onClick={() => void apply()}
          >
            Apply {selected.length} Selected Translations
          </button>
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          className={GEMINI_PAGE_BUTTON}
          disabled={busy || offset === 0}
          onClick={() => {
            setOffset(Math.max(0, offset - 8));
            setSuggestions([]);
          }}
        >
          Previous 8
        </button>

        <span className="text-xs text-[#bdc8df]">Batch {Math.floor(offset / 8) + 1}</span>

        <button
          type="button"
          className={GEMINI_PAGE_BUTTON}
          disabled={busy}
          onClick={() => {
            setOffset(offset + 8);
            setSuggestions([]);
          }}
        >
          Next 8
        </button>
      </div>
    </section>
  );
}
