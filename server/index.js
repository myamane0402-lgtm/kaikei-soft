#!/usr/bin/env node
/*
 * クラブ会計 — Raspberry Pi などで動かすための小さなサーバー。
 *
 * - アプリの画面（index.html / css / js）を配信します。
 * - 記録・設定・レシート画像をこの機械の data/ フォルダに保存します。
 *   同じサーバーを開いたスマホやパソコンは、同じデータを見られます。
 * - 追加のインストール（npm install）は要りません。Node.js 18 以上だけで動きます。
 *
 *   node server/index.js            → http://<このPCのIP>:8094
 *   PORT=8100 node server/index.js  → ポートを変える
 *   DATA_DIR=/path node server/...  → 保存先を変える
 *
 * レシートの読み取りに OpenAI（GPT）を使う場合は、APIキーを data/.env に書きます
 * （deploy/set-openai-key.sh を使うと、キーを画面に出さずに書き込めます）。
 *   OPENAI_API_KEY=sk-...
 *   OPENAI_MODEL=gpt-6.1-terra     （省略可）
 * アプリの「設定」画面からも、管理パスワードを入れて設定・確認できます。
 * キーはこのサーバーの中だけで使い、スマホやパソコンには送りません。ログにも出しません。
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const APP_ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 8094;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(APP_ROOT, 'data'));
const IMG_DIR = path.join(DATA_DIR, 'receipts');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP) || 60;
const ENV_FILE = path.join(DATA_DIR, '.env');

/** data/.env を読んで process.env に入れる（すでに環境変数があるときはそちらを優先） */
function loadEnv() {
  let text;
  try {
    text = fs.readFileSync(ENV_FILE, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`[設定] ${ENV_FILE} を読めませんでした（${e.code || e.message}）。ファイルの持ち主と権限を確かめてください。`);
    return;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const key = line.slice(0, i).replace(/^export\s+/, '').trim();
    let val = line.slice(i + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
}
const KEY_FROM_ENV = !!process.env.OPENAI_API_KEY; // systemd などで直接渡されたキー（.env より優先）
loadEnv();

const OPENAI_BASE = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const DEFAULT_MODEL = 'gpt-6.1-terra';
// OpenAI が提供を終えた（終える）モデルと、OpenAI が勧める後継のモデル
// 出典：https://developers.openai.com/api/docs/deprecations
const RETIRED_MODELS = {
  'gpt-5': { date: '2026-12-11', next: 'gpt-6.2-sol' },
  'gpt-5-mini': { date: '2026-12-11', next: 'gpt-6.1-terra' },
  'gpt-5-nano': { date: '2026-12-11', next: 'gpt-6-luna' },
  'gpt-5-pro': { date: '2026-12-11', next: 'gpt-6.2-sol' },
  o3: { date: '2026-12-11', next: 'gpt-6.2-sol' },
  'o3-pro': { date: '2026-12-11', next: 'gpt-6.2-sol' },
  'gpt-4.1-mini': { date: '2027-01-14', next: 'gpt-6-luna' },
  'gpt-4o-mini': { date: '2027-01-14', next: 'gpt-6-luna' },
};
/** 提供が終わったモデルなら { model, date, next } を返す（日付つきの版も同じ扱い） */
function retiredModel(model, now) {
  const base = String(model || '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
  const r = Object.prototype.hasOwnProperty.call(RETIRED_MODELS, base) ? RETIRED_MODELS[base] : null;
  if (!r || (now || Date.now()) < Date.parse(r.date + 'T00:00:00Z')) return null;
  return { model, date: r.date, next: r.next };
}
const savedModel = () => process.env.OPENAI_MODEL || DEFAULT_MODEL;
/** 実際に使うモデル。設定のモデルが提供終了なら、後継のモデルを使う */
const currentModel = () => {
  const r = retiredModel(savedModel());
  return r ? r.next : savedModel();
};
const retiredNote = (r) => `「${r.model}」は OpenAI が ${r.date.replace(/-/g, '/')} に提供を終えたモデルです（後継は「${r.next}」）。`;
const AI_TIMEOUT_MS = Number(process.env.OPENAI_TIMEOUT_MS) || 150000;
// 直近のAI読み取りの結果（設定画面で原因を確かめるため。キーや画像は持たない）
let lastAnalyze = null;
const aiEnabled = () => !!process.env.OPENAI_API_KEY && process.env.AI_DISABLED !== '1';

const VERSION = (() => {
  try {
    return require(path.join(APP_ROOT, 'package.json')).version;
  } catch (e) {
    return '0';
  }
})();

const JSON_LIMIT = 2 * 1024 * 1024; // 記録1件・設定（学習したお店を含む）
const IMG_LIMIT = 15 * 1024 * 1024; // レシート画像1枚
const ANALYZE_LIMIT = 20 * 1024 * 1024; // 読み取り依頼（画像を文字にしたもの込み）
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const STORES = { entries: 'id', settings: 'key' };
const IMG_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };

// 配信してよいファイルだけを決めておく（data/ や .git を外に出さないため）
const STATIC_FILES = new Set(['index.html', 'manifest.webmanifest']);
const STATIC_DIRS = ['css', 'js', 'icons', 'samples'];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

// ---------- 保存 ----------

/** 書き込みは1つずつ順番に行う（同時に保存してファイルが壊れないように） */
let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

const cache = {};
async function load(store) {
  if (cache[store]) return cache[store];
  const file = path.join(DATA_DIR, store + '.json');
  try {
    const obj = JSON.parse(await fsp.readFile(file, 'utf8'));
    cache[store] = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // 読めないファイルは消さずに残しておき、空から始める
      const broken = file + '.broken-' + Date.now();
      await fsp.rename(file, broken).catch(() => {});
      console.error(`${file} を読めなかったため ${broken} に移しました:`, e.message);
    }
    cache[store] = {};
  }
  return cache[store];
}

async function writeAtomic(file, data) {
  const tmp = file + '.tmp-' + process.pid;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, file);
}

