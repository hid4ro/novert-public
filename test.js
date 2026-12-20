import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { aiStatus, extract, format } from './server/routes.ts';
import { formatRules } from './server/formatRules.ts';
import { formatLocally, pastedTitle } from './src/formatText.ts';
import { createBackStack } from './src/hooks/useBackNavigation.ts';
import { addMove, chapterEnds, minutesToChapterEnd, paceToday, readableLength } from './src/readingPace.ts';

const html = await readFile('dist/index.html', 'utf8');
const bundle = await readFile('dist/' + html.match(/src="\.\/([^"]+\.js)"/)[1], 'utf8');

async function waitFor(window, selector) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const element = window.document.querySelector(selector);
    if (element) return element;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail('Element unavailable: ' + selector);
}

async function click(window, text) {
  const button = [...window.document.querySelectorAll('button')].find(element => element.textContent.trim() === text);
  assert.ok(button, 'Button unavailable: ' + text);
  button.click();
  await new Promise(resolve => setTimeout(resolve, 35));
}

function launch(url, setup = () => {}, script = bundle) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.ResizeObserver = class { observe() {} disconnect() {} };
  Object.defineProperties(window.HTMLDivElement.prototype, {
    scrollWidth: { configurable: true, get() { return this.matches('.reader-pages') ? 500 : 0; } },
    clientWidth: { configurable: true, get() { return this.matches('.reader-pages') ? 100 : 0; } },
  });
  window.HTMLElement.prototype.scrollBy = function ({ left }) {
    this.scrollLeft = Math.max(this.clientWidth - this.scrollWidth, Math.min(0, this.scrollLeft + left));
    this.dispatchEvent(new window.Event('scroll'));
  };
  window.fetch = () => Promise.reject(new Error('No network expected'));
  setup(window);
  window.eval(script);
  return dom;
}

test('cloud save skips signed-out users and upserts the signed-in user’s novel', async t => {
  const dom = new JSDOM('', { url: 'https://novert.example/' });
  try {
    for (const name of ['location', 'sessionStorage', 'window']) {
      globalThis[name] = dom.window[name];
    }
    const { saveCloudNovel, supabase } = await import('./src/cloud.ts');
    assert.equal(supabase, null);
    const upsert = t.mock.fn(async () => ({ error: null }));
    const from = t.mock.fn(() => ({ upsert }));
    const client = { from };
    const novel = {
      id: 'book-1', title: '見本', content: '本文', url: '', createdAt: 1, bookmarkProgress: 0.25,
    };
    assert.equal(await saveCloudNovel(null, novel, client), null);
    assert.equal(from.mock.callCount(), 0);
    await saveCloudNovel('test-user', novel, client);
    assert.deepEqual(from.mock.calls.map(call => call.arguments), [['novert_novels']]);
    assert.equal(upsert.mock.callCount(), 1);
    const [{ updated_at, ...row }, options] = upsert.mock.calls[0].arguments;
    assert.equal(new Date(updated_at).toISOString(), updated_at);
    assert.deepEqual(row, { id: novel.id, user_id: 'test-user', data: novel, bookmark_progress: 0.25 });
    assert.deepEqual(options, { onConflict: 'user_id,id' });
  } finally {
    dom.window.close();
    for (const name of ['location', 'sessionStorage', 'window']) delete globalThis[name];
  }
});

test('account switches isolate the shelf and bookmarks, and guest import requires a click', async () => {
  const { outputFiles: [app] } = await build({
    entryPoints: ['src/main.tsx'],
    bundle: true,
    write: false,
    outdir: 'dist',
    loader: { '.css': 'empty' },
    define: {
      'process.env.NODE_ENV': '"production"',
      __APP_COMMIT__: '"test"',
      'import.meta.env': '{ "VITE_SUPABASE_URL": "https://mock.invalid", "VITE_SUPABASE_ANON_KEY": "mock" }',
    },
    plugins: [{
      name: 'mock-supabase',
      setup(builder) {
        builder.onResolve({ filter: /^@supabase\/supabase-js$/ }, () => ({ path: 'supabase', namespace: 'mock' }));
        builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: 'export const createClient = () => window.mockSupabase;',
        }));
      },
    }],
  });
  const novels = 'novert_novels';
  const bookmarks = 'novert_url_bookmarks';
  const guest = { id: 'guest-book', title: 'ゲストの本', content: 'ゲストの本文', url: '', createdAt: 1, bookmarkProgress: 12 };
  const accountA = { ...guest, id: 'a-book', title: 'A の本', content: 'A の本文', bookmarkProgress: null };
  const guestBookmark = { id: 'guest-url', title: 'ゲストの URL', url: 'https://example.invalid/guest', createdAt: 2 };
  const accountABookmark = { ...guestBookmark, id: 'a-url', title: 'A の URL' };
  const rows = {
    [novels]: [{ id: accountA.id, user_id: 'A', data: accountA, bookmark_progress: null }],
    [bookmarks]: [{ id: accountABookmark.id, user_id: 'A', data: accountABookmark }],
  };
  const writes = [];
  let readsForB = 0;
  let authChange;
  let activeUser = 'A';
  let signOuts = 0;
  let failPosition = true;
  let releasePosition;
  const positionSent = new Promise(resolve => { releasePosition = resolve; });
  const changeAccount = id => {
    activeUser = id;
    authChange(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id, email: id + '@example.invalid' } } : null);
  };
  const dom = launch('https://novert.example/', window => {
    window.localStorage.setItem('tutorial-seen', 'yes');
    window.localStorage.setItem('saved_novels', JSON.stringify([guest]));
    window.localStorage.setItem('url_bookmarks', JSON.stringify([guestBookmark]));
    window.localStorage.setItem('novel_input_mode', 'url');
    window.localStorage.setItem('account:A:novel_input_mode', 'url');
    window.mockSupabase = {
      auth: {
        onAuthStateChange(callback) {
          authChange = callback;
          callback('INITIAL_SESSION', { user: { id: activeUser } });
          return { data: { subscription: { unsubscribe() {} } } };
        },
        async signOut() {
          signOuts++;
          changeAccount(null);
          return { error: null };
        },
      },
      from(table) {
        return {
          select() {
            return { eq: (_column, owner) => ({ order: () => ({
              range: async () => {
                if (owner === 'B') readsForB++;
                return { data: rows[table].filter(row => row.user_id === owner), error: null };
              },
            }) }) };
          },
          async upsert(row) {
            assert.equal(row.user_id, activeUser);
            writes.push({ table, row });
            return { error: null };
          },
        };
      },
      async rpc(name, args) {
        assert.equal(args.novel_owner, activeUser);
        writes.push({ name, args: { ...args } });
        if (failPosition) return { error: new Error('Mock write failure') };
        await positionSent;
        return { error: null };
      },
      channel() { return { on() { return this; }, subscribe() { return this; } }; },
      removeChannel() {},
    };
  }, app.text);
  const { window } = dom;
  const { document, localStorage } = window;
  try {
    await waitFor(window, '[aria-label="A の本 を読む"]');
    const notice = await waitFor(window, '[aria-label="この端末のデータ"]');
    assert.match(notice.textContent, /小説（1件）とブックマーク（1件）/);
    assert.equal(document.querySelector('[aria-label="ゲストの本 を読む"]'), null);
    assert.equal(writes.length, 0);

    await click(window, 'そのままにする');
    await click(window, '変換');
    assert.match((await waitFor(window, '.url-bookmark')).textContent, /A の URL/);
    assert.doesNotMatch(document.body.textContent, /ゲストの URL/);
    await click(window, '本棚');
    assert.equal(document.querySelector('[aria-label="この端末のデータ"]'), null);

    document.querySelector('[aria-label="A の本 を読む"]').click();
    const pages = await waitFor(window, '.reader-pages');
    pages.scrollLeft = -100;
    pages.dispatchEvent(new window.Event('scroll'));
    await click(window, '‹ 本棚');
    await click(window, 'メニュー');
    await click(window, 'ログアウト');
    const positionWrite = {
      name: 'novert_update_bookmark', args: { novel_owner: 'A', novel_id: 'a-book', progress: 25 },
    };
    assert.deepEqual(writes, [positionWrite]);
    assert.equal(signOuts, 0);
    assert.ok(localStorage.getItem('account:A:pending_writes'));
    await waitFor(window, '[aria-label="A の本 を読む"]');
    failPosition = false;
    await click(window, 'ログアウト');
    assert.deepEqual(writes, [positionWrite, positionWrite]);
    assert.equal(signOuts, 0);
    assert.ok(localStorage.getItem('account:A:saved_novels'));
    releasePosition();
    await waitFor(window, '[aria-label="ゲストの本 を読む"]');
    assert.equal(signOuts, 1);
    assert.ok(Object.keys(localStorage).every(key => !key.startsWith('account:A:')));
    assert.deepEqual(JSON.parse(localStorage.getItem('saved_novels')), [guest]);
    assert.deepEqual(JSON.parse(localStorage.getItem('url_bookmarks')), [guestBookmark]);

    changeAccount('B');
    await waitFor(window, '[aria-label="この端末のデータ"]');
    await waitFor(window, '.empty-shelf');
    assert.equal(readsForB, 2);
    assert.doesNotMatch(document.body.textContent, /A の本|A の本文|A の URL/);
    assert.equal(document.querySelector('[aria-label="ゲストの本 を読む"]'), null);
    await click(window, '変換');
    await click(window, 'URL');
    assert.equal(document.querySelector('.url-bookmark'), null);
    assert.equal(writes.length, 2);

    await click(window, 'このアカウントに入れる');
    assert.match((await waitFor(window, '.url-bookmark')).textContent, /ゲストの URL/);
    await click(window, '本棚');
    await waitFor(window, '[aria-label="ゲストの本 を読む"]');
    assert.deepEqual(writes.slice(2).map(({ table, row }) => [table, row.user_id, row.data.title]), [
      [novels, 'B', guest.title], [bookmarks, 'B', guestBookmark.title],
    ]);
    assert.equal(writes[2].row.bookmark_progress, 12);
    assert.deepEqual(JSON.parse(localStorage.getItem('saved_novels')), []);
    assert.deepEqual(JSON.parse(localStorage.getItem('url_bookmarks')), []);
    assert.equal(document.querySelector('[aria-label="この端末のデータ"]'), null);
  } finally {
    releasePosition();
    window.close();
  }
});

