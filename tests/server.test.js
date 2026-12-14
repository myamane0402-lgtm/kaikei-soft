'use strict';
// server/index.js のテスト（保存・画像・配信の制限・AI読み取り）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'kaikei-test-'));
let lastAI = null;
const modelChecks = [];
let fail400 = false;
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.method === 'GET' && req.url.startsWith('/v1/models/')) {
      // 接続確認：sk-bad… は 401、models/no-such は 404
      modelChecks.push(req.headers.authorization);
      const bad = /sk-bad/.test(req.headers.authorization || '');
      const missing = /\/(no-such|gpt-5-mini)$/.test(req.url);
      res.writeHead(bad ? 401 : missing ? 404 : 200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(bad ? { error: { message: 'Incorrect API key provided: ' + req.headers.authorization.slice(7) } } : { id: 'x' }));
    }
    lastAI = { auth: req.headers.authorization, body: JSON.parse(body) };
    // 提供が終わったモデル・無いモデルは 404（OpenAI と同じ）
    if (['gpt-5-mini', 'no-such'].includes(lastAI.body.model)) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: `The model \`${lastAI.body.model}\` does not exist or you do not have access to it.` } }));
    }
    if (fail400) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: "Unsupported parameter: 'foo' is not supported with this model." } }));
    }
    const out = { is_receipt: true, date: '2026-05-03', time: '7:05', store: 'テスト商店', total: 1500, category: 'ありえない分類', items: [{ name: 'ボール', price: 1500 }], text: '合計 1500' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }], usage: { prompt_tokens: 3456, completion_tokens: 789 } }));
  });
});