async function persist(store) {
  await dailyBackup();
  await writeAtomic(path.join(DATA_DIR, store + '.json'), JSON.stringify(cache[store]));
}

/** その日の最初の書き込みの前に、記録と設定の控えを backups/ に残す（画像は除く） */
let lastBackupDay = '';
async function dailyBackup() {
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (day === lastBackupDay) return;
  lastBackupDay = day;
  try {
    const target = path.join(BACKUP_DIR, day);
    if (fs.existsSync(target)) return;
    const have = ['entries', 'settings'].filter((s) => fs.existsSync(path.join(DATA_DIR, s + '.json')));
    if (!have.length) return;
    await fsp.mkdir(target, { recursive: true });
    for (const s of have) await fsp.copyFile(path.join(DATA_DIR, s + '.json'), path.join(target, s + '.json'));
    const days = (await fsp.readdir(BACKUP_DIR)).filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort();
    for (const old of days.slice(0, Math.max(0, days.length - BACKUP_KEEP))) {
      await fsp.rm(path.join(BACKUP_DIR, old), { recursive: true, force: true });
    }
  } catch (e) {
    console.error('自動の控えを作れませんでした:', e.message);
  }
}

// レシート画像の一覧（id → { type, createdAt }）
async function imgIndex() {
  return load('receipt-index');
}
function imgPath(id, type) {
  return path.join(IMG_DIR, id + (IMG_TYPES[type] || '.bin'));
}

// ---------- HTTP の道具 ----------