test('local formatting keeps literary markup and indentation', () => {
  const text = '# 第一章\n\nABC！次へ…\n「会話」\n~~消した~~ |風《かぜ》[^1]\n\n[^1]: note';
  assert.equal(formatLocally(text), '# 第一章\n　\n　ＡＢＣ！　次へ・・・\n「会話」\n　~~消した~~ |風《かぜ》[^1]\n　\n[^1]: note');
});

test('real mode opens the guide, honors AI refusal and saves the conversion', async () => {
  let requests = 0;
  const dom = launch('https://novert.example/', window => {
    window.localStorage.setItem('demo:saved_novels', '[{"id":"demo","title":"見本","content":"デモ本文"}]');
    window.fetch = () => { requests++; throw new Error('AI must not be called'); };
  });
  const { window } = dom;
  try {
    await waitFor(window, '.tutorial-layer[open]');
    assert.equal(window.document.querySelector('.demo-strip'), null);
    assert.equal(window.document.querySelectorAll('.shelf-book').length, 0);
    await click(window, '次へ');
    assert.equal(window.document.querySelector('#tutorial-title').textContent, '変換を開く');
    await click(window, '戻る');
    assert.equal(window.document.querySelector('#tutorial-title').textContent, '本棚');
    await click(window, 'スキップ');
    assert.equal(window.localStorage.getItem('tutorial-seen'), 'yes');
    await click(window, '最初の一冊をつくる');
    const input = await waitFor(window, 'textarea');
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input, '長い一日のはじまり。');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await click(window, '縦書き小説に変換する');
    await waitFor(window, '.consent-dialog[open]');
    await click(window, '端末で整形する');
    await waitFor(window, '.conversion-preview');
    assert.equal(window.document.querySelector('.consent-dialog[open]'), null);
    assert.match(window.document.querySelector('.conversion-preview').textContent, /長い一日のはじまり/);
    await click(window, '本棚に保存');
    assert.equal(requests, 0);
    // A guest's answer lasts only for the browser session.
    assert.equal(window.sessionStorage.getItem('ai-consent:guest'), 'workers-v2-deny');
    assert.equal(window.localStorage.getItem('ai-consent:guest'), null);
    assert.equal(JSON.parse(window.localStorage.getItem('saved_novels')).length, 1);
  } finally {
    window.close();
  }
});

test('demo seeds its own shelf and keeps the mode for the tab', async () => {
  const dom = launch('https://novert.example/?mode=demo', window => {
    window.localStorage.setItem('saved_novels', '[]');
  });
  const { window } = dom;
  try {
    await waitFor(window, '.demo-strip');
    assert.deepEqual([...window.document.querySelectorAll('.book-title')].map(book => book.textContent), [
      '夜の線路と月の時刻表', '雨の日の車庫', '風待ちの窓',
    ]);
    const authors = ['灯野しおり', '紙傘時計', '紙傘時計'];
    for (const selector of ['.cover-author', '.book [id^="book-author-"]']) {
      assert.deepEqual([...window.document.querySelectorAll(selector)].map(label => label.textContent), authors);
    }
    assert.equal(window.sessionStorage.getItem('app-mode'), 'demo');
    assert.equal(window.localStorage.getItem('saved_novels'), '[]');
    assert.equal(window.document.querySelector('.tutorial-layer'), null);
    assert.equal(window.document.querySelector('link[rel="manifest"]'), null);
    await click(window, 'メニュー');
    const login = [...window.document.querySelectorAll('.settings button')]
      .find(button => button.textContent.trim() === 'ログインは準備中');
    assert.ok(login?.disabled);
    login.click();
    assert.equal(window.document.querySelector('#login-title'), null);
    await click(window, '同期');
    assert.match(window.document.querySelector('[role=status]').textContent, /アプリを開くと使えます/);
    assert.deepEqual(JSON.parse(window.localStorage.getItem('demo:saved_novels')).map(book => book.content.split('\n')[0]),
      authors.map(author => '作・' + author));
  } finally {
    window.close();
  }
});

test('all seven guide steps stay within viewport bounds with measured card sizes', async () => {
  const titles = ['本棚', '変換を開く', '文章か URL を選ぶ', '仕上がりを確認する',
    '読む・保存する', '本棚を持ち運ぶ', 'ホーム画面に追加'];
  for (const [width, height, cardHeight] of [[390, 844, 210], [1280, 800, 190]]) {
    const cardWidth = Math.min(360, width - 24);
    const dom = launch('https://novert.example/', window => {
      window.innerWidth = width;
      window.innerHeight = height;
      window.HTMLElement.prototype.getBoundingClientRect = function () {
        if (this.classList.contains('tutorial-card')) return { width: cardWidth, height: cardHeight };
        const top = this.id === 'guide-shelf' ? 56 : height - 150;
        const left = this.id === 'guide-shelf' ? 14 : width - 200;
        return { top, bottom: top + 130, left, width: 180, height: 130 };
      };
    });
    const { window } = dom;
    try {
      const card = await waitFor(window, '.tutorial-card');
      for (const [index, title] of titles.entries()) {
        await waitFor(window, '.tutorial-highlight');
        const heading = card.querySelector('h2');
        assert.equal(heading.textContent, title);
        assert.equal(window.document.activeElement, heading);
        const top = parseFloat(card.style.top);
        const left = parseFloat(card.style.left);
        assert.ok(top >= 12 && top + cardHeight <= height - 12);
        assert.ok(left >= 12 && left + cardWidth <= width - 12);
        await click(window, index === titles.length - 1 ? '完了' : '次へ');
      }
      assert.equal(window.document.querySelector('.tutorial-layer'), null);
    } finally {
      window.close();
    }
  }
});

