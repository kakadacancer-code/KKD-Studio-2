export const PRIMARY_BUTTON =
  "relative isolate inline-flex items-center justify-center gap-2 overflow-hidden rounded-xl border border-[rgba(210,224,255,0.4)] bg-[image:var(--grad-primary)] bg-[length:220%_220%] px-[18px] py-[10px] text-[13px] font-bold tracking-[0.01em] text-white shadow-[var(--glow-primary)] animate-[kkd-gradient-pan_6s_ease_infinite] transition-[transform,box-shadow,filter] duration-[220ms] ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[42%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.5s_ease-in-out_infinite] before:content-[''] disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:scale-[1.015] enabled:hover:brightness-[1.06] enabled:hover:saturate-[1.14] enabled:hover:shadow-[0_14px_34px_rgba(99,102,241,0.52),0_0_28px_rgba(34,211,238,0.32)] enabled:active:translate-y-0 enabled:active:scale-[0.99]";

export const EXPORT_BUTTON =
  "relative isolate inline-flex items-center justify-center gap-2 overflow-hidden rounded-xl border border-[rgba(255,232,190,0.48)] bg-[image:var(--grad-warm)] bg-[length:220%_220%] px-[18px] py-[10px] text-[13px] font-bold tracking-[0.01em] text-white shadow-[var(--glow-warm)] animate-[kkd-gradient-pan_5s_ease_infinite] transition-[transform,box-shadow,filter] duration-[220ms] ease-spring before:pointer-events-none before:absolute before:-top-[30%] before:-bottom-[30%] before:left-0 before:w-[42%] before:bg-[linear-gradient(105deg,transparent,rgba(255,255,255,0.42),transparent)] before:-translate-x-[170%] before:skew-x-[-18deg] before:animate-[kkd-sheen-loop_5.5s_ease-in-out_infinite] before:content-[''] disabled:before:hidden enabled:hover:-translate-y-0.5 enabled:hover:scale-[1.015] enabled:hover:brightness-[1.06] enabled:hover:saturate-[1.14] enabled:hover:shadow-[0_14px_34px_rgba(251,113,133,0.48),0_0_28px_rgba(251,191,36,0.34)] enabled:active:translate-y-0 enabled:active:scale-[0.99]";

export const DELETE_BUTTON =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-[rgba(255,228,230,0.35)] bg-[linear-gradient(115deg,#f43f5e,#be123c_55%,#9f1239)] px-[18px] py-[10px] text-[13px] font-bold tracking-[0.01em] text-white shadow-[0_10px_28px_rgba(244,63,94,0.38)] transition-transform duration-200 ease-spring enabled:hover:-translate-y-0.5";

export const CONNECTION =
  "inline-flex items-center gap-[7px] whitespace-nowrap text-xs text-[#b9c7df] before:size-[7px] before:rounded-full before:bg-warning before:shadow-[0_0_10px_rgba(251,191,36,0.4)] before:animate-[kkd-pulse-dot_2.2s_ease-in-out_infinite] before:content-[''] data-[status=Connected]:before:bg-success data-[status=Connected]:before:shadow-[0_0_10px_rgba(52,211,153,0.45)] data-[status=Offline]:before:bg-danger data-[status=Offline]:before:shadow-[0_0_10px_rgba(251,113,133,0.45)]";

export const NOTICE =
  "rounded-xl border border-[rgba(139,92,246,0.45)] border-l-4 border-l-accent-2 bg-[linear-gradient(105deg,rgba(139,92,246,0.22),rgba(34,211,238,0.12))] px-4 py-3 text-[13px] text-text-soft shadow-[0_8px_24px_rgba(2,6,18,0.25)] animate-[kkd-rise_0.32s_var(--ease-spring)]";

export const WORKSPACE_MESSAGE =
  "rounded-[11px] border border-[rgba(125,211,252,0.4)] bg-[linear-gradient(105deg,rgba(30,58,112,0.7),rgba(124,92,255,0.18),rgba(34,211,238,0.1))] px-3.5 py-2.5 text-[13px] text-[#d7e3ff] shadow-[0_8px_22px_rgba(2,6,18,0.25)] animate-[kkd-rise_0.3s_var(--ease-spring)]";

export const SUBTITLE_ACTION =
  "inline-flex items-center gap-[7px] rounded-[10px] border border-line-strong bg-[rgba(255,255,255,0.045)] px-3 py-[9px] text-xs font-medium text-text no-underline transition-[background,border-color,color,transform,box-shadow] duration-[180ms] hover:border-[rgba(124,92,255,0.42)] hover:bg-[rgba(124,92,255,0.14)] hover:text-white";

export const HINT = "text-xs leading-[1.65] text-muted";

export const CARD_PANEL =
  "rounded-[18px] border border-line bg-[rgba(15,24,42,0.74)] p-5 shadow-[var(--shadow-sm)]";
