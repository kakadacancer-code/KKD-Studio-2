type Timed = { start: number | string; end: number | string };

export function indexSubtitles<T extends Timed>(segments: T[]) {
  const ordered = [...segments].sort((a, b) => Number(a.start) - Number(b.start));
  // A long cue can span several shorter ones. Prefix maxima stay ordered even then.
  let lastEnd = -Infinity;
  const ends = ordered.map(cue => {
    const end = Number(cue.end);
    if (!Number.isNaN(end)) lastEnd = Math.max(lastEnd, end);
    return lastEnd;
  });
  return { ordered, ends };
}

export function firstEndingAfter(ends: number[], time: number, includeBoundary: boolean) {
  let low = 0;
  let high = ends.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (ends[mid] > time || (includeBoundary && ends[mid] === time)) high = mid;
    else low = mid + 1;
  }
  return low;
}