test('a shared URL is extracted before any body is sent to Workers AI', async () => {
  const calls = [];
  const dom = launch('https://novert.example/?url=https%3A%2F%2Fexample.org%2Fstory', window => {
    window.localStorage.setItem('tutorial-seen', 'yes');
    window.fetch = async (url, request) => {
      calls.push({ url, body: request.body && JSON.parse(request.body) });
      if (url === './api/ai-status') return { ok: true, json: async () => ({ personal: true }) };
      return {
        ok: true,
        json: async () => ({ content: '変換された本文。', title: 'Web の小説' }),
      };
    };
  });
  const { window } = dom;
  try {
    await waitFor(window, 'input[type=url]');
    assert.equal(window.location.search, '');
    await click(window, '縦書き小説に変換する');
    await waitFor(window, '.consent-dialog[open]');
    assert.deepEqual(calls, [{ url: './api/extract', body: { url: 'https://example.org/story' } }]);
    await click(window, '同意して使う');
    await waitFor(window, '.conversion-preview');
    assert.deepEqual(calls[1], { url: './api/ai-status', body: undefined });
    assert.equal(calls[2].url, './api/format');
    assert.equal(calls[2].body.text, '変換された本文。');
    assert.equal(window.localStorage.getItem('novel_output_url'), 'https://example.org/story');
  } finally {
    window.close();
  }
});

test('the real-mode service worker falls back to the shell offline and bypasses APIs', async () => {
  const handlers = new Map();
  const shell = { cached: true };
  const requests = [];
  const script = await readFile('dist/sw.js', 'utf8');
  runInNewContext(script, {
    URL, Response,
    self: {
      registration: { scope: 'https://novert.example/' },
      addEventListener: (name, handler) => handlers.set(name, handler),
      skipWaiting: () => {},
      clients: { claim: () => {} },
    },
    caches: { open: async () => ({ addAll: async urls => requests.push(...urls), match: async () => shell }) },
    fetch: async () => { throw new Error('Offline'); },
  });
  let pending;
  handlers.get('install')({ waitUntil: promise => { pending = promise; } });
  await pending;
  assert.ok(requests.includes('https://novert.example/'));
  assert.ok(requests.some(url => /assets\/.+\.js$/.test(url)));
  const visit = url => {
    let response;
    handlers.get('fetch')({
      request: { url, method: 'GET', mode: 'navigate' },
      respondWith: promise => { response = promise; },
    });
    return response;
  };
  assert.equal(await visit('https://novert.example/?text=shared'), shell);
  assert.equal(visit('https://novert.example/?mode=demo'), undefined);
  assert.equal(visit('https://novert.example/api/format'), undefined);
  assert.equal(visit('https://novert.example/api/ai-status'), undefined);
  assert.equal(visit('https://firebase.example/'), undefined);
});

function apiResponse() {
  return {
    statusCode: 200,
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    once() {},
    off() {},
  };
}

test('the extraction API rejects private destinations', async t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected fetch'));
  const blocked = apiResponse();
  await extract({ headers: {}, body: { url: 'http://127.0.0.1/' } }, blocked);
  assert.equal(blocked.statusCode, 422);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('the format API sends only the server prompt and article to Workers AI', async t => {
  const account = 'a'.repeat(32);
  const token = 'fake-workers-secret';
  const keys = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_AI_TOKEN'];
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (previous[i] === undefined) delete process.env[key];
    else process.env[key] = previous[i];
  }));

  const source = '第一章\n|風《かぜ》が吹いた。';
  const valid = '# 第一章\n\n　|風《かぜ》が吹いた。';
  let upstream = { status: 200, body: { success: true, result: { response: valid }, errors: [] } };
  const fetchMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(upstream.body, { status: upstream.status }));
  const request = async (text = source, headers = {}) => {
    const res = apiResponse();
    await format({ is: () => true, headers, body: {
      text, title: '見本', model: 'browser-model', systemInstruction: 'browser-prompt',
    } }, res);
    assert.ok(!JSON.stringify(res.body).includes(token));
    return [res.statusCode, res.body];
  };
  const status = () => {
    const res = apiResponse();
    aiStatus({}, res);
    return res.body;
  };

  for (const key of keys) delete process.env[key];
  assert.deepEqual(status(), { personal: false });
  assert.deepEqual(await request(), [503, { reason: 'no-key' }]);
  assert.equal(fetchMock.mock.callCount(), 0);
  process.env.CLOUDFLARE_ACCOUNT_ID = '../invalid';
  process.env.CLOUDFLARE_AI_TOKEN = token;
  assert.deepEqual(await request(), [502, { reason: 'failed' }]);
  assert.equal(fetchMock.mock.callCount(), 0);
  process.env.CLOUDFLARE_ACCOUNT_ID = account;
  assert.deepEqual(status(), { personal: true });
  assert.deepEqual(await request('長'.repeat(8_001)), [413, { reason: 'refused' }]);
  assert.deepEqual(await request(source, { origin: 'https://other.example', host: 'novert.example' }),
    [403, { reason: 'refused' }]);
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(await request(), [200, { title: '見本', content: valid }]);
  assert.equal(fetchMock.mock.callCount(), 1);
  const [url, init] = fetchMock.mock.calls[0].arguments;
  assert.equal(url, `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/google/gemma-4-26b-a4b-it`);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, `Bearer ${token}`);
  assert.deepEqual(JSON.parse(init.body), {
    messages: [
      { role: 'system', content: formatRules + '\n本文だけを返してください。' },
      { role: 'user', content: source },
    ],
    max_tokens: source.length * 2 + 500,
    chat_template_kwargs: { enable_thinking: false },
    options: { rejectIfBusy: true },
  });

  const chatReply = (content, finishReason = 'stop') => ({
    status: 200,
    body: {
      success: true,
      result: {
        id: 'chat-completion-test',
        object: 'chat.completion',
        model: '@cf/google/gemma-4-26b-a4b-it',
        choices: [{
          index: 0,
          message: { role: 'assistant', content, refusal: null, reasoning_content: 'private reasoning' },
          finish_reason: finishReason,
        }],
      },
      errors: [],
    },
  });
  upstream = chatReply(valid);
  upstream.body.result.response = 'legacy response';
  assert.deepEqual(await request(), [200, { title: '見本', content: valid }]);
  upstream = chatReply([
    { type: 'text', text: '# 第一章\n\n' },
    { type: 'reasoning', text: 'private reasoning' },
    { type: 'text', text: 123 },
    { type: 'text', text: '　|風《かぜ》が吹いた。' },
  ]);
  assert.deepEqual(await request(), [200, { title: '見本', content: valid }]);
  upstream = chatReply('', 'length');
  assert.deepEqual(await request(), [502, { reason: 'failed' }]);

  for (const [http, code, expected, reason] of [
    [429, 3036, 429, 'quota'], [429, 3040, 503, 'busy'], [403, 5035, 502, 'refused'],
    [429, 0, 503, 'busy'], [401, 0, 502, 'refused'], [500, 0, 502, 'failed'],
  ]) {
    upstream = { status: http, body: { success: false, errors: [{ code, message: token }] } };
    assert.deepEqual(await request(), [expected, { reason }]);
  }
  for (const changed of [valid.replace('吹', '鳴'), valid.replace('|風《かぜ》', '風')]) {
    upstream = { status: 200, body: { success: true, result: { response: changed } } };
    assert.deepEqual(await request(), [502, { reason: 'changed' }]);
  }
  // The rules' own changes (full-width forms, ・・・, a space after ！, added ruby) are not edits of the words.
  const styled = 'Aは言った... (笑)!?\nまた明日。';
  const restyled = '　Ａは言った・・・（笑）！？　\n\n　また|明日《あした》。';
  upstream = { status: 200, body: { success: true, result: { response: restyled } } };
  assert.deepEqual(await request(styled), [200, { title: '見本', content: restyled }]);
  upstream = { status: 200, body: { success: true, result: { response: token } } };
  assert.deepEqual(await request(), [502, { reason: 'failed' }]);
  const expired = new AbortController();
  expired.abort();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => expired.signal);
  assert.deepEqual(await request(), [503, { reason: 'busy' }]);
  assert.deepEqual(timeout.mock.calls[0].arguments, [40_000]);
});

