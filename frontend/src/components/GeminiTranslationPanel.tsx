import { useState } from "react";
import type { SubtitleSegment } from "./SubtitleEditor";
import "./GeminiTranslationPanel.css";

const API = import.meta.env.DEV ? "http://localhost:8000" : "";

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
    <section className="kkd-gemini-panel">
      <div className="kkd-gemini-head">
        <div>
          <h3>✦ Gemini AI · Natural Khmer Translation</h3>
          <p>
            Improve Chinese dialogue into clear spoken Khmer.
            Original voice timing stays unchanged.
          </p>
        </div>
        {model && <small>{model}</small>}
      </div>

      <div className="kkd-gemini-controls">
        <label>
          Chinese language
          <select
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

        <label>
          Translation mode
          <select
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
          type="button"
          disabled={busy}
          onClick={() => void preview()}
        >
          {busy ? "Working..." : "✦ Translate with Gemini"}
        </button>
      </div>

      <p className="kkd-gemini-hint">
        Save subtitle edits before using Gemini. Suggestions
        are not saved until you approve them.
      </p>

      {notice && (
        <p className="kkd-gemini-notice" role="status">
          {notice}
        </p>
      )}

      {suggestions.length > 0 && (
        <>
          <div className="kkd-gemini-results">
            {suggestions.map((item) => (
              <article
                key={item.index}
                className="kkd-gemini-result"
              >
                <div className="kkd-gemini-line-head">
                  <label>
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
                  <span>
                    {Number(item.start).toFixed(2)}s
                    {" – "}
                    {Number(item.end).toFixed(2)}s
                  </span>
                </div>

                <div className="kkd-gemini-compare">
                  <div>
                    <strong>Chinese</strong>
                    <p>{item.original}</p>
                  </div>

                  <div>
                    <strong>Current Khmer</strong>
                    <p>{item.current || "Not translated"}</p>
                  </div>
                </div>

                <label className="kkd-gemini-edit">
                  Gemini suggestion — editable
                  <textarea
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
            className="kkd-gemini-apply"
            disabled={busy || selected.length === 0}
            onClick={() => void apply()}
          >
            Apply {selected.length} Selected Translations
          </button>
        </>
      )}

      <div className="kkd-gemini-pagination">
        <button
          type="button"
          disabled={busy || offset === 0}
          onClick={() => {
            setOffset(Math.max(0, offset - 8));
            setSuggestions([]);
          }}
        >
          Previous 8
        </button>

        <span>Batch {Math.floor(offset / 8) + 1}</span>

        <button
          type="button"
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