function send(res, status, body, headers) {
  const h = Object.assign({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }, headers || {});
  if (body === undefined || body === null) {
    res.writeHead(status, h);
    return res.end();
  }
  if (Buffer.isBuffer(body) || typeof body === 'string') {
    res.writeHead(status, h);
    return res.end(body);
  }
  h['Content-Type'] = 'application/json; charset=utf-8';
  res.writeHead(status, h);
  res.end(JSON.stringify(body));
}
const fail = (res, status, msg) => send(res, status, { error: msg });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit) {
  const buf = await readBody(req, limit || JSON_LIMIT);
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (e) {
    throw Object.assign(new Error('bad json'), { status: 400 });
  }
}

// ---------- レシートの読み取り（OpenAI） ----------

const RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_receipt', 'date', 'time', 'store', 'total', 'category', 'items', 'text'],
  properties: {
    is_receipt: { type: 'boolean', description: 'レシート・領収書の画像なら true' },
    date: { type: 'string', description: '日付 YYYY-MM-DD。読めなければ空文字' },
    time: { type: 'string', description: '時刻 HH:MM（24時間）。書かれていなければ空文字' },
    store: { type: 'string', description: 'お店・支払先の名前。読めなければ空文字' },
    total: { type: 'integer', description: '支払った合計金額（税込・円）。読めなければ 0' },
    category: { type: 'string', description: 'ジャンル。候補の中から1つ' },
    items: {
      type: 'array',
      description: '品目と金額（円）。値引きは負の数',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'price'],
        properties: { name: { type: 'string' }, price: { type: 'integer' } },
      },
    },
    text: { type: 'string', description: 'レシートに書かれている文字をそのまま書き起こしたもの' },
  },
};

function strList(a, max) {
  return Array.isArray(a) ? a.map((x) => String(x).slice(0, 40)).filter(Boolean).slice(0, max) : [];
}