test('AI formatting preserves existing marks and rejects added footnotes', async t => {
  const keys = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_AI_TOKEN'];
  const previous = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (previous[i] === undefined) delete process.env[key];
    else process.env[key] = previous[i];
  }));
  process.env.CLOUDFLARE_ACCOUNT_ID = 'b'.repeat(32);
  process.env.CLOUDFLARE_AI_TOKEN = 'fake-workers-secret';
  let upstream;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json(upstream.body, { status: upstream.status }));
  const request = async (text, ip = '192.0.2.77') => {
    const res = apiResponse();
    await format({ is: () => true, headers: { 'x-forwarded-for': ip }, body: { text, title: '見本' } }, res);
    return [res.statusCode, res.body];
  };
  // Meaningful formatting must survive: strike-through, emphasis, footnotes, paragraphs and blank lines.
  const marked = '月の時刻表[^1]。~~たぶん緩み~~と書いた。\n**見つけた場所も書くこと。**\n\n|風車《かざぐるま》が回る。\n\n[^1]: 先輩たちの言い回し。';
  const kept = '　月の時刻表[^1]。~~たぶん緩み~~と書いた。\n\n　**見つけた場所も書くこと。**\n　\n\n　|風車《かざぐるま》が回る。\n　\n[^1]: 先輩たちの言い回し。';
  upstream = { status: 200, body: { success: true, result: { response: kept } } };
  assert.deepEqual(await request(marked), [200, { title: '見本', content: kept }]);
  for (const broken of [
    kept.replace('~~たぶん緩み~~', 'たぶん緩み'),
    kept.replace('~~たぶん緩み~~', '～～たぶん緩み～～'),
    kept.replaceAll('**', ''),
    kept.replace('時刻表[^1]', '時刻表1'),
    kept.replace('[^1]: ', '1 '),
    kept.replace('書いた。\n\n　**', '書いた。**'),
    kept.replace('**\n　\n\n　|', '**\n　|'),
    kept.replace('回る。\n　\n[^1]', '回る。[^1]'),
  ]) {
    upstream = { status: 200, body: { success: true, result: { response: broken } } };
    assert.deepEqual(await request(marked), [502, { reason: 'changed' }], broken);
  }
  // Moving a mark to other words keeps the counts and letters, but changes the meaning.
  const struck = '~~昨日~~今日、**月**を見た[^1]。\n\n[^1]: 注。';
  const restruck = '　~~昨日~~今日、**月**を見た[^1]。\n　\n[^1]: 注。';
  upstream = { status: 200, body: { success: true, result: { response: restruck } } };
  assert.deepEqual(await request(struck), [200, { title: '見本', content: restruck }]);
  for (const moved of [
    restruck.replace('~~昨日~~今日', '昨日~~今日~~'),
    restruck.replace('**月**を見た', '月を**見た**'),
    restruck.replace('を見た[^1]。', '[^1]を見た。'),
  ]) {
    upstream = { status: 200, body: { success: true, result: { response: moved } } };
    assert.deepEqual(await request(struck), [502, { reason: 'changed' }], moved);
  }
  // Marks the input did not have change the meaning too, except a heading the rules add.
  for (const added of [
    restruck.replace('今日、', '~~今日~~、'),
    restruck.replace('を見た', '**を見た**'),
    restruck.replace('**月**', '[月](https://example.invalid/)'),
    restruck.replace('今日、', '今日[^2]、'),
  ]) {
    upstream = { status: 200, body: { success: true, result: { response: added } } };
    assert.deepEqual(await request(struck), [502, { reason: 'changed' }], added);
  }
  const chapter = '第一章\n雨が降った。';
  const headed = '# ' + chapter;
  upstream = { status: 200, body: { success: true, result: { response: headed } } };
  assert.deepEqual(await request(chapter), [200, { title: '見本', content: headed }]);
  const numbered = '時刻表1、2ページを見る。\n\n1 注記。';
  for (const added of [
    numbered.replace('時刻表1', '時刻表[^1]'),
    numbered.replace('1 注記', '[^1]: 注記'),
  ]) {
    upstream = { status: 200, body: { success: true, result: { response: added } } };
    assert.deepEqual(await request(numbered, '192.0.2.79'), [502, { reason: 'changed' }], added);
  }

  fetchMock.mock.resetCalls();
  for (const marker of ['*1', '※1', '※ 1', '注1', '＊１', '*12']) {
    assert.deepEqual(await request(`時刻表${marker}。\n\n${marker} 注記。`, '192.0.2.78'),
      [422, { reason: 'local' }], marker);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('server entry points and modules have no Gemini SDK references', async () => {
  const files = ['server.ts'];
  for (const directory of ['server', 'api']) {
    for (const file of await readdir(directory, { recursive: true })) {
      if (/\.[cm]?[jt]sx?$/.test(file)) files.push(directory + '/' + file);
    }
  }
  for (const file of files) assert.doesNotMatch(await readFile(file, 'utf8'), /@google\/genai/, file);
});

const oldFootnoteToast = '古い形の注（※1 など）がある文章は、端末内で整形しました。';

for (const marker of ['*1', '※1', '※ 1', '注1', '＊１']) {
  test(`pasted text with ${marker} is formatted locally without fetching or asking for consent`, async () => {
    const text = `時刻表${marker}。\n\n${marker} 注記。`;
    const calls = [];
    const { window } = launch('https://novert.example/', window => {
      window.localStorage.setItem('tutorial-seen', 'yes');
      window.localStorage.setItem('novel_input', text);
      window.fetch = async url => {
        calls.push(url);
        throw new Error('Unexpected fetch');
      };
    });
    try {
      await waitFor(window, '#guide-convert');
      await click(window, '変換');
      await waitFor(window, 'textarea');
      await click(window, '縦書き小説に変換する');
      await waitFor(window, '.conversion-preview');
      assert.deepEqual(calls, []);
      assert.equal(window.document.querySelector('.consent-dialog[open]'), null);
      assert.equal(window.localStorage.getItem('novel_output'), formatLocally(text));
      assert.deepEqual([...window.document.querySelectorAll('.app-toast')].map(toast => toast.textContent),
        [oldFootnoteToast]);
    } finally {
      window.close();
    }
  });
}

for (const [reason, message] of [
  ['no-key', 'このサイトでは AI の準備がまだできていません。端末で整形しました。'],
  ['unconfigured', 'このサイトでは AI の準備がまだできていません。端末で整形しました。'],
  ['quota', '今日の無料の AI 枠を使い切りました。朝9時にまた使えます。端末で整形しました。'],
  ['busy', 'AI が混み合っていました。端末で整形しました。'],
  ['local', oldFootnoteToast],
]) {
  test(`pasted text requires current consent and falls back locally for ${reason}`, async () => {
    const text = '第一章\n本文。';
    const calls = [];
    const { window } = launch('https://novert.example/', window => {
      window.localStorage.setItem('tutorial-seen', 'yes');
      window.localStorage.setItem('novel_input', text);
      window.localStorage.setItem('ai-consent', 'allow');
      window.fetch = async (url, request) => {
        calls.push([url, request.body]);
        if (url === './api/ai-status') {
          return { ok: true, json: async () => ({ personal: reason !== 'unconfigured' }) };
        }
        return { ok: false, status: reason === 'local' ? 422 : undefined, json: async () => ({ reason }) };
      };
    });
    try {
      await waitFor(window, '#guide-convert');
      await click(window, '変換');
      await waitFor(window, 'textarea');
      await click(window, '縦書き小説に変換する');
      await waitFor(window, '.consent-dialog[open]');
      assert.deepEqual(calls, []);
      await click(window, '同意して使う');
      await waitFor(window, '.conversion-preview');
      assert.equal(window.sessionStorage.getItem('ai-consent:guest'), 'workers-v2-allow');
      assert.deepEqual(calls.map(([url]) => url), reason === 'unconfigured'
        ? ['./api/ai-status'] : ['./api/ai-status', './api/format']);
      if (calls[1]) assert.equal(JSON.parse(calls[1][1]).text, text);
      assert.equal(window.document.querySelector('.app-toast').textContent, message);
      assert.equal(window.localStorage.getItem('novel_output'), formatLocally(text));
    } finally {
      window.close();
    }
  });
}

test('local formatting keeps footnote paragraph breaks and infers pasted titles', () => {
  const text = '本文[^1]\r\n\r\n[^1]: 注釈\r\n    続き\r\n\r\n次の段落';
  assert.match(formatLocally(text), /\[\^1\]: 注釈\n    続き\n\n　次の段落$/);
  assert.equal(pastedTitle('前置き\n第12話 朝の駅'), '第12話 朝の駅');
  assert.equal(pastedTitle('\n## 風の町 ##\n本文'), '風の町');
  assert.equal(pastedTitle('\n 短い題名\n本文'), '短い題名');
  assert.equal(pastedTitle('長'.repeat(31)), '無題');
});

test('reader preserves progress through reflow and keeps explicit bookmarks independent', async () => {
  const { window } = launch('https://novert.example/', window => {
    window.localStorage.setItem('tutorial-seen', 'yes');
    window.localStorage.setItem('saved_novels', JSON.stringify([{
      id: 'qa-book', title: '読書テスト', content: '本文[^1]\n\n[^1]: 注釈\n\n次の段落',
      url: '', createdAt: 1, bookmarkProgress: 40,
    }]));
  });
  const readBook = () => JSON.parse(window.localStorage.getItem('saved_novels'))[0];
  const key = (key, shiftKey = false) => window.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, cancelable: true }));
  try {
    (await waitFor(window, '[aria-label="読書テスト を読む"]')).click();
    const pages = await waitFor(window, '.reader-pages');
    assert.equal(pages.scrollLeft, -160);
    (await waitFor(window, '[aria-label="この位置にしおりを挟む"]')).click();
    const remove = await waitFor(window, '[aria-label="しおりを外す"]');
    assert.equal(readBook().explicitBookmarkProgress, 40);

    Object.defineProperty(pages, 'scrollWidth', { value: 200 });
    pages.scrollLeft = -100;
    pages.dispatchEvent(new window.Event('scroll'));
    assert.equal(pages.scrollLeft, -40);
    assert.equal(readBook().bookmarkProgress, 40);
    pages.dispatchEvent(new window.Event('scroll'));
    assert.equal(readBook().bookmarkProgress, 40);

    await click(window, '夜');
    assert.equal(pages.scrollLeft, -40);
    key(' ');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(readBook().bookmarkProgress, 100);
    assert.equal(readBook().explicitBookmarkProgress, 40);
    assert.match(window.document.querySelector('.book-status').textContent, /読了/);

    remove.click();
    await waitFor(window, '[aria-label="この位置にしおりを挟む"]');
    assert.equal(readBook().explicitBookmarkProgress, null);
    assert.equal(readBook().bookmarkProgress, 100);
    key(' ', true);
    assert.equal(pages.scrollLeft, -20);
    key('PageDown');
    assert.equal(pages.scrollLeft, -100);
    key('PageUp');
    assert.equal(pages.scrollLeft, -20);
    key('Home');
    assert.equal(Math.abs(pages.scrollLeft), 0);
    key('End');
    assert.equal(pages.scrollLeft, -100);

    await new Promise(resolve => setTimeout(resolve, 30));
    const reference = await waitFor(window, '.reader [data-footnote-ref]');
    reference.click();
    await waitFor(window, '.reader h4');
    key('Escape');
    for (let attempt = 0; attempt < 40 && window.document.querySelector('.reader h4'); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(window.document.querySelector('.reader h4'), null);
  } finally {
    window.close();
  }
});

