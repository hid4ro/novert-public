const fullWidth = (text: string) => text.replace(/[!-~]/g, character =>
  String.fromCharCode(character.charCodeAt(0) + 0xFEE0),
);

// Keep structural Markdown, ruby notation, image URLs and HTML markup intact.
const markup = /^(?:#{1,6} |[-*+] |\d+\. |> |[ \t]*\[\^[^\]\n]+\]:[^\n]*)|!?\[[^\]\n]*\]\([^\n]*?\)|\[\^[^\]\n]+\]|https?:\/\/[^\s<]+|<\/?[a-z][^>\n]*>|\|[^\s|《》]+《[^》\n]+》|`[^`\n]+`|\*{1,3}|_{1,3}|~~/gim;

export function processFormattedContent(content: string) {
  const normalized = content.replace(/[！!][［\[]([^］\]]*)[］\]][（(]([^）)]+)[）)]/g, (_match, alt, url: string) =>
    `![${alt}](${url.replace(/[！-～]/g, character => String.fromCharCode(character.charCodeAt(0) - 0xFEE0))})`,
  );
  let output = '';
  let end = 0;
  for (const match of normalized.matchAll(markup)) {
    output += fullWidth(normalized.slice(end, match.index)) + match[0];
    end = match.index + match[0].length;
  }
  return output + fullWidth(normalized.slice(end));
}

const chapter = /^第[一二三四五六七八九十百千万〇零0-9０-９]+[章話]/u;
const htmlBlocks = /<\/?(?:p|div|br|h[1-6]|img|article|section)\b/i;

export function pastedTitle(text: string) {
  const source = htmlBlocks.test(text) ? htmlToText(text) : text;
  const lines = source.split(/\r\n?|\n/).map(line => line.trim());
  const heading = lines.find(line => /^#{1,6}\s+\S/u.test(line) || chapter.test(line));
  return heading?.replace(/^#{1,6}\s+|\s+#+$/g, '')
    || lines.find(line => line && [...line].length <= 30)
    || '無題';
}

export function formatLocally(text: string) {
  const source = htmlBlocks.test(text) ? htmlToText(text) : text;
  let inFootnote = false;
  return processFormattedContent(source.replace(/\r\n?/g, '\n')).split('\n').map(line => {
    const trimmed = line.trim();
    if (/^\[\^[^\]]+\]:/u.test(trimmed)) {
      inFootnote = true;
      return trimmed;
    }
    if (inFootnote && (!trimmed || /^(?: {4}|\t)/.test(line))) return trimmed ? line : '';
    inFootnote = false;
    if (!trimmed) return '　';
    if (/^(?:#|!\[|\[\^|[-*+] |\d+\. |> |<img\b)/iu.test(trimmed)) return trimmed;
    if (chapter.test(trimmed)) return '# ' + trimmed;
    const formatted = trimmed.replace(/…/g, '・・・').replace(/([！？])\s*(?=[^\s」』）！？])/g, '$1　');
    return /^[「『（]/u.test(formatted) ? formatted : '　' + formatted;
  }).join('\n');
}

function htmlToText(source: string) {
  const template = document.createElement('template');
  template.innerHTML = source;
  template.content.querySelectorAll('script, style, iframe, form').forEach(element => element.remove());
  template.content.querySelectorAll('img').forEach(img => {
    const url = img.getAttribute('src') ?? '';
    img.replaceWith(document.createTextNode(/^https?:\/\//i.test(url) ? `\n![画像](${url.replaceAll(')', '%29')})\n` : ''));
  });
  template.content.querySelectorAll('ruby').forEach(ruby => {
    const reading = ruby.querySelector('rt')?.textContent;
    ruby.querySelectorAll('rt, rp').forEach(element => element.remove());
    if (reading && ruby.textContent) ruby.replaceWith(document.createTextNode(`|${ruby.textContent}《${reading}》`));
  });
  for (const [selector, delimiter] of [['b, strong', '**'], ['s, del', '~~'], ['em, i', '*']]) {
    template.content.querySelectorAll(selector).forEach(element => {
      element.before(delimiter);
      element.after(delimiter);
    });
  }
  template.content.querySelectorAll('p, div, br, h1, h2, h3, h4, li').forEach(element => {
    element.after('\n');
    if (/^H[1-4]$/.test(element.tagName)) element.prepend('#'.repeat(Number(element.tagName[1])) + ' ');
  });
  return template.content.textContent ?? '';
}
