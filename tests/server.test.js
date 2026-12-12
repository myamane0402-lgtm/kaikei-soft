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
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    lastAI = { auth: req.headers.authorization, body: JSON.parse(body) };
    const out = { is_receipt: true, date: '2026-05-03', store: 'テスト商店', total: 1500, category: 'ありえない分類', items: [{ name: 'ボール', price: 1500 }], text: '合計 1500' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) } }] }));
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
});