test('demo keeps sample controls and real conversion keeps its result when reading a shelf book', async () => {
  for (const demo of [true, false]) {
    const requests = [];
    const { window } = launch('https://novert.example/' + (demo ? '?mode=demo' : ''), window => {
      window.localStorage.setItem('tutorial-seen', 'yes');
      window.fetch = async (url, request) => {
        requests.push([String(url), JSON.parse(request.body)]);
        return { ok: false };
      };
      window.localStorage.setItem('novel_output', '以前に変換した本文');
      window.localStorage.setItem('saved_novels', JSON.stringify([{
        id: 'qa-book', title: '別の本', content: '本棚だけの本文', url: '', createdAt: 1, bookmarkProgress: null,
      }]));
    });
    try {
      await waitFor(window, '#guide-convert');
      await click(window, '変換');
      if (demo) {
        // The sample page and its conversion wait until the sample URL is in the field.
        assert.equal(window.document.querySelector('.sample-source'), null);
        assert.ok([...window.document.querySelectorAll('button')].find(button => button.textContent === '見本を縦書き小説に変換する').disabled);
        await click(window, '見本の URL を入れる');
        await waitFor(window, '.sample-source iframe');
        await click(window, '見本を縦書き小説に変換する');
        await waitFor(window, '.conversion-preview');
        assert.equal(requests.length, 1);
        assert.equal(new URL(requests[0][0]).pathname, '/api/ai');
        assert.equal(requests[0][1].task, 'p10-format');
        assert.deepEqual(requests[0][1].input, { sample: 'sample' });
      }
      const original = (await waitFor(window, '.conversion-preview')).textContent;
      await click(window, '本棚');
      (await waitFor(window, '.book')).click();
      await waitFor(window, '.reader-title');
      await click(window, '‹ 本棚');
      await click(window, '変換');
      assert.equal(window.document.querySelector('.conversion-preview').textContent, original);
      if (demo) {
        assert.match(original, /窓辺の当番/);
        assert.ok([...window.document.querySelectorAll('button')].some(button => button.textContent === '見本を縦書き小説に変換する'));
        await click(window, 'メニュー');
        const install = [...window.document.querySelectorAll('.settings a')].find(link => link.textContent.includes('ホーム画面に追加'));
        assert.ok(install);
        assert.equal(install.search, '');
      }
    } finally {
      window.close();
    }
  }
});

