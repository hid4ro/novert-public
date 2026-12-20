import type { Request, Response } from 'express';
import { hasOldFootnote } from '../src/oldFootnote.js';
import { formatRules } from './formatRules.js';
import { hasWorkersAiCredentials, runWorkersAi, WorkersAiError } from './workers-ai.js';


// Keep the free key for this site: same-origin requests only, with a small hourly budget.
const hour = 60 * 60 * 1000;
const recent: { ip: string; time: number }[] = [];
export function guard(req: Request, res: Response, perIp = 20, all = 300, reasonOnly = false) {
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host.toLowerCase() === host; } catch { ok = false; }
    if (!ok) { res.status(403).json(reasonOnly ? { reason: 'refused' } : { error: 'このサイトからのみ使えます。' }); return false; }
  }
  const now = Date.now();
  while (recent.length && now - recent[0].time > hour) recent.shift();
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  if (recent.length >= all || recent.filter(entry => entry.ip === ip).length >= perIp) {
    res.status(429).json(reasonOnly ? { reason: 'busy' } : { error: '混み合っています。時間をおいてもう一度お試しください。' });
    return false;
  }
  recent.push({ ip, time: now });
  return true;
}

export async function extract(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  if (!guard(req, res, 40, 600)) return;
  if (typeof req.body?.url !== 'string' || req.body.url.length > 2048) {
    return res.status(400).json({ error: 'URL を確認してください。' });
  }
  try {
    const { extractPage } = await import('./extract.js');
    return res.json(await extractPage(req.body.url));
  } catch (error) {
    // Leave the reason in the function log so a failing site can be diagnosed.
    console.error('extract failed', URL.canParse(req.body.url) ? new URL(req.body.url).hostname : 'bad url', error instanceof Error ? error.message : error);
    const shown = error instanceof Error && error.name === 'PageError' ? error.message : 'ページの本文を取得できませんでした。URL を確認するか、本文を貼り付けてください。';
    return res.status(422).json({ error: shown });
  }
}

const ruby = /\|([^\s|《》]+)《[^》]+》/gu;

// The rules change spacing, punctuation and full-width forms, and may add ruby
// and headings. The words themselves must stay: compare only the
// letters and digits, with ruby reduced to its base text.
function unformatted(text: string) {
  return text.normalize('NFKC').replace(ruby, '$1').replace(/[^\p{L}\p{N}]/gu, '');
}

// Marks that carry meaning in the reader: strike-through, emphasis, footnote
// references and definitions, images, links, HTML, inline code, and the line
// prefixes for headings, quotes and lists. The rules never remove or move one,
// so each mark in the input must still be in the output at the same place.
const meaningful = /~~|\*+|\[\^[^\]\n]+\](?::)?|!?\[[^\]\n]*\]\([^)\n]*\)|<\/?[a-z][^>\n]*>|`[^`\n]+`|^(?:#{1,6} |> |[-+] |\d+\. )/gimu;

// Each mark, keyed by where it sits in the text: the number of letters and
// digits before it. "~~昨日~~今日" and "昨日~~今日~~" have the same marks and
// letters, but strike through different words, so their keys differ.
function placedMarks(text: string) {
  const counts = new Map<string, number>();
  for (const match of text.matchAll(meaningful)) {
    const key = unformatted(text.slice(0, match.index)).length + ':' + match[0];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

// Keep existing marks in place. The AI may only add heading prefixes.
function sameMarks(source: string, output: string) {
  const before = placedMarks(source);
  const after = placedMarks(output);
  for (const [mark, count] of before) if ((after.get(mark) ?? 0) < count) return false;
  for (const [key, count] of after) {
    const mark = key.slice(key.indexOf(':') + 1);
    if (count > (before.get(key) ?? 0) && !/^#{1,6} $/.test(mark)) return false;
  }
  return true;
}

// Where the text breaks into lines, counted in letters and digits from the
// start, with the number of blank lines there. The rules may add breaks and
// blank lines (around headings, between long paragraphs), never remove them.
function breaks(text: string) {
  const at = new Map<number, number>();
  const lines = text.split('\n');
  let letters = 0;
  lines.forEach((line, index) => {
    letters += unformatted(line).length;
    if (index === lines.length - 1 || letters === 0) return;
    const blank = !lines[index + 1].replace(/[\s\u3000]/gu, '') ? 1 : 0;
    at.set(letters, (at.get(letters) ?? 0) + blank);
  });
  at.delete(letters);
  return at;
}

function validFormat(source: string, output: string) {
  if (unformatted(source) !== unformatted(output)) return false;
  const marks = new Map<string, number>();
  for (const [mark] of output.matchAll(ruby)) marks.set(mark, (marks.get(mark) ?? 0) + 1);
  for (const [mark] of source.matchAll(ruby)) {
    const count = marks.get(mark) ?? 0;
    if (!count) return false;
    marks.set(mark, count - 1);
  }
  if (!sameMarks(source, output)) return false;
  const kept = breaks(output);
  for (const [offset, blanks] of breaks(source)) {
    const found = kept.get(offset);
    if (found === undefined || found < blanks) return false;
  }
  return true;
}

export function aiStatus(_req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  return res.json({ personal: hasWorkersAiCredentials() });
}

export async function format(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  if (!req.is('application/json')) return res.status(415).json({ reason: 'refused' });
  const { text, title } = req.body ?? {};
  if (typeof text !== 'string') return res.status(400).json({ reason: 'refused' });
  if (text.length > 8_000) return res.status(413).json({ reason: 'refused' });
  if (!text.trim()) return res.status(400).json({ reason: 'refused' });
  if (!guard(req, res, 20, 300, true)) return;
  if (hasOldFootnote(text)) return res.status(422).json({ reason: 'local' });

  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const content = await runWorkersAi([
      { role: 'system', content: formatRules + '\n本文だけを返してください。' },
      { role: 'user', content: text },
    ], { maxTokens: Math.min(12_000, text.length * 2 + 500), signal: controller.signal });
    if (!validFormat(text, content)) return res.status(502).json({ reason: 'changed' });
    return res.json({ title: typeof title === 'string' && title ? title : '無題', content });
  } catch (error) {
    const reason = error instanceof WorkersAiError ? error.reason : 'failed';
    const status = { 'no-key': 503, quota: 429, busy: 503, refused: 502, failed: 502 };
    return res.status(status[reason]).json({ reason });
  } finally {
    res.off('close', abort);
  }
}