async function analyzeReceipt(body) {
  const image = String((body && body.image) || '');
  if (!/^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(image)) {
    throw Object.assign(new Error('画像の形式が正しくありません'), { status: 400 });
  }
  const cats = strList(body.categories, 60);
  const categories = cats.length ? cats : ['その他'];
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(body.today || '')) ? body.today : new Date().toISOString().slice(0, 10);

  const prompt = [
    'これは日本のスポーツクラブチームの会計係が撮った、レシートまたは領収書の写真です。',
    '書かれている内容を読み取り、指定の形式で返してください。',
    '- date: 購入日を YYYY-MM-DD で。和暦（令和など）は西暦に直す。年が書かれていなければ、今日（' + today + '）以前で最も近い日付にする。読めなければ空文字。',
    '- time: 購入した時刻を HH:MM（24時間、例 17:42）で。秒は入れない。レシートに時刻が書かれていなければ空文字（営業時間などは使わない）。',
    '- store: お店や支払先の名前（支店名を含めてよい）。電話番号や住所は入れない。',
    '- total: 実際に支払った合計金額（税込）。「お預り」「お釣り」「小計」「消費税」ではなく「合計」の金額。円の整数。',
    '- items: 品目名と金額。小計・税・合計・お預り・お釣りの行は入れない。',
    '- category: 次の候補から最も合うものを1つ選ぶ（候補にない言葉は使わない）: ' + categories.join('、'),
    '- text: 画像の文字を上から順に書き起こす。',
    '写真がレシートや領収書でない場合は is_receipt を false にし、ほかは空にする。',
  ].join('\n');

  const payload = {
    model: currentModel(),
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: image, detail: 'high' } },
        ],
      },
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'receipt', strict: true, schema: RECEIPT_SCHEMA } },
  };
  // 考えるモデル（GPT-5/6 系・o 系）は考える量を「low」にして速く返してもらう（読み取りには十分。環境変数で変えられる）
  const effort = process.env.OPENAI_REASONING_EFFORT || (/^(gpt-[56]|o\d)/.test(payload.model) ? 'low' : '');
  if (effort && effort !== 'none') payload.reasoning_effort = effort;

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), AI_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(OPENAI_BASE + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
  } catch (e) {
    throw Object.assign(new Error(e.name === 'AbortError' ? 'AIの応答に時間がかかりすぎました' : 'AI（OpenAI）につながりませんでした'), { status: 502 });
  } finally {
    clearTimeout(timer);
  }
  const raw = await res.text();
  if (!res.ok) {
    let detail = '';
    try {
      detail = (JSON.parse(raw).error || {}).message || '';
    } catch (e) {
      /* 本文が JSON でない */
    }
    const hint =
      res.status === 401 ? 'APIキーが正しくないようです。'
        : res.status === 429 ? '利用上限か残高不足の可能性があります。'
          : res.status === 404 ? `モデル「${payload.model}」を使えないようです（設定画面でモデルを変えられます）。`
            : '';
    console.error(`[AI] OpenAI ${res.status} (${payload.model}): ${redact(detail).slice(0, 300)}`);
    // 原因が分かるように、OpenAI の説明も短く添える（キーらしい文字は伏せる）
    const why = detail ? `OpenAI の説明：${redact(detail).replace(/\s+/g, ' ').slice(0, 160)}` : '';
    throw Object.assign(new Error(`AIでの読み取りに失敗しました（${res.status}）。${hint}${why}`), { status: 502 });
  }
  let out;
  let usage = null;
  try {
    const msg = JSON.parse(raw).choices[0].message;
    if (msg.refusal) throw new Error('refusal');
    out = JSON.parse(msg.content);
    const u = JSON.parse(raw).usage || {};
    usage = { input: Math.max(0, Number(u.prompt_tokens) || 0), output: Math.max(0, Number(u.completion_tokens) || 0) };
  } catch (e) {
    throw Object.assign(new Error('AIの返事を読み取れませんでした'), { status: 502 });
  }
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(out.date || '')) ? out.date : '';
  const tm = String(out.time || '').match(/^(\d{1,2}):(\d{2})/);
  const time = tm && +tm[1] < 24 && +tm[2] < 60 ? `${tm[1].padStart(2, '0')}:${tm[2]}` : '';
  const items = Array.isArray(out.items)
    ? out.items
        .slice(0, 100)
        .map((i) => ({ name: String((i && i.name) || '').slice(0, 100), price: Math.round(Number(i && i.price) || 0) }))
        .filter((i) => i.name)
    : [];
  return {
    isReceipt: out.is_receipt !== false,
    date,
    time,
    store: String(out.store || '').slice(0, 200),
    total: Math.max(0, Math.round(Number(out.total) || 0)),
    category: categories.includes(out.category) ? out.category : '',
    items,
    text: String(out.text || '').slice(0, 20000),
    model: currentModel(),
    usage,
  };
}

/** AI読み取りを行い、結果（成功・失敗とかかった時間）を覚えておく */
async function analyzeAndRecord(body) {
  const t0 = Date.now();
  try {
    const out = await analyzeReceipt(body);
    lastAnalyze = { at: new Date().toISOString(), ok: true, ms: Date.now() - t0, model: currentModel(), message: '読み取れました', usage: out.usage || null };
    return out;
  } catch (e) {
    if (e.status === 400) throw e; // 送られた画像の形がおかしいだけ（OpenAI には聞いていない）
    lastAnalyze = { at: new Date().toISOString(), ok: false, ms: Date.now() - t0, model: currentModel(), message: redact(e.message).slice(0, 300) };
    throw e;
  }
}

// ---------- 管理パスワードとAPIキーの管理 ----------

const ADMIN_FILE = path.join(DATA_DIR, 'admin-password.txt');

/** エラーメッセージなどに混じったAPIキーを伏せる */
function redact(text) {
  return String(text || '').replace(/sk-[A-Za-z0-9_*\-]{4,}/g, 'sk-…');
}