test('network and clipboard failures show Japanese messages and oversized pages stay local', async () => {
  let rejectAI;
  let page = null;
  const requests = [];
  const { window } = launch('https://novert.example/?url=https%3A%2F%2Fexample.org%2Fstory', window => {
    window.localStorage.setItem('tutorial-seen', 'yes');
    window.sessionStorage.setItem('ai-consent:guest', 'workers-v2-deny');
    window.localStorage.setItem('novel_output', '以前の結果');
    window.fetch = (url) => {
      requests.push(url);
      if (url.endsWith('/ai-status')) return Promise.resolve({ ok: true, json: async () => ({ personal: true }) });
      if (url.endsWith('/format')) return new Promise((_resolve, reject) => { rejectAI = reject; });
      return page === null ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ ok: true, json: async () => page });
    };
    Object.defineProperty(window.navigator, 'clipboard', { value: {
      readText: async () => { throw new window.DOMException('Permission denied', 'NotAllowedError'); },
    } });
  });
  const toast = () => window.document.querySelector('.app-toast').textContent;
  try {
    await waitFor(window, 'input[type=url]');
    await click(window, 'ページを下見する');
    const expected = 'ページを取得できませんでした。接続を確認するか、本文を貼り付けてください。';
    assert.equal(toast(), expected);
    await click(window, '縦書き小説に変換する');
    assert.equal(toast(), expected);
    (await waitFor(window, '[aria-label="クリップボードから貼り付け"]')).click();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(toast(), '貼り付けを許可されませんでした。長押しして貼り付けてください。');
    await click(window, 'テキスト');
    const input = await waitFor(window, 'textarea');
    const setInput = async text => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input, text);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 30));
    };
    await setInput('# 新しい題名\n本文[^1]\n\n[^1]: 注釈\n\n次の段落');
    await click(window, '縦書き小説に変換する');
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(window.localStorage.getItem('novel_title'), '新しい題名');
    const footnote = await waitFor(window, '.conversion-preview .footnotes');
    assert.match(footnote.textContent, /注釈/);
    assert.doesNotMatch(footnote.textContent, /次の段落/);
    assert.deepEqual(requests, ['./api/extract', './api/extract']);

    await click(window, 'メニュー');
    const setting = await waitFor(window, '.ai-setting select');
    setting.value = 'workers-v2-allow';
    setting.dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(window, '.consent-dialog[open]');
    await click(window, '同意して使う');
    await click(window, 'メニュー');
    page = { title: 'Web の小説', content: '公開ページの本文。' };
    await click(window, 'URL');
    await click(window, '縦書き小説に変換する');
    await new Promise(resolve => setTimeout(resolve, 30));
    const resultButtons = [...window.document.querySelectorAll('#guide-actions .outline-button')];
    assert.equal(resultButtons.length, 2);
    assert.ok(resultButtons.every(button => button.disabled));
    rejectAI(new TypeError('Failed to fetch'));
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(toast(), 'AI の整形結果を使えなかったので、端末で整形しました。');
    assert.ok(resultButtons.every(button => !button.disabled));

    page = { title: '長い公開ページ', content: '長'.repeat(8_001) };
    await click(window, '縦書き小説に変換する');
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(toast(), '8,000文字を超えるため、AI を使わず端末で整形しました。');
    assert.deepEqual(requests, ['./api/extract', './api/extract', './api/extract', './api/ai-status', './api/format', './api/extract']);
  } finally {
    window.close();
  }
});

test('install help uses Safari sharing only on iOS Safari and prefers the install prompt', async () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
  const cases = [
    [iphone + ' Version/18.0 Mobile/15E148 Safari/604.1', /Safari の「共有」/, false],
    [iphone + ' CriOS/131.0 Mobile/15E148 Safari/604.1', /ブラウザのメニュー/, false],
    ['Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36', /ブラウザのメニュー/, false],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', /ブラウザのメニュー/, false],
    ['Mozilla/5.0 Chrome/131.0 Safari/537.36', /ホーム画面に追加しました/, true],
  ];
  for (const [userAgent, message, withPrompt] of cases) {
    const { window } = launch('https://novert.example/', window => {
      window.localStorage.setItem('tutorial-seen', 'yes');
      Object.defineProperty(window.navigator, 'userAgent', { value: userAgent });
    });
    try {
      let prompts = 0;
      if (withPrompt) {
        const event = Object.assign(new window.Event('beforeinstallprompt', { cancelable: true }), {
          prompt: async () => { prompts++; },
          userChoice: Promise.resolve({ outcome: 'accepted' }),
        });
        window.dispatchEvent(event);
      }
      await waitFor(window, '#guide-menu');
      await click(window, 'メニュー');
      await click(window, 'ホーム画面に追加');
      assert.match((await waitFor(window, '.app-toast')).textContent, message);
      assert.equal(prompts, withPrompt ? 1 : 0);
    } finally {
      window.close();
    }
  }
});

test('book import and export report results with a toast and use the Novert ZIP name', async () => {
  let download;
  const { window } = launch('https://novert.example/', window => {
    window.localStorage.setItem('tutorial-seen', 'yes');
    window.setImmediate = callback => window.setTimeout(callback, 0);
    window.clearImmediate = window.clearTimeout;
    window.saveAs = (_blob, name) => { download = name; };
  });
  try {
    const book = {
      id: 'import-qa', title: '取り込みテスト', content: '本文', url: '', createdAt: 1,
      bookmarkProgress: 30, explicitBookmarkProgress: 50,
    };
    const file = new window.File([JSON.stringify([book])], 'novels.json', { type: 'application/json' });
    const input = await waitFor(window, 'input[type=file]');
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(window, '[aria-label="取り込みテスト を読む"]');
    assert.equal((await waitFor(window, '.app-toast')).textContent, '1件の小説をインポートしました。');
    await click(window, 'ZIP 書き出し');
    assert.deepEqual(JSON.parse(window.localStorage.getItem('saved_novels')), [book]);
    for (let attempt = 0; attempt < 40 && !download; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(window.document.querySelector('.app-toast').textContent, '本棚をエクスポートしました。');
    assert.equal(download, 'novert-export.zip');
  } finally {
    window.close();
  }
});

test('Workers AI consent follows the active account and retires legacy answers', async () => {
  const { outputFiles: [app] } = await build({
    entryPoints: ['src/main.tsx'],
    bundle: true,
    write: false,
    outdir: 'dist',
    loader: { '.css': 'empty' },
    define: {
      'process.env.NODE_ENV': '"production"',
      __APP_COMMIT__: '"test"',
      'import.meta.env': '{ "VITE_SUPABASE_URL": "https://mock.invalid", "VITE_SUPABASE_ANON_KEY": "mock" }',
    },
    plugins: [{
      name: 'mock-supabase',
      setup(builder) {
        builder.onResolve({ filter: /^@supabase\/supabase-js$/ }, () => ({ path: 'supabase', namespace: 'mock' }));
        builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: 'export const createClient = () => window.mockSupabase;',
        }));
      },
    }],
  });
  let authChange;
  let resolveAuthSubscription;
  const authSubscribed = new Promise(resolve => { resolveAuthSubscription = resolve; });
  let releaseStatus;
  let holdStatus = false;
  let pendingSignal;
  const requests = [];
  const text = '第一章\n本文。';
  const keys = { A: 'ai-consent:user:A', B: 'ai-consent:user:B', guest: 'ai-consent:guest' };
  const { window } = launch('https://novert.example/', window => {
    const { localStorage } = window;
    localStorage.setItem('tutorial-seen', 'yes');
    localStorage.setItem('ai-consent', 'workers-allow');
    localStorage.setItem(keys.A, 'workers-allow');
    localStorage.setItem('novel_input', text);
    for (const id of ['A', 'B', 'C']) localStorage.setItem('account:' + id + ':novel_input', text);
    window.mockSupabase = {
      auth: {
        onAuthStateChange(callback) {
          authChange = callback;
          resolveAuthSubscription();
          return { data: { subscription: { unsubscribe() {} } } };
        },
      },
      from() {
        return { select: () => ({ eq: () => ({ order: () => ({
          range: async () => ({ data: [], error: null }),
        }) }) }) };
      },
      channel() { return { on() { return this; }, subscribe() { return this; } }; },
      removeChannel() {},
    };
    window.fetch = async (url, options) => {
      requests.push({ url, body: options.body && JSON.parse(options.body) });
      if (url === './api/ai-status') {
        if (holdStatus) {
          pendingSignal = options.signal;
          await new Promise(resolve => { releaseStatus = resolve; });
        }
        return { ok: true, json: async () => ({ personal: true }) };
      }
      assert.equal(url, './api/format');
      return { ok: true, json: async () => ({ content: text }) };
    };
  }, app.text);

  const { document, localStorage } = window;
  const changeAccount = async (id, event = id ? 'SIGNED_IN' : 'SIGNED_OUT') => {
    const previous = document.querySelector('#guide-convert');
    authChange(event, id ? { user: { id, email: id + '@example.invalid' } } : null);
    for (let attempt = 0; previous?.isConnected && attempt < 100; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.ok(!previous?.isConnected);
  };
  const convert = async () => {
    await waitFor(window, '#guide-convert');
    await click(window, '変換');
    const input = await waitFor(window, 'textarea');
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    await click(window, '縦書き小説に変換する');
  };
  const expectPrompt = async () => {
    const before = requests.length;
    await convert();
    await waitFor(window, '.consent-dialog[open]');
    assert.equal(requests.length, before);
  };
  const openSetting = async () => {
    await waitFor(window, '#guide-menu');
    await click(window, 'メニュー');
    return waitFor(window, '.ai-setting select');
  };
  try {
    await authSubscribed;
    assert.deepEqual(requests, []);
    assert.equal(document.querySelector('#guide-convert, .ai-setting select, .consent-dialog'), null);
    assert.equal(localStorage.getItem('ai-consent'), null);

    await changeAccount('A', 'INITIAL_SESSION');
    await expectPrompt();
    await click(window, '同意して使う');
    await waitFor(window, '.conversion-preview');
    assert.equal(localStorage.getItem(keys.A), 'workers-v2-allow');
    assert.deepEqual(requests, [
      { url: './api/ai-status', body: undefined },
      { url: './api/format', body: { text, title: '第一章' } },
    ]);

    await changeAccount('B');
    await expectPrompt();
    await click(window, '端末で整形する');
    assert.equal(localStorage.getItem(keys.B), 'workers-v2-deny');

    await changeAccount(null);
    await expectPrompt();
    await click(window, '同意して使う');
    assert.equal(window.sessionStorage.getItem(keys.guest), 'workers-v2-allow');
    assert.equal(localStorage.getItem(keys.guest), null);

    await changeAccount('C');
    await expectPrompt();
    await changeAccount('B');
    const setting = await openSetting();
    assert.equal(setting.value, 'workers-v2-deny');
    setting.value = '';
    setting.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(localStorage.getItem(keys.B), null);
    assert.equal(window.sessionStorage.getItem(keys.guest), 'workers-v2-allow');
    assert.equal(localStorage.getItem(keys.A), 'workers-v2-allow');

    await changeAccount('A');
    assert.equal((await openSetting()).value, 'workers-v2-allow');
    holdStatus = true;
    await convert();
    assert.ok(releaseStatus);
    const before = requests.length;
    await changeAccount('B');
    assert.equal(pendingSignal.aborted, true);
    releaseStatus();
    await expectPrompt();
    assert.equal(requests.length, before);
  } finally {
    window.close();
  }
});