let base;
let server;
test.before(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.DATA_DIR = DATA;
  process.env.OPENAI_API_KEY = 'sk-test-key-for-unit-tests';
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${mock.address().port}/v1`;
  const { createServer } = require('../server/index.js');
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.close();
  mock.close();
  fs.rmSync(DATA, { recursive: true, force: true });
});

test('ping でサーバーとAIの有無がわかる（キーそのものは返さない）', async () => {
  const r = await fetch(base + '/api/ping');
  const j = await r.json();
  assert.equal(j.app, 'kaikei-soft');
  assert.equal(j.ai, true);
  assert.ok(!JSON.stringify(j).includes('sk-test'));
});

test('記録の保存・読み込み・削除', async () => {
  const e = { id: 'abc-1', date: '2026-04-01', amount: 100 };
  assert.equal((await fetch(base + '/api/data/entries/abc-1', { method: 'PUT', body: JSON.stringify(e) })).status, 204);
  assert.deepEqual(await (await fetch(base + '/api/data/entries')).json(), [e]);
  assert.equal(await (await fetch(base + '/api/data/settings/settings')).json(), null);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DATA, 'entries.json'), 'utf8')), { 'abc-1': e });
  // id が合わない・おかしな id は断る
  assert.equal((await fetch(base + '/api/data/entries/abc-2', { method: 'PUT', body: JSON.stringify(e) })).status, 400);
  assert.equal((await fetch(base + '/api/data/entries/a.b', { method: 'PUT', body: '{}' })).status, 400);
  assert.equal((await fetch(base + '/api/data/entries/abc-1', { method: 'DELETE' })).status, 204);
  assert.deepEqual(await (await fetch(base + '/api/data/entries')).json(), []);
});

test('レシート画像の保存と読み込み', async () => {
  const img = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const put = await fetch(base + '/api/receipts/r1', { method: 'PUT', body: img, headers: { 'content-type': 'image/jpeg' } });
  assert.equal(put.status, 204);
  assert.ok(fs.existsSync(path.join(DATA, 'receipts', 'r1.jpg')));
  const got = await fetch(base + '/api/receipts/r1');
  assert.equal(got.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), img);
  const list = await (await fetch(base + '/api/receipts')).json();
  assert.deepEqual(list.map((x) => x.id), ['r1']);
  assert.equal((await fetch(base + '/api/receipts/r2', { method: 'PUT', body: 'x', headers: { 'content-type': 'text/html' } })).status, 415);
  assert.equal((await fetch(base + '/api/receipts', { method: 'DELETE' })).status, 204);
  assert.ok(!fs.existsSync(path.join(DATA, 'receipts', 'r1.jpg')));
});

test('アプリの画面は配信し、データやサーバーのファイルは配信しない', async () => {
  fs.writeFileSync(path.join(DATA, '.env'), 'SECRET=1');
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/js/app.js')).status, 200);
  for (const p of ['/data/.env', '/server/index.js', '/package.json', '/.git/config', '/deploy/common.sh', '/%2e%2e/package.json', '/js/%2e%2e/server/index.js']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});

test('AIでの読み取り：キーはサーバーから送り、ジャンルは候補の中だけ', async () => {
  const image = 'data:image/jpeg;base64,' + Buffer.from('fake').toString('base64');
  const r = await fetch(base + '/api/analyze', { method: 'POST', body: JSON.stringify({ image, categories: ['用具・備品', 'その他'], today: '2026-05-10' }) });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.store, 'テスト商店');
  assert.equal(j.total, 1500);
  assert.equal(j.date, '2026-05-03');
  assert.equal(j.category, ''); // 候補にないジャンルは使わない
  assert.equal(lastAI.auth, 'Bearer sk-test-key-for-unit-tests');
  assert.equal(lastAI.body.response_format.json_schema.strict, true);
  assert.equal(lastAI.body.messages[0].content[1].image_url.url, image);
  // 画像でないものは断る
  const bad = await fetch(base + '/api/analyze', { method: 'POST', body: JSON.stringify({ image: 'https://example.com/a.jpg' }) });
  assert.equal(bad.status, 400);
  // 既定のモデルで、考える量を low にして速く返してもらう
  assert.equal(lastAI.body.model, 'gpt-6.1-terra');
  assert.equal(lastAI.body.reasoning_effort, 'low');
  // 時刻も読み取り、HH:MM に整える。スキーマでも時刻を求める
  assert.equal(j.time, '07:05');
  assert.ok(lastAI.body.response_format.json_schema.schema.required.includes('time'));
  // 使ったトークン数を返し、設定画面の「前回の読み取り」にも出す
  assert.deepEqual(j.usage, { input: 3456, output: 789 });
  const st = await (await fetch(base + '/api/ai/status', await adm())).json();
  assert.deepEqual(st.last.usage, { input: 3456, output: 789 });
});

test('提供が終わったモデル（gpt-5-mini）が設定されていても、後継のモデルで読み取る', async () => {
  process.env.OPENAI_MODEL = 'gpt-5-mini';
  try {
    const st = await (await fetch(base + '/api/ai/status', await adm())).json();
    assert.equal(st.savedModel, 'gpt-5-mini');
    assert.equal(st.model, 'gpt-6.1-terra');
    assert.deepEqual(st.retired, { model: 'gpt-5-mini', date: '2026-12-11', next: 'gpt-6.1-terra' });
    const image = 'data:image/jpeg;base64,' + Buffer.from('fake').toString('base64');
    const r = await fetch(base + '/api/analyze', { method: 'POST', body: JSON.stringify({ image }) });
    assert.equal(r.status, 200);
    assert.equal(lastAI.body.model, 'gpt-6.1-terra');
    // 日付つきの版も同じ
    process.env.OPENAI_MODEL = 'gpt-5-mini-2025-08-07';
    assert.equal((await (await fetch(base + '/api/ai/status', await adm())).json()).model, 'gpt-6.1-terra');
    // 接続確認で gpt-5-mini を名指しすると、提供終了と後継を教える
    const t = JSON.parse((await call('POST', 'test', { model: 'gpt-5-mini' }, true)).text);
    assert.equal(t.ok, false);
    assert.match(t.message, /提供を終えた/);
    assert.match(t.message, /gpt-6\.1-terra/);
  } finally {
    delete process.env.OPENAI_MODEL;
  }
});

test('モデルが無いときの 404 は、OpenAI の説明も出す', async () => {
  process.env.OPENAI_MODEL = 'no-such';
  try {
    const image = 'data:image/jpeg;base64,' + Buffer.from('fake').toString('base64');
    const r = await fetch(base + '/api/analyze', { method: 'POST', body: JSON.stringify({ image }) });
    assert.equal(r.status, 502);
    const j = await r.json();
    assert.match(j.error, /404/);
    assert.match(j.error, /モデル「no-such」/);
    assert.match(j.error, /does not exist/);
  } finally {
    delete process.env.OPENAI_MODEL;
  }
});

test('AI読み取りの失敗は理由が分かり、設定画面に前回の結果が出る', async () => {
  await fetch(base + '/api/analyze', { method: 'POST', body: JSON.stringify({ image: 'data:image/jpeg;base64,' + Buffer.from('ok').toString('base64') }) });
  let st = await (await fetch(base + '/api/ai/status', await adm())).json();
  assert.equal(st.last.ok, true);
  fail400 = true;
  try {
    const image = 'data:image/jpeg;base64,' + Buffer.from('fake').toString('base64');
    const r = await fetch(base + '/api/analyze', { method: 'POST', body: JSON.stringify({ image }) });
    assert.equal(r.status, 502);
    const j = await r.json();
    assert.match(j.error, /400/);
    assert.match(j.error, /Unsupported parameter/);
    st = await (await fetch(base + '/api/ai/status', await adm())).json();
    assert.equal(st.last.ok, false);
    assert.match(st.last.message, /Unsupported parameter/);
  } finally {
    fail400 = false;
  }
});

// ---------- 設定画面：OpenAI の接続確認・APIキー更新 ----------

const NEW_KEY = 'sk-proj-NEWkey_for-tests-0123456789wxyz';
const BAD_KEY = 'sk-bad-key-for-tests-000000000000abcd';
const pw = () => fs.readFileSync(path.join(DATA, 'admin-password.txt'), 'utf8').trim();
const call = async (method, p, body, admin) => {
  const r = await fetch(base + '/api/ai/' + p, { method, body: body ? JSON.stringify(body) : undefined, headers: admin ? (await adm()).headers : {} });
  return { status: r.status, text: await r.text() };
};
// 管理者ログインして、AI設定を見るためのトークンをもらう（1回だけ）
let TOKEN = '';
async function adm() {
  if (!TOKEN) {
    const r = await fetch(base + '/api/ai/login', { method: 'POST', body: JSON.stringify({ password: pw() }) });
    TOKEN = (await r.json()).token;
  }
  return { headers: { 'x-admin-token': TOKEN } };
}

test('AI設定はログインしないと見られない。ログインはパスワードで、トークンで使える', async () => {
  assert.equal((await call('GET', 'status')).status, 401);
  assert.equal((await call('POST', 'test', {})).status, 401);
  assert.equal((await call('PUT', 'key', { model: 'gpt-6-luna' })).status, 401);
  assert.equal((await call('GET', 'status', null, false)).status, 401);
  const bad = await fetch(base + '/api/ai/login', { method: 'POST', body: JSON.stringify({ password: 'wrong' }) });
  assert.equal(bad.status, 403);
  assert.ok(!('token' in (await bad.json())));
  const ok = await fetch(base + '/api/ai/login', { method: 'POST', body: JSON.stringify({ password: pw() }) });
  assert.equal(ok.status, 200);
  const j = await ok.json();
  assert.match(j.token, /^[0-9a-f]{64}$/);
  assert.ok(j.expiresAt > Date.now());
  const h = { 'x-admin-token': j.token };
  assert.equal((await (await fetch(base + '/api/ai/session', { headers: h })).json()).admin, true);
  assert.equal((await (await fetch(base + '/api/ai/session')).json()).admin, false);
  assert.equal((await fetch(base + '/api/ai/status', { headers: h })).status, 200);
  // 作り物のトークンは使えない
  assert.equal((await fetch(base + '/api/ai/status', { headers: { 'x-admin-token': 'f'.repeat(64) } })).status, 401);
  // ログアウトすると使えなくなる
  await fetch(base + '/api/ai/logout', { method: 'POST', headers: h });
  assert.equal((await fetch(base + '/api/ai/status', { headers: h })).status, 401);
  // 読み取りと ping はログインなしで使える（ふだんの読み取りのため）
  assert.equal((await fetch(base + '/api/ping')).status, 200);
});

test('状態の確認ではキーの末尾4文字だけを返す', async () => {
  const r = await call('GET', 'status', null, true);
  assert.equal(r.status, 200);
  const j = JSON.parse(r.text);
  assert.equal(j.configured, true);
  assert.equal(j.keyHint, 'ests');
  assert.equal(j.model, 'gpt-6.1-terra');
  assert.ok(!r.text.includes('sk-test'));
});

test('いまのキーで接続確認（ログイン中ならパスワードは要らない）', async () => {
  const r = await call('POST', 'test', {}, true);
  const j = JSON.parse(r.text);
  assert.equal(j.ok, true);
  assert.equal(modelChecks.at(-1), 'Bearer sk-test-key-for-unit-tests');
  const bad = JSON.parse((await call('POST', 'test', { model: 'no-such' }, true)).text);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'http404');
});

test('新しいキーを試す・保存するには管理パスワードが要る', async () => {
  assert.equal((await call('POST', 'test', { key: NEW_KEY })).status, 401);
  assert.equal((await call('PUT', 'key', { key: NEW_KEY, password: 'wrong' })).status, 403);
  assert.equal((await call('DELETE', 'key', {})).status, 401);
  assert.equal(fs.readFileSync(path.join(DATA, '.env'), 'utf8'), 'SECRET=1');
  // 形のおかしいキーは断る
  assert.equal((await call('PUT', 'key', { key: 'abc', password: pw() })).status, 400);
});

test('まちがったキーは保存しない', async () => {
  const r = await call('PUT', 'key', { key: BAD_KEY, password: pw() });
  const j = JSON.parse(r.text);
  assert.equal(j.saved, false);
  assert.equal(j.test.code, 'http401');
  assert.ok(!r.text.includes(BAD_KEY));
  assert.equal(fs.readFileSync(path.join(DATA, '.env'), 'utf8'), 'SECRET=1');
  assert.equal(process.env.OPENAI_API_KEY, 'sk-test-key-for-unit-tests');
});

test('正しいキーは data/.env（持ち主だけ読める）に保存され、すぐ使われる', async () => {
  const r = await call('PUT', 'key', { key: NEW_KEY, model: 'gpt-6-luna', password: pw() });
  const j = JSON.parse(r.text);
  assert.equal(j.saved, true);
  assert.equal(j.test.ok, true);
  assert.equal(j.status.keyHint, 'wxyz');
  assert.equal(j.status.model, 'gpt-6-luna');
  assert.ok(!r.text.includes(NEW_KEY));
  const envFile = path.join(DATA, '.env');
  assert.match(fs.readFileSync(envFile, 'utf8'), /^OPENAI_API_KEY=sk-proj-NEWkey_for-tests-0123456789wxyz$/m);
  assert.match(fs.readFileSync(envFile, 'utf8'), /^OPENAI_MODEL=gpt-6-luna$/m);
  assert.match(fs.readFileSync(envFile, 'utf8'), /^SECRET=1$/m); // ほかの行は残す
  if (process.platform !== 'win32') assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
  // 再起動しなくても、読み取りに新しいキーとモデルが使われる
  await fetch(base + '/api/analyze', { method: 'POST', body: JSON.stringify({ image: 'data:image/jpeg;base64,/9j/AA==', categories: ['用具費'] }) });
  assert.equal(lastAI.auth, 'Bearer ' + NEW_KEY);
  assert.equal(lastAI.body.model, 'gpt-6-luna');
  const ping = await (await fetch(base + '/api/ping')).json();
  assert.equal(ping.aiModel, 'gpt-6-luna');
  // モデルだけ変える（キーはそのまま）
  const m = JSON.parse((await call('PUT', 'key', { model: 'gpt-6.1-terra', password: pw() })).text);
  assert.equal(m.saved, true);
  assert.equal(m.status.keyHint, 'wxyz');
  assert.match(fs.readFileSync(envFile, 'utf8'), /^OPENAI_MODEL=gpt-6\.1-terra$/m);
  // 提供が終わったモデルは保存しない
  const old = JSON.parse((await call('PUT', 'key', { model: 'gpt-5-mini', password: pw() })).text);
  assert.equal(old.saved, false);
  assert.match(old.test.message, /提供を終えた/);
  assert.match(fs.readFileSync(envFile, 'utf8'), /^OPENAI_MODEL=gpt-6\.1-terra$/m);
});

test('キーを消すと AI は止まる', async () => {
  const r = await call('DELETE', 'key', { password: pw() });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.text).status.configured, false);
  assert.ok(!/OPENAI_API_KEY/.test(fs.readFileSync(path.join(DATA, '.env'), 'utf8')));
  assert.equal((await (await fetch(base + '/api/ping')).json()).ai, false);
  assert.equal(JSON.parse((await call('POST', 'test', {}, true)).text).code, 'nokey');
});

test('パスワードを5回まちがえると、しばらく断る', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await call('DELETE', 'key', { password: 'nope' })).status, 403);
  assert.equal((await call('DELETE', 'key', { password: pw() })).status, 429);
});

test('管理パスワードとキーは配信されない', async () => {
  for (const p of ['/data/admin-password.txt', '/data/.env', '/admin-password.txt']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});

