import { useState } from "react";
import type { ReactNode } from "react";

const PAGE_SIZE = 30;

type Props<T> = {
  rows: T[];
  label: string;
  children: (rows: T[], offset: number) => ReactNode;
};

export default function DialoguePages<T>({ rows, label, children }: Props<T>) {
  const [requestedPage, setPage] = useState(0);
  const pages = Math.ceil(rows.length / PAGE_SIZE);
  const page = Math.min(requestedPage, Math.max(0, pages - 1));
  const offset = page * PAGE_SIZE;

  return <>
    {pages > 1 && (
      <nav className="mx-0 my-3 flex flex-wrap items-center gap-2" aria-label={label}>
        <button
          className="rounded-lg border border-line-strong bg-panel-2 px-2.5 py-[7px] text-[#eee8fa]"
          disabled={page === 0}
          onClick={() => setPage(page - 1)}
        >
          Previous
        </button>
        <select
          className="rounded-lg border border-line-strong bg-panel-2 px-2.5 py-[7px] text-[#eee8fa]"
          aria-label={label + " line range"}
          value={page}
          onChange={event => setPage(Number(event.target.value))}
        >
          {Array.from({ length: pages }, (_, index) => (
            <option key={index} value={index}>
              Lines {index * PAGE_SIZE + 1}–{Math.min((index + 1) * PAGE_SIZE, rows.length)}
            </option>
          ))}
        </select>
        <button
          className="rounded-lg border border-line-strong bg-panel-2 px-2.5 py-[7px] text-[#eee8fa]"
          disabled={page + 1 >= pages}
          onClick={() => setPage(page + 1)}
        >
          Next
        </button>
      </nav>
    )}
    {children(rows.slice(offset, offset + PAGE_SIZE), offset)}
  </>;
}