test('segment buttons center their labels even inside flex toolbars', async () => {
  const css = await readFile('src/novert.css', 'utf8');
  const rule = css.match(/^\.segments button \{([^}]*)\}/m)?.[1] ?? '';
  assert.match(rule, /display:\s*inline-flex/);
  assert.match(rule, /justify-content:\s*center/);
  assert.match(rule, /align-items:\s*center/);
});

// A session history whose traversals arrive later, as a browser's do.
function fakeHistory(state = null) {
  const entries = [state];
  const moves = [];
  const listeners = new Set();
  let index = 0;
  return {
    host: {
      history: {
        get state() { return entries[index]; },
        get length() { return entries.length; },
        pushState(next) { entries.splice(++index, Infinity, structuredClone(next)); },
        replaceState(next) { entries[index] = structuredClone(next); },
        go(delta) { moves.push(delta); },
      },
      addEventListener(_type, listener) { listeners.add(listener); },
      removeEventListener(_type, listener) { listeners.delete(listener); },
    },
    trails: () => entries.map(entry => entry?.screens?.join('/') ?? null),
    current: () => entries[index]?.screens?.join('/') ?? null,
    move(delta) { moves.push(delta); },
    arrive() {
      for (const delta of moves.splice(0)) {
        if (!entries[index + delta]) continue;
        index += delta;
        for (const listener of [...listeners]) listener({ state: entries[index] });
      }
    },
  };
}

test('the back stack pushes opened screens, steps back over closed ones and restores on back', () => {
  const history = fakeHistory();
  const restored = [];
  const stack = createBackStack(history.host, trail => restored.push(trail.join('/')));

  stack.show(['shelf']);
  assert.deepEqual(history.trails(), ['shelf']);
  stack.show(['shelf', 'reader:1']);
  stack.show(['shelf', 'reader:1']);
  stack.show(['shelf', 'reader:1', 'footnote']);
  assert.deepEqual(history.trails(), ['shelf', 'shelf/reader:1', 'shelf/reader:1/footnote']);

  // The back button closes the footnote, then the reader.
  history.move(-1);
  history.arrive();
  history.move(-1);
  history.arrive();
  assert.deepEqual(restored, ['shelf/reader:1', 'shelf']);
  assert.equal(history.current(), 'shelf');

  // A screen closed with its own button gives its entry back.
  stack.show(['shelf', 'convert', 'menu']);
  stack.show(['shelf', 'convert']);
  history.arrive();
  assert.equal(history.current(), 'shelf/convert');
  assert.deepEqual(restored, ['shelf/reader:1', 'shelf']);

  // Changing a lower screen steps back to the shared part first, then pushes the rest.
  stack.show(['shelf', 'convert', 'menu']);
  stack.show(['shelf', 'guide']);
  assert.equal(history.current(), 'shelf/convert/menu');
  history.arrive();
  assert.deepEqual(history.trails(), ['shelf', 'shelf/guide']);
  assert.equal(history.current(), 'shelf/guide');

  // The latest trail wins when the app changes again before the step back arrives.
  stack.show(['shelf']);
  stack.show(['shelf', 'reader']);
  history.arrive();
  assert.deepEqual(history.trails(), ['shelf', 'shelf/reader']);
  assert.equal(history.current(), 'shelf/reader');
  assert.deepEqual(restored, ['shelf/reader:1', 'shelf']);

  stack.stop();
  history.move(-1);
  history.arrive();
  assert.deepEqual(restored, ['shelf/reader:1', 'shelf']);
});

test('the back stack starts clean after a reload and leaves foreign entries alone', () => {
  // Reloaded inside the reader: the entries below still belong to the app.
  const reloaded = fakeHistory({ screens: ['shelf'] });
  reloaded.host.history.pushState({ screens: ['shelf', 'menu'] });
  reloaded.host.history.pushState({ screens: ['shelf', 'menu', 'login'] });
  const restored = [];
  const stack = createBackStack(reloaded.host, trail => restored.push(trail.join('/')));
  stack.show(['shelf']);
  reloaded.arrive();
  assert.equal(reloaded.current(), 'shelf');
  assert.deepEqual(restored, []);
  stack.show(['shelf', 'convert']);
  assert.deepEqual(reloaded.trails(), ['shelf', 'shelf/convert']);

  // A saved trail without its lower entries becomes the base instead of leaving the page.
  const copied = fakeHistory({ screens: ['shelf', 'reader:1'], other: 1 });
  createBackStack(copied.host, () => {}).show(['shelf']);
  copied.arrive();
  assert.deepEqual(copied.trails(), ['shelf']);
  assert.equal(copied.host.history.state.other, 1);

  // Entries without a trail, such as an in-page link, are not the app's to restore.
  const foreign = fakeHistory();
  const seen = [];
  const third = createBackStack(foreign.host, trail => seen.push(trail.join('/')));
  third.show(['shelf', 'reader']);
  foreign.host.history.pushState(null);
  foreign.move(-1);
  foreign.arrive();
  foreign.move(1);
  foreign.arrive();
  assert.deepEqual(seen, ['shelf/reader']);
});

