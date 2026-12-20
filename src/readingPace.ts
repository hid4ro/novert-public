// "章末まであと約N分": everything here runs in the browser and is stored only on this device.

export interface PaceRecord { date: string; chars: number; ms: number }
export interface PaceSample { time: number; progress: number; text: string }

const MIN_GAP = 1_000; // Faster moves are seeks or flicks, not reading.
const MAX_GAP = 5 * 60_000; // Longer pauses mean the reader stepped away.
const MAX_CHARS_PER_MINUTE = 3_000;

/** Characters a reader actually reads: ruby readings, markup and whitespace are left out. */
export function readableLength(text: string) {
  return text
    .replace(/^\[\^[^\]]+\]:.*$/gm, '')
    .replace(/\[\^[^\]]+\]/g, '')
    .replace(/[|｜]([^\s|《》<>]+)《[^》<>\n]+》/g, '$1')
    .replace(/<rt>[\s\S]*?<\/rt>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>~\s]/g, '')
    .length;
}

/** Chapter ends in readable characters. Headings start chapters; text without headings is one chapter. */
let cached = { text: '', ends: [] as number[] };
export function chapterEnds(text: string) {
  if (cached.text !== text) cached = { text, ends: countChapters(text) };
  return cached.ends;
}

function countChapters(text: string) {
  const ends: number[] = [];
  let total = 0;
  let chapter = '';
  for (const line of text.split('\n')) {
    if (/^#{1,6}\s/.test(line) && readableLength(chapter) > 0) {
      total += readableLength(chapter);
      ends.push(total);
      chapter = '';
    }
    chapter += line + '\n';
  }
  total += readableLength(chapter);
  if (total > 0) ends.push(total);
  return ends;
}

export function minutesToChapterEnd(text: string, progress: number, charsPerMinute: number | null) {
  if (!charsPerMinute || charsPerMinute <= 0) return null;
  const ends = chapterEnds(text);
  const total = ends.at(-1) ?? 0;
  const position = Math.min(100, Math.max(0, progress)) / 100 * total;
  const end = ends.find(value => value > position + 0.5);
  if (end === undefined) return null;
  return Math.max(1, Math.ceil((end - position) / charsPerMinute));
}

export function today(now: number) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function paceToday(record: PaceRecord | null, now: number) {
  if (!record || record.date !== today(now) || record.chars <= 0 || record.ms <= 0) return null;
  return record.chars / (record.ms / 60_000);
}

/**
 * Adds a forward move to today's record and returns the sample to measure the next move from.
 * Smooth page turns fire many scroll events, so moves shorter than a second keep the earlier sample.
 * Backward moves, jumps, long pauses and another text only restart the measurement.
 */
export function addMove(record: PaceRecord | null, sample: PaceSample | null, next: PaceSample) {
  const date = today(next.time);
  const base = record?.date === date ? record : null;
  if (!sample || sample.text !== next.text || today(sample.time) !== date) return { record: base, sample: next };
  const gap = next.time - sample.time;
  const chars = (next.progress - sample.progress) / 100 * (chapterEnds(next.text).at(-1) ?? 0);
  if (!(chars > 0) || gap > MAX_GAP) return { record: base, sample: next };
  if (gap < MIN_GAP) return { record: base, sample };
  if (chars / (gap / 60_000) > MAX_CHARS_PER_MINUTE) return { record: base, sample: next };
  return { record: { date, chars: (base?.chars ?? 0) + chars, ms: (base?.ms ?? 0) + gap }, sample: next };
}

export function parsePace(value: string | null): PaceRecord | null {
  try {
    const record = JSON.parse(value ?? 'null');
    return record && typeof record.date === 'string' && Number.isFinite(record.chars) && Number.isFinite(record.ms)
      ? record : null;
  } catch {
    return null;
  }
}