/** 管理パスワード。初回起動時に作り、data/admin-password.txt（持ち主だけが読める）に置く */
function ensureAdminPassword() {
  try {
    const pw = fs.readFileSync(ADMIN_FILE, 'utf8').trim();
    if (pw) return pw;
  } catch (e) {
    /* まだ無い */
  }
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(16);
  let pw = '';
  for (let i = 0; i < 16; i++) pw += abc[bytes[i] % abc.length] + (i % 4 === 3 && i < 15 ? '-' : '');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(ADMIN_FILE, pw + '\n', { mode: 0o600 });
  console.log(`管理パスワードを作りました。Pi で cat ${ADMIN_FILE} を実行すると確かめられます。`);
  return pw;
}
function adminPassword() {
  return ensureAdminPassword();
}

// まちがったパスワードが続いたら、しばらく断る（総当たりを防ぐ）
const failures = new Map();
function checkAdmin(req, password) {
  const ip = req.socket.remoteAddress || '';
  const now = Date.now();
  const f = failures.get(ip) || { n: 0, until: 0, first: now };
  if (f.until > now) {
    throw Object.assign(new Error(`パスワードを何度もまちがえたため、${Math.ceil((f.until - now) / 60000)}分ほど待ってからやり直してください`), { status: 429 });
  }
  const a = crypto.createHash('sha256').update(String(password || '')).digest();
  const b = crypto.createHash('sha256').update(adminPassword()).digest();
  if (crypto.timingSafeEqual(a, b)) {
    failures.delete(ip);
    return;
  }
  if (now - f.first > 10 * 60000) Object.assign(f, { n: 0, first: now });
  f.n += 1;
  if (f.n >= 5) Object.assign(f, { n: 0, first: now, until: now + 10 * 60000 });
  failures.set(ip, f);
  throw Object.assign(new Error('管理パスワードがちがいます'), { status: 403 });
}

// 管理者ログイン：パスワードが合えば、しばらく使える合言葉（トークン）を渡す。
// 設定画面のAI設定は、このトークンがあるときだけ見たり変えたりできる。
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
const sessions = new Map();
function newSession() {
  const now = Date.now();
  for (const [t, exp] of sessions) if (exp <= now) sessions.delete(t);
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = now + ADMIN_SESSION_MS;
  sessions.set(token, expiresAt);
  return { token, expiresAt };
}
function sessionToken(req) {
  const t = String(req.headers['x-admin-token'] || '');
  return /^[0-9a-f]{64}$/.test(t) ? t : '';
}
function hasSession(req) {
  const t = sessionToken(req);
  const exp = t && sessions.get(t);
  if (!exp) return false;
  if (exp <= Date.now()) {
    sessions.delete(t);
    return false;
  }
  return true;
}
/** 管理者として使えるかを確かめる（ログイン中、または管理パスワードつき） */
function requireAdmin(req, body) {
  if (hasSession(req)) return;
  if (body && body.password) return checkAdmin(req, body.password);
  throw Object.assign(new Error('管理者としてログインしてください'), { status: 401 });
}

function aiStatus() {
  const key = process.env.OPENAI_API_KEY || '';
  return {
    configured: !!key,
    keyHint: key ? key.slice(-4) : '',
    model: currentModel(),
    savedModel: savedModel(),
    retired: retiredModel(savedModel()),
    defaultModel: DEFAULT_MODEL,
    fromEnv: KEY_FROM_ENV,
    disabled: process.env.AI_DISABLED === '1',
    last: lastAnalyze,
  };
}

