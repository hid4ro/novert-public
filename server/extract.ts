import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { parseHTML } from 'linkedom';

/** A reason that is safe and useful to show to the reader as is. */
export class PageError extends Error {
  name = 'PageError';
}

// Allow long novels to be extracted for local formatting.
const MAX_CHARS = 300_000;

const excluded = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) excluded.addSubnet(network, bits);

const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const excludedIPv6 = new BlockList();
for (const [network, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  excludedIPv6.addSubnet(network, bits, 'ipv6');
}

function publicAddress(address: string, family: number) {
  return family === 4 ? !excluded.check(address) :
    family === 6 && globalIPv6.check(address, 'ipv6') && !excludedIPv6.check(address, 'ipv6');
}

export function publicWebUrl(input: string) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
    (!url.hostname.includes('.') && !url.hostname.startsWith('[')) || /(?:^|\.)(localhost|local|internal|test|invalid|example)\.?$/i.test(url.hostname)) {
    throw new PageError('公開されている HTTP または HTTPS の URL を入力してください。');
  }
  return url;
}

async function download(url: URL, signal: AbortSignal, redirects = 0): Promise<{ body: Buffer; url: URL; charset?: string; type: string }> {
  signal.throwIfAborted();
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  const addresses = family ? [{ address: host, family }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some(item => !publicAddress(item.address, item.family))) {
    throw new PageError('この URL は取得できません。');
  }
  const destination = addresses.find(item => item.family === 4) ?? addresses[0];
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(url, {
      signal,
      family: destination.family,
      agent: false,
      lookup: (_host, _options, callback) => callback(null, destination.address, destination.family),
      headers: {
        Accept: 'text/html, application/xhtml+xml, text/plain',
        'Accept-Encoding': 'identity',
        'Accept-Language': 'ja,en;q=0.8',
        // Some sites refuse requests that carry no browser-like User-Agent.
        'User-Agent': 'Mozilla/5.0 (compatible; Novert/1.0; +https://novert.vercel.app)',
      },
    }, (res) => {
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects < 4) {
        res.destroy();
        try {
          resolve(download(publicWebUrl(new URL(res.headers.location, url).href), signal, redirects + 1));
        } catch (error) {
          reject(error);
        }
        return;
      }
      const type = res.headers['content-type'] ?? '';
      const limit = 2 * 1024 * 1024;
      if ([401, 403, 429, 503].includes(status)) {
        res.destroy();
        reject(new PageError('このサイトは自動での取得を受け付けていません。本文をコピーして「テキスト」に貼り付けてください。'));
        return;
      }
      if (status !== 200 || !/^(text\/(html|plain)|application\/xhtml\+xml)(?:;|$)/i.test(type) ||
        Number(res.headers['content-length']) > limit ||
        (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
        res.destroy();
        reject(new PageError('このページは取得できないか、サイズの上限を超えています。'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) {
          res.destroy(new PageError('ページのサイズが上限を超えています。'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => resolve({ body: Buffer.concat(chunks), url, type, charset: type.match(/charset=["']?([\w-]+)/i)?.[1] }));
    });
    req.on('error', reject);
    req.end();
  });
}

// linkedom, unlike a browser, needs a whole document: wrap fragments and plain text.
function asDocument(source: string, type: string) {
  if (/^text\/plain/i.test(type)) {
    const escaped = source.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<!doctype html><html><head><title></title></head><body><pre>${escaped}</pre></body></html>`;
  }
  if (/<html[\s>]/i.test(source) && /<body[\s>]/i.test(source)) return source;
  const title = source.match(/<title[^>]*>[\s\S]*?<\/title>/i)?.[0] ?? '';
  const content = source.replace(/<!doctype[^>]*>/i, '').replace(/<\/?(html|head|body)[^>]*>/gi, '').replace(/<title[^>]*>[\s\S]*?<\/title>/i, '');
  return `<!doctype html><html><head>${title}</head><body>${content}</body></html>`;
}

export async function extractPage(input: string) {
  const signal = AbortSignal.timeout(12000);
  const { body, url, charset, type } = await new Promise<Awaited<ReturnType<typeof download>>>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    download(publicWebUrl(input), signal).then(resolve, reject);
  });
  const encoding = charset ?? body.subarray(0, 1024).toString('ascii').match(/charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8';
  let html: string;
  try {
    html = new TextDecoder(encoding).decode(body);
  } catch {
    html = body.toString('utf8');
  }
  // linkedom keeps this function light enough for Vercel; jsdom reads files at load time there.
  const { document } = parseHTML(asDocument(html, type));
  {
    document.querySelectorAll('script, style, svg, nav, header, iframe, noscript, aside, form').forEach(node => node.remove());
    const main = document.querySelector('article') ?? document.querySelector('main, [role="main"]') ?? document.body;
    if (main === document.body) main.querySelectorAll('footer').forEach(node => node.remove());
    main.querySelectorAll('ruby').forEach(ruby => {
      const reading = ruby.querySelector('rt')?.textContent;
      ruby.querySelectorAll('rt, rp').forEach(node => node.remove());
      if (reading && ruby.textContent) ruby.replaceWith(document.createTextNode(`|${ruby.textContent}《${reading}》`));
    });
    for (const [selector, delimiter] of [['b, strong', '**'], ['s, del', '~~'], ['em, i', '*']]) {
      main.querySelectorAll(selector).forEach(node => {
        node.before(delimiter);
        node.after(delimiter);
      });
    }
    main.querySelectorAll('img').forEach(img => {
      const source = img.getAttribute('src');
      try {
        const image = new URL(source || '', url);
        if (source && ['http:', 'https:'].includes(image.protocol)) {
          img.replaceWith(document.createTextNode(`\n![画像](${image.href.replaceAll(')', '%29')})\n`));
          return;
        }
      } catch { /* Ignore malformed image URLs. */ }
      img.remove();
    });
    main.querySelectorAll('br, p, div, li, section, h1, h2, h3, h4, blockquote, footer').forEach(node => {
      node.before('\n');
      if (node.tagName !== 'BR') node.after('\n');
      if (/^H[1-4]$/.test(node.tagName)) node.prepend('#'.repeat(Number(node.tagName[1])) + ' ');
    });
    const content = (main.textContent ?? '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
    if (!content) throw new PageError('本文が見つかりませんでした。');
    if (content.length > MAX_CHARS) throw new PageError('本文が長すぎます（30万文字まで）。章ごとのページを開いてください。');
    return { title: (document.title ?? '').trim() || '無題', content };
  }
}
