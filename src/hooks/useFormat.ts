import { useRef } from 'react';
import { formatLocally, processFormattedContent, pastedTitle } from '../formatText';
import { isDemo } from '../mode';
import { hasOldFootnote } from '../oldFootnote';
import type { useNovelStore } from './useNovelStore';

export const consentText = '貼った文章や、URL で読み込んだページの本文を Cloudflare Workers AI に送ります。Cloudflare は送った内容を保存せず、AI の学習にも使いません。';

// A crashed function answers with an HTML page, so never show its parse error to the reader.
async function readJson(response: Response) {
  try { return await response.json(); } catch { return {}; }
}

const urlError = 'ページを取得できませんでした。接続を確認するか、本文を貼り付けてください。';
const aiError = 'AI の整形結果を使えなかったので、端末で整形しました。';
const aiUnavailable = 'このサイトでは AI の準備がまだできていません。端末で整形しました。';
const aiTooLong = '8,000文字を超えるため、AI を使わず端末で整形しました。';
const aiOffline = 'AI 整形はオフラインでは使えません。端末で整形しました。';
const oldFootnoteMessage = '古い形の注（※1 など）がある文章は、端末内で整形しました。';

function aiFallbackMessage(reason: unknown, status: number) {
  if (status === 413) return aiTooLong;
  switch (reason) {
    case 'local': return oldFootnoteMessage;
    case 'no-key': return aiUnavailable;
    case 'quota': return '今日の無料の AI 枠を使い切りました。朝9時にまた使えます。端末で整形しました。';
    case 'busy': return 'AI が混み合っていました。端末で整形しました。';
    default: return aiError;
  }
}

export async function extractUrl(url: string, signal?: AbortSignal) {
  if (!navigator.onLine) throw new Error('URL の取得はオフラインでは使えません。');
  try {
    const response = await fetch('./api/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal,
    });
    const result = await readJson(response);
    if (response.ok && typeof result.content === 'string') {
      return { title: typeof result.title === 'string' ? result.title : pastedTitle(result.content), content: result.content };
    }
  } catch {
    signal?.throwIfAborted();
  }
  throw new Error(urlError);
}

export function useFormat(
  store: ReturnType<typeof useNovelStore>,
  accountSignal: AbortSignal,
  allowAI: (signal: AbortSignal) => Promise<boolean>,
) {
  const request = useRef<AbortController | null>(null);

  async function convert(text: string, title?: string, url = '') {
    if (accountSignal.aborted) return null;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const cancel = () => controller.abort();
    accountSignal.addEventListener('abort', cancel, { once: true });
    store.setIsLoading(true);
    store.setLoadingMessage(url ? 'ページを取得中…' : '本文を整形中…');
    try {
      let source;
      if (url) {
        try {
          source = await extractUrl(url, signal);
        } catch (error) {
          if (!signal.aborted) store.setToastMessage(error instanceof Error ? error.message : urlError);
          return null;
        }
      } else {
        source = { content: text, title: title ?? pastedTitle(text) };
      }
      signal.throwIfAborted();
      if (!source.content.trim()) {
        store.setToastMessage('本文を入力してください。');
        return null;
      }
      if (!isDemo && hasOldFootnote(source.content)) {
        store.setToastMessage(oldFootnoteMessage);
      } else if (!isDemo && source.content.length > 8_000) {
        store.setToastMessage(aiTooLong);
      } else if (!isDemo && !navigator.onLine) {
        store.setToastMessage(aiOffline);
      } else if (!isDemo && await allowAI(signal)) {
        signal.throwIfAborted();
        try {
          const status = await fetch('./api/ai-status', { signal, cache: 'no-store' });
          const availability = await readJson(status);
          signal.throwIfAborted();
          if (!navigator.onLine) {
            store.setToastMessage(aiOffline);
          } else if (status.ok && availability?.personal === true) {
            store.setLoadingMessage('AI で整形中…');
            const response = await fetch('./api/format', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text: source.content, title: source.title }),
              signal,
            });
            const result = await readJson(response);
            signal.throwIfAborted();
            if (response.ok && typeof result?.content === 'string') {
              return { title: typeof result.title === 'string' ? result.title : source.title, content: processFormattedContent(result.content) };
            }
            store.setToastMessage(aiFallbackMessage(result?.reason, response.status));
          } else {
            store.setToastMessage(status.ok && availability?.personal === false ? aiUnavailable : aiError);
          }
        } catch {
          signal.throwIfAborted();
          store.setToastMessage(navigator.onLine ? aiError : aiOffline);
        }
      }
      signal.throwIfAborted();
      return { title: source.title, content: formatLocally(source.content) };
    } catch {
      if (!signal.aborted) store.setToastMessage('整形できませんでした。');
      return null;
    } finally {
      accountSignal.removeEventListener('abort', cancel);
      if (request.current === controller) {
        request.current = null;
        store.setIsLoading(false);
      }
    }
  }

  async function handleFormat() {
    // A single URL pasted into the text box means the reader wants that page.
    const pasted = store.inputText.trim();
    const sourceUrl = store.inputMode === 'url' ? store.urlInput : /^https?:\/\/\S+$/.test(pasted) ? pasted : '';
    const output = await convert(store.inputText, undefined, sourceUrl);
    if (!output) return;
    store.setFormattedText(output.content);
    store.setOutputUrl(sourceUrl);
    store.setCurrentTitle(output.title);
    store.setCurrentNovelId(null);
    store.setBookmarkProgress(null);
    store.setScrollProgress(0);
    store.setOutputReadingProgress(0);
  }

  return { handleFormat, convert, cancelFormat: () => request.current?.abort() };
}