/** キーとモデルが使えるかを確かめる（料金のかからない「モデル情報の取得」を使う） */
async function testOpenAI(key, model) {
  if (!key) return { ok: false, code: 'nokey', message: 'APIキーが設定されていません' };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  let res;
  try {
    res = await fetch(`${OPENAI_BASE}/models/${encodeURIComponent(model)}`, { headers: { Authorization: 'Bearer ' + key }, signal: ctl.signal });
  } catch (e) {
    return { ok: false, code: 'network', message: e.name === 'AbortError' ? 'OpenAI からの応答がありませんでした' : 'OpenAI につながりませんでした（Pi のインターネット接続を確かめてください）' };
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return { ok: true, code: 'ok', message: `つながりました。モデル「${model}」を使えます。` };
  let detail = '';
  try {
    detail = ((await res.json()).error || {}).message || '';
  } catch (e) {
    /* 本文なし */
  }
  if (detail) console.error(`[AI] 接続確認 ${res.status}: ${redact(detail).slice(0, 200)}`);
  const msg = {
    401: 'APIキーが正しくありません。',
    403: 'このキーでは使えません（権限や地域の制限）。',
    404: retiredModel(model) ? `${retiredNote(retiredModel(model))}モデル名を「${retiredModel(model).next}」などに変えてください。` : `モデル「${model}」を使えません。モデル名を確かめてください。`,
    429: '利用上限か残高不足のようです。OpenAI の請求設定を確かめてください。',
  }[res.status];
  return { ok: false, code: 'http' + res.status, message: msg || `OpenAI からエラーが返りました（${res.status}）。` };
}

/** data/.env の1行を書き換える（無ければ足す・空なら消す）。ほかの行はそのまま残す */
async function setEnvLine(name, value) {
  let lines = [];
  try {
    lines = (await fsp.readFile(ENV_FILE, 'utf8')).split(/\r?\n/);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const re = new RegExp(`^\\s*(export\\s+)?${name}=`);
  lines = lines.filter((l) => l && !re.test(l));
  if (value) lines.push(`${name}=${value}`);
  const tmp = ENV_FILE + '.tmp-' + process.pid;
  await fsp.writeFile(tmp, lines.join('\n') + (lines.length ? '\n' : ''), { mode: 0o600 });
  await fsp.rename(tmp, ENV_FILE);
  await fsp.chmod(ENV_FILE, 0o600).catch(() => {});
}

const KEY_RE = /^sk-[A-Za-z0-9_-]{20,300}$/;
const MODEL_RE = /^[A-Za-z0-9._:-]{1,80}$/;

async function aiAdmin(req, res, action) {
  const m = req.method;

  if (action === 'login' && m === 'POST') {
    const body = await readJson(req);
    checkAdmin(req, body.password);
    console.log('[設定] 管理者がログインしました');
    return send(res, 200, newSession());
  }
  if (action === 'logout' && m === 'POST') {
    const t = sessionToken(req);
    if (t) sessions.delete(t);
    return send(res, 200, { ok: true });
  }
  if (action === 'session' && m === 'GET') return send(res, 200, { admin: hasSession(req) });

  if (action === 'status' && m === 'GET') {
    requireAdmin(req);
    return send(res, 200, aiStatus());
  }

  if (action === 'test' && m === 'POST') {
    const body = await readJson(req);
    requireAdmin(req, body);
    let key = process.env.OPENAI_API_KEY || '';
    const model = body.model ? String(body.model).trim() : currentModel();
    if (!MODEL_RE.test(model)) return fail(res, 400, 'モデル名に使えない文字が入っています');
    if (body.key) {
      key = String(body.key).trim();
      if (!KEY_RE.test(key)) return fail(res, 400, 'APIキーの形が違うようです（sk- で始まる文字列です）');
    }
    return send(res, 200, await testOpenAI(key, model));
  }

  if (action === 'key' && m === 'PUT') {
    const body = await readJson(req);
    requireAdmin(req, body);
    const key = body.key ? String(body.key).trim() : '';
    const model = body.model === undefined ? null : String(body.model || '').trim();
    if (key && !KEY_RE.test(key)) return fail(res, 400, 'APIキーの形が違うようです（sk- で始まる文字列です）');
    if (model && !MODEL_RE.test(model)) return fail(res, 400, 'モデル名に使えない文字が入っています');
    if (!key && model === null) return fail(res, 400, 'APIキーかモデル名を入れてください');
    const useKey = key || process.env.OPENAI_API_KEY || '';
    const useModel = model === null ? currentModel() : model || DEFAULT_MODEL;
    const test = await testOpenAI(useKey, useModel);
    // キーが正しくないと分かったときは保存しない（つながらないだけなら保存する）
    if (!test.ok && ['http401', 'http403', 'http404', 'nokey'].includes(test.code)) {
      return send(res, 200, { saved: false, test, status: aiStatus() });
    }
    await serial(async () => {
      await fsp.mkdir(DATA_DIR, { recursive: true });
      if (key) await setEnvLine('OPENAI_API_KEY', key);
      if (model !== null) await setEnvLine('OPENAI_MODEL', model);
    });
    if (key) process.env.OPENAI_API_KEY = key;
    if (model !== null) {
      if (model) process.env.OPENAI_MODEL = model;
      else delete process.env.OPENAI_MODEL;
    }
    console.log(`[設定] 画面から${key ? 'APIキー' : ''}${key && model !== null ? 'と' : ''}${model !== null ? 'モデル' : ''}を更新しました`);
    return send(res, 200, { saved: true, test, status: aiStatus() });
  }

  if (action === 'key' && m === 'DELETE') {
    const body = await readJson(req);
    requireAdmin(req, body);
    await serial(() => setEnvLine('OPENAI_API_KEY', ''));
    delete process.env.OPENAI_API_KEY;
    console.log('[設定] 画面からAPIキーを消しました');
    return send(res, 200, { saved: true, status: aiStatus() });
  }

  return fail(res, 404, 'ありません');
}

// ---------- API ----------

async function api(req, res, parts) {
  const [kind, store, id] = parts;
  const m = req.method;

  if (kind === 'ping' && m === 'GET') {
    return send(res, 200, { app: 'kaikei-soft', server: true, version: VERSION, host: os.hostname(), ai: aiEnabled(), aiModel: aiEnabled() ? currentModel() : '' });
  }

  if (kind === 'ai') {
    try {
      return await aiAdmin(req, res, store);
    } catch (e) {
      if (e.status === 401 || e.status === 403 || e.status === 429) return fail(res, e.status, e.message);
      throw e;
    }
  }

  if (kind === 'analyze' && m === 'POST') {
    if (!aiEnabled()) return fail(res, 503, 'AIの読み取りは設定されていません');
    const body = await readJson(req, ANALYZE_LIMIT);
    try {
      return send(res, 200, await analyzeAndRecord(body));
    } catch (e) {
      return fail(res, e.status || 500, e.message || 'AIでの読み取りに失敗しました');
    }
  }

  if (kind === 'data' && STORES[store]) {
    if (id !== undefined && !ID_RE.test(id)) return fail(res, 400, 'IDが正しくありません');
    const keyName = STORES[store];
    if (m === 'GET' && id === undefined) return send(res, 200, Object.values(await load(store)));
    if (m === 'GET') {
      // 無いときは null を返す（設定がまだ無い、などはよくあることなので 404 にしない）
      return send(res, 200, JSON.stringify((await load(store))[id] || null), { 'Content-Type': 'application/json; charset=utf-8' });
    }
    if (m === 'PUT' && id !== undefined) {
      const row = await readJson(req);
      if (!row || typeof row !== 'object' || Array.isArray(row) || row[keyName] !== id) return fail(res, 400, '中身が正しくありません');
      await serial(async () => {
        (await load(store))[id] = row;
        await persist(store);
      });
      return send(res, 204);
    }
    if (m === 'DELETE') {
      await serial(async () => {
        const all = await load(store);
        if (id === undefined) for (const k of Object.keys(all)) delete all[k];
        else delete all[id];
        await persist(store);
      });
      return send(res, 204);
    }
    return fail(res, 405, 'この操作はできません');
  }

  if (kind === 'receipts') {
    if (store !== undefined && !ID_RE.test(store)) return fail(res, 400, 'IDが正しくありません');
    const idx = await imgIndex();
    if (m === 'GET' && store === undefined) {
      return send(res, 200, Object.entries(idx).map(([rid, v]) => ({ id: rid, type: v.type, createdAt: v.createdAt })));
    }
    if (m === 'GET') {
      const meta = idx[store];
      if (!meta) return fail(res, 404, 'ありません');
      try {
        const buf = await fsp.readFile(imgPath(store, meta.type));
        return send(res, 200, buf, { 'Content-Type': meta.type, 'Cache-Control': 'private, max-age=31536000, immutable' });
      } catch (e) {
        return fail(res, 404, 'ありません');
      }
    }
    if (m === 'PUT' && store !== undefined) {
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!IMG_TYPES[type]) return fail(res, 415, '画像の形式に対応していません');
      const buf = await readBody(req, IMG_LIMIT);
      const createdAt = Number(req.headers['x-created-at']) || Date.now();
      await serial(async () => {
        await fsp.mkdir(IMG_DIR, { recursive: true });
        const old = idx[store];
        if (old && old.type !== type) await fsp.rm(imgPath(store, old.type), { force: true });
        await writeAtomic(imgPath(store, type), buf);
        idx[store] = { type, createdAt };
        await persist('receipt-index');
      });
      return send(res, 204);
    }
    if (m === 'DELETE') {
      await serial(async () => {
        const ids = store === undefined ? Object.keys(idx) : [store];
        for (const rid of ids) {
          if (idx[rid]) await fsp.rm(imgPath(rid, idx[rid].type), { force: true });
          delete idx[rid];
        }
        await persist('receipt-index');
      });
      return send(res, 204);
    }
    return fail(res, 405, 'この操作はできません');
  }

  return fail(res, 404, 'ありません');
}

// ---------- 画面のファイル ----------

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'この操作はできません');
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  rel = path.posix.normalize(rel);
  const top = rel.split('/')[0];
  const allowed = STATIC_FILES.has(rel) || (STATIC_DIRS.includes(top) && rel.includes('/'));
  if (!allowed || rel.includes('..')) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  const file = path.join(APP_ROOT, rel);
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) throw new Error('not file');
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    // 更新がすぐ反映されるよう、毎回確認させる（304で軽く済む）
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', ETag: etag, 'X-Content-Type-Options': 'nosniff' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    headers['Content-Length'] = st.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  }
}

