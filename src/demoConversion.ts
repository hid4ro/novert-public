import { demoSample } from './demoBooks';

export async function runDemoConversion() {
  const source = demoSample.content.replace(/^# /gm, '').replace(/^　/gm, '');
  const plain = (value: string) => value.replace(/^# /gm, '').replace(/^　/gm, '')
    .replace(/\|([^\s|《》]+)《[^》]+》/gu, '$1').trimEnd();
  try {
    const response = await fetch(new URL('/api/ai', import.meta.env.VITE_PORTFOLIO_URL || 'https://hiromu-works.vercel.app'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'p10-format', input: { sample: demoSample.id } }),
      signal: AbortSignal.timeout(12_000),
    });
    if (response.ok) {
      const payload = await response.json();
      const markdown = payload.json?.markdown;
      const ruby = [...source.matchAll(/\|[^\s|《》]+《[^》]+》/gu)];
      if (payload.mode === 'ai' && typeof markdown === 'string' && markdown.length <= 7000 &&
        plain(markdown) === plain(source) && ruby.every(([mark]) => markdown.includes(mark))) return markdown;
    }
  } catch { /* The included example is available without a connection. */ }
  return demoSample.content;
}