test('back returns to the previous screen in the app, and the demo adds no history entries', async () => {
  const book = { id: 'book-1', title: '見本の本', content: '本文です。', url: '', createdAt: 1, bookmarkProgress: null };
  const pause = () => new Promise(resolve => setTimeout(resolve, 60));
  const dom = launch('https://novert.example/?text=' + encodeURIComponent('共有した文章'), window => {
    window.localStorage.setItem('tutorial-seen', 'yes');
    window.localStorage.setItem('saved_novels', JSON.stringify([book]));
  });
  const { window } = dom;
  const { document, history } = window;
  const back = async () => { history.back(); await pause(); };
  const screens = () => history.state?.screens?.join('/');
  const shown = selector => Boolean(document.querySelector(selector));
  // The reader fades out before it leaves the page.
  const closed = async selector => {
    for (let attempt = 0; attempt < 40 && shown(selector); attempt++) await pause();
    assert.equal(shown(selector), false, selector + ' stayed open');
  };
  try {
    // A shared text opens the conversion screen above the shelf, and the address is cleaned in place.
    await waitFor(window, '.conversion');
    await pause();
    assert.equal(window.location.search, '');
    assert.equal(screens(), 'shelf/convert');
    assert.equal(history.length, 2);
    await back();
    await waitFor(window, '.shelf-book');
    assert.equal(screens(), 'shelf');

    document.querySelector('.book').click();
    await waitFor(window, '.reader');
    assert.equal(screens(), 'shelf/reader:book-1');
    await click(window, '文字');
    assert.equal(shown('.reader-type'), true);
    assert.equal(screens(), 'shelf/reader:book-1/type');
    await back();
    assert.equal(shown('.reader-type'), false);
    assert.equal(shown('.reader'), true);
    await back();
    await closed('.reader');
    assert.equal(shown('.shelf-book'), true);
    assert.equal(screens(), 'shelf');

    // Back answers the AI question as Escape does, and the conversion stays on screen.
    await click(window, '変換');
    await click(window, '縦書き小説に変換する');
    await waitFor(window, '.consent-dialog[open]');
    assert.equal(screens(), 'shelf/convert/consent');
    await back();
    await closed('.consent-dialog[open]');
    await waitFor(window, '.conversion-preview');
    assert.equal(window.sessionStorage.getItem('ai-consent:guest'), 'workers-v2-deny');
    assert.equal(screens(), 'shelf/convert');

    // The reader's own button gives back the reader and the conversion screen below it.
    await click(window, '読む');
    await waitFor(window, '.reader');
    assert.equal(screens(), 'shelf/convert/reader');
    await click(window, '‹ 本棚');
    await closed('.reader');
    assert.equal(shown('.shelf-book'), true);
    assert.equal(screens(), 'shelf');

    await click(window, '変換');
    await click(window, 'メニュー');
    await click(window, 'リセット');
    assert.equal(shown('.fixed h2'), true);
    assert.equal(screens(), 'shelf/convert/menu/reset');
    await click(window, 'キャンセル');
    await pause();
    assert.equal(screens(), 'shelf/convert/menu');
    await click(window, 'リセット');
    await back();
    await closed('.fixed h2');
    assert.equal(shown('.settings'), true);
    await back();
    assert.equal(shown('.settings'), false);
    assert.equal(shown('.conversion'), true);
    await back();
    assert.equal(shown('.shelf-book'), true);
    assert.equal(screens(), 'shelf');
    assert.equal(history.length, 4);
  } finally {
    window.close();
  }

  const demo = launch('https://novert.example/?mode=demo');
  try {
    await waitFor(demo.window, '.demo-strip');
    await click(demo.window, '変換');
    await click(demo.window, 'メニュー');
    await click(demo.window, '本棚');
    demo.window.document.querySelector('.book').click();
    await waitFor(demo.window, '.reader');
    assert.equal(demo.window.history.length, 1);
    assert.equal(demo.window.history.state, null);
  } finally {
    demo.window.close();
  }
});

test('chapter-end estimate counts readable characters per chapter and needs today\'s pace', () => {
  assert.equal(readableLength('｜漢字《かんじ》を読む[^1]\n\n[^1]: 注'), 5);
  assert.equal(readableLength('<ruby>本<rt>ほん</rt></ruby> の *話*'), 3);
  const text = '前書き\n\n# 一章\n\n' + 'あ'.repeat(100) + '\n\n## 二章\n\n' + 'い'.repeat(100);
  assert.deepEqual(chapterEnds(text), [3, 105, 207]);
  assert.deepEqual(chapterEnds('見出しの無い本文'), [8]);
  assert.equal(minutesToChapterEnd(text, 10, null), null);
  assert.equal(minutesToChapterEnd(text, 10, 0), null);
  assert.equal(minutesToChapterEnd(text, 10, 50), 2); // 20.7 chars in, 84.3 left in chapter one
  assert.equal(minutesToChapterEnd(text, 105 / 207 * 100, 50), 3); // at the boundary, the next chapter counts
  assert.equal(minutesToChapterEnd(text, 99, 50), 1);
  assert.equal(minutesToChapterEnd(text, 100, 50), null);

  const day = new Date(2026, 11, 20, 9).getTime();
  const at = (minutes, progress, body = text) => ({ time: day + minutes * 60_000, progress, text: body });
  let step = addMove(null, null, at(0, 0));
  assert.equal(step.record, null);
  step = addMove(step.record, step.sample, at(0.005, 5)); // the same smooth page turn
  assert.equal(step.sample.progress, 0);
  step = addMove(step.record, step.sample, at(1, 10));
  assert.equal(Math.round(paceToday(step.record, day)), 21);
  const backward = addMove(step.record, step.sample, at(2, 5));
  assert.equal(backward.record, step.record);
  const seek = addMove(step.record, step.sample, at(1.02, 90)); // 165 characters in 1.2 seconds
  assert.equal(seek.record, step.record);
  const pause = addMove(step.record, step.sample, at(30, 20));
  assert.equal(pause.record, step.record);
  const other = addMove(step.record, step.sample, at(2, 20, text + '別'));
  assert.equal(other.record, step.record);
  assert.equal(paceToday(step.record, day + 24 * 60 * 60_000), null);
  assert.equal(addMove(step.record, null, at(24 * 60, 0)).record, null);
});

test('reader shows the chapter-end estimate only after forward page turns today', async () => {
  let now = new Date(2026, 11, 20, 21).getTime();
  const content = '# 第一章\n\n' + 'あ'.repeat(400) + '\n\n# 第二章\n\n' + 'い'.repeat(400);
  const { window } = launch('https://novert.example/', window => {
    window.Date.now = () => now;
    window.localStorage.setItem('tutorial-seen', 'yes');
    window.localStorage.setItem('reading-pace', JSON.stringify({ date: '2026-12-19', chars: 999, ms: 60_000 }));
    window.localStorage.setItem('saved_novels', JSON.stringify([{
      id: 'pace-book', title: '速さテスト', content, url: '', createdAt: 1, bookmarkProgress: 0,
    }]));
  });
  const key = key => window.dispatchEvent(new window.KeyboardEvent('keydown', { key, cancelable: true }));
  const estimate = () => window.document.querySelector('.chapter-left')?.textContent ?? null;
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  try {
    (await waitFor(window, '[aria-label="速さテスト を読む"]')).click();
    const pages = await waitFor(window, '.reader-pages');
    await settle();
    assert.equal(estimate(), null, 'yesterday\'s pace is not used');

    now += 60_000;
    key('PageDown'); // vertical text: the next page is to the left
    await settle();
    assert.equal(pages.scrollLeft, -80);
    assert.equal(estimate(), '章末まであと約2分');
    assert.equal(JSON.parse(window.localStorage.getItem('reading-pace')).date, '2026-12-20');

    now += 60_000;
    key('PageDown');
    await settle();
    assert.equal(estimate(), '章末まであと約1分');

    now += 60_000;
    key('PageDown');
    await settle();
    assert.equal(estimate(), '章末まであと約2分', 'past the heading, the second chapter counts');

    const pace = window.localStorage.getItem('reading-pace');
    now += 60_000;
    key('PageUp');
    await settle();
    assert.equal(window.localStorage.getItem('reading-pace'), pace, 'going back does not count as reading');

    key('End');
    await settle();
    assert.equal(estimate(), null);
  } finally {
    window.close();
  }
});