// ---------- 起動 ----------

function createServer() {
  ensureAdminPassword();
  return http.createServer(async (req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch (e) {
      return fail(res, 400, 'URLが正しくありません');
    }
    try {
      if (pathname.startsWith('/api/')) {
        const parts = pathname.slice(5).split('/').filter(Boolean);
        return await api(req, res, parts);
      }
      return await serveStatic(req, res, pathname);
    } catch (e) {
      if (e && e.status) return fail(res, e.status, e.status === 413 ? '大きすぎます' : '内容が正しくありません');
      console.error(e);
      if (!res.headersSent) fail(res, 500, 'サーバーでエラーが起きました');
      else res.end();
    }
  });
}

function addresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

if (require.main === module) {
  fs.mkdirSync(IMG_DIR, { recursive: true });
  ensureAdminPassword();
  const server = createServer();
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`ポート ${PORT} はほかのプログラムが使っています。PORT=別の番号 で起動してください。`);
    else console.error(e);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log(`クラブ会計サーバーを起動しました（v${VERSION}）`);
    console.log(`アプリの場所: ${APP_ROOT}`);
    console.log(`データの保存先: ${DATA_DIR}`);
    console.log(aiEnabled() ? `レシートの読み取り: AI（OpenAI ${currentModel()}）` : 'レシートの読み取り: 端末の中（AIのキーは未設定）');
    if (aiEnabled() && retiredModel(savedModel())) console.log(`  ${retiredNote(retiredModel(savedModel()))}代わりに「${currentModel()}」を使います。`);
    for (const ip of addresses()) console.log(`  http://${ip}:${PORT}`);
    console.log(`  http://localhost:${PORT}`);
  });
  const stop = () => serial(async () => {}).then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { createServer };
