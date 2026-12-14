/*
 * クラブ会計アプリ本体（画面の表示と操作）。
 */
(function () {
  'use strict';

  const DB = window.KaikeiDB;
  const Cat = window.KaikeiCategories;
  const Parser = window.KaikeiParser;
  const OCR = window.KaikeiOCR;
  const Prep = window.KaikeiPrep;
  const Models = window.KaikeiModels;

  // ---------- 小さな道具 ----------
  const $ = (sel, el) => (el || document).querySelector(sel);
  const $$ = (sel, el) => Array.from((el || document).querySelectorAll(sel));
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const yen = (n) => '¥' + Math.round(Number(n) || 0).toLocaleString('ja-JP');
  const pad = (n) => String(n).padStart(2, '0');
  const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function fmtDate(s, withWeek) {
    if (!s) return '';
    const [y, m, d] = s.split('-').map(Number);
    const w = withWeek ? `（${WEEK[new Date(y, m - 1, d).getDay()]}）` : '';
    return `${y}/${pad(m)}/${pad(d)}${w}`;
  }
  /** "HH:MM" に整える。正しくなければ空文字 */
  function validTime(v) {
    const m = String(v || '').match(/^(\d{1,2}):(\d{2})/);
    return m && +m[1] < 24 && +m[2] < 60 ? `${pad(+m[1])}:${m[2]}` : '';
  }
  function toInt(v) {
    const n = parseInt(String(v == null ? '' : v).normalize('NFKC').replace(/[^\d-]/g, ''), 10);
    return isFinite(n) ? n : 0;
  }
  /** 下に短いお知らせを出す。opts.action を渡すとボタン（例：元に戻す）も出す */
  function toast(msg, opts) {
    const o = opts || {};
    const t = $('#toast');
    t.textContent = '';
    const span = document.createElement('span');
    span.textContent = msg;
    t.appendChild(span);
    if (o.action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'toast-btn';
      b.textContent = o.action;
      b.addEventListener('click', () => {
        clearTimeout(toast.timer);
        t.classList.remove('show', 'has-action');
        o.onAction();
      });
      t.appendChild(b);
    }
    t.classList.toggle('has-action', !!o.action);
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show', 'has-action'), o.ms || 2600);
  }
  function download(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }
  async function dataUrlToBlob(url) {
    const m = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(url || ''));
    if (!m) return null;
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] });
  }

  function readerCard() {
    const local = `<p>AIを使わないときは、無料のオープンソースソフト「Tesseract.js」を使って、この端末のブラウザの中で読み取ります。読み取りの前に「OpenCV」で写真からレシートの部分を切り抜き、傾きや影を直して文字をくっきりさせます。画像や内容は外部に送られず、APIキーや登録も要りません。最初の1回だけ、読み取り用のプログラムと日本語データ（約5MB）、OpenCV（約10MB）をダウンロードします。</p>`;
    if (DB.mode !== 'server') {
      return `<div class="card muted small"><h3>レシートの読み取りについて</h3>${local.replace('AIを使わないときは、', '')}</div>`;
    }
    const info = DB.serverInfo || {};
    const secure = location.protocol === 'https:' || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
    const httpNote = secure ? '' : '<br><b>この画面は暗号化されていない http で開いています。</b>同じWi-Fiの中だけで使うか、Tailscale の https のアドレスで開いてから入力すると安心です。';
    const adm = adminSession();
    if (!adm) {
      // ふだんはAIの設定を出さず、管理者ログインの入り口だけ置く
      return `<div class="card small" id="admin-card"><details id="admin-login"${state.adminMsg ? ' open' : ''}><summary>🔒 管理者ログイン</summary>
        <p class="muted small">AIでの読み取りの設定（APIキー・モデル・接続確認）は、管理者としてログインすると表示されます。</p>
        <form id="admin-login-form" class="form-grid" autocomplete="off">
          <label class="full">管理パスワード<input type="password" name="password" autocomplete="current-password" required placeholder="Pi の data/admin-password.txt にあります"></label>
          <div class="btn-row full"><button class="btn primary" type="submit">ログイン</button></div>
        </form>
        <div class="notice error" id="admin-login-msg"${state.adminMsg ? '' : ' hidden'}>${esc(state.adminMsg || '')}</div>
        <p class="muted small">ログインはこのタブを閉じるか、8時間たつと切れます。${httpNote}</p></details></div>`;
    }
    const until = new Date(adm.expiresAt);
    return `<div class="card small" id="ai-card"><div class="admin-bar"><span class="badge">🔓 管理者としてログイン中（${until.getMonth() + 1}/${until.getDate()} ${pad(until.getHours())}:${pad(
      until.getMinutes()
    )}まで）</span><span class="spacer"></span><button class="btn small" type="button" id="admin-logout">ログアウト</button></div>
      <h3>レシートの読み取り（AI）</h3>
      ${
        info.ai
          ? `<label class="check"><input type="checkbox" id="use-ai" ${state.settings.useAI !== false ? 'checked' : ''}> AI（OpenAI ${esc(info.aiModel || 'GPT')}）で読み取る</label>
             <p>オンにすると、レシートの写真をサーバー経由で OpenAI に送り、日付・お店・金額・品目・ジャンルを読み取ってもらいます。利用量に応じて OpenAI の料金がかかります。AIで読めなかったときは、自動でこの端末での読み取りに切り替わります。</p>`
          : `<p>いまは、この端末の中で読み取っています。OpenAI（GPT）のAPIキーを設定すると、AIで読み取れるようになり、手書きの領収書や崩れた写真にも強くなります。</p>`
      }
      <div class="ai-status" id="ai-status">OpenAI の設定を確かめています…</div>
      ${modelTableHtml()}
      <div class="btn-row wrap"><button class="btn" id="ai-test" type="button">🔌 接続を確認</button></div>
      <div class="notice" id="ai-result" hidden></div>
      <details class="ai-admin" id="ai-admin">
        <summary>APIキー・モデルを変える</summary>
        <form id="ai-form" class="form-grid" autocomplete="off">
          <label class="full">新しいAPIキー（変えないときは空のまま）<input type="password" name="key" autocomplete="new-password" spellcheck="false" placeholder="sk-..."></label>
          <fieldset class="full model-pick"><legend>使うモデル（ふつうは <span id="ai-default-model">gpt-6.1-terra</span>）</legend>
            ${Models.MODELS.map(
              (m) => `<label class="model-opt"><input type="radio" name="modelPick" value="${esc(m.id)}"><span><b>${esc(m.name)}</b>　<span class="badge">${esc(m.tag)}</span><br>
              <span class="muted small">1枚あたり ${esc(Models.fmtYen(Models.perReceiptUsd(m)))}（${esc(Models.fmtUsd(Models.perReceiptUsd(m)))}）・${esc(m.note)}</span></span></label>`
            ).join('')}
            <label class="model-opt"><input type="radio" name="modelPick" value="__other"><span><b>ほかのモデル</b><br><span class="muted small">画像を読めるモデルの名前を入れてください（料金はOpenAIの料金ページで確かめてください）</span>
              <input type="text" name="model" spellcheck="false" placeholder="例: gpt-6.1-terra" disabled></span></label>
          </fieldset>
          <div class="btn-row wrap full">
            <button class="btn primary" type="submit">確認して保存</button>
            <button class="btn" type="button" id="ai-test-new">保存せずに確認</button>
            <span class="spacer"></span>
            <button class="btn danger" type="button" id="ai-remove">キーを消す</button>
          </div>
        </form>
        <p class="muted">入力したキーは Pi の data/.env だけに保存され、画面に表示したり、スマホやパソコンに送り返したりはしません。${httpNote}</p>
      </details>
      <div class="muted">${local}</div></div>`;
  }
  /** 画像を読めるモデルと、レシート1枚あたりの料金の目安 */
  function modelTableHtml() {
    const asOf = Models.PRICES_AS_OF.split('-').map(Number);
    return `<details class="model-table" id="model-table" open><summary>モデルと料金の目安</summary>
      <div class="table-wrap"><table class="model-grid"><thead><tr><th>モデル</th><th class="num">レシート1枚あたりの目安</th></tr></thead><tbody>${Models.MODELS.map((m) => {
        const one = Models.perReceiptUsd(m);
        return `<tr data-model="${esc(m.id)}"><td><b>${esc(m.name)}</b> <span class="badge">${esc(m.tag)}</span><span class="now-badge" hidden>使用中</span><div class="muted small">${esc(m.note)}</div>
            <div class="muted small">${esc(m.id)}・100万トークンあたり 入力 $${m.input}／出力 $${m.output}</div></td>
          <td class="num nowrap"><b>${esc(Models.fmtYen(one))}</b><div class="muted small">${esc(Models.fmtUsd(one))}</div><div class="muted small">100枚で${esc(Models.fmtYen(one * 100))}</div></td></tr>`;
      }).join('')}</tbody></table></div>
      <p class="muted small">料金は ${asOf[0]}年${asOf[1]}月${asOf[2]}日時点の OpenAI 公式料金（${esc(Models.PRICE_SOURCE.replace(/^https:\/\//, ''))}）です。
      1枚あたりは、写真（約3,000トークン）と指示文で入力 約${Models.PER_RECEIPT.input.toLocaleString('ja-JP')}、読み取り結果で出力 約${Models.PER_RECEIPT.output.toLocaleString('ja-JP')}トークンとしたおおよその目安で、
      レシートの長さで変わります。円は 1ドル＝${Models.YEN_PER_USD}円で計算しています（請求はドル建て）。読み取りのたびの実際の量は、下の「前回のAI読み取り」に出ます。</p></details>`;
  }
  function markCurrentModel(model) {
    $$('#model-table tr[data-model]').forEach((tr) => {
      const on = tr.dataset.model === model;
      tr.classList.toggle('now', on);
      const b = $('.now-badge', tr);
      if (b) b.hidden = !on;
    });
    const form = $('#ai-form');
    if (!form) return;
    const known = Models.find(model);
    const radios = $$('input[name=modelPick]', form);
    const pick = radios.find((r) => r.value === (known ? model : '__other'));
    if (pick && !radios.some((r) => r.checked && r.dataset.touched)) {
      pick.checked = true;
      form.model.disabled = !!known;
      if (!known) form.model.value = model || '';
    }
  }
  // ---------- 管理者ログイン（このタブの中だけ覚える） ----------
  const ADMIN_KEY = 'kaikei-admin';
  function adminSession() {
    try {
      const a = JSON.parse(sessionStorage.getItem(ADMIN_KEY) || 'null');
      if (a && /^[0-9a-f]{64}$/.test(a.token) && a.expiresAt > Date.now()) return a;
    } catch (e) {
      /* 読めないときはログインしていない扱い */
    }
    sessionStorage.removeItem(ADMIN_KEY);
    return null;
  }
  function endAdminSession(msg) {
    sessionStorage.removeItem(ADMIN_KEY);
    state.adminMsg = msg || '';
    if (state.view === 'settings') renderSettings();
    state.adminMsg = '';
  }
  async function aiFetch(method, p, body) {
    const headers = { 'Content-Type': 'application/json' };
    const adm = adminSession();
    if (adm) headers['X-Admin-Token'] = adm.token;
    const res = await fetch(DB.api('ai/' + p), {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const j = await res.json().catch(() => ({}));
    if (res.status === 401 && adm) {
      endAdminSession('ログインの期限が切れました。もう一度ログインしてください。');
      throw new Error('ログインの期限が切れました');
    }
    if (!res.ok) throw new Error(j.error || `うまくいきませんでした（${res.status}）`);
    return j;
  }
  function bindAdminLogin() {
    const form = $('#admin-login-form');
    if (form) {
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const btn = $('button[type=submit]', form);
        btn.disabled = true;
        const msg = $('#admin-login-msg');
        try {
          const r = await aiFetch('POST', 'login', { password: form.password.value });
          form.password.value = '';
          sessionStorage.setItem(ADMIN_KEY, JSON.stringify({ token: r.token, expiresAt: r.expiresAt }));
          renderSettings();
          const card = $('#ai-card');
          if (card) card.scrollIntoView({ block: 'start' });
          toast('管理者としてログインしました');
        } catch (e) {
          msg.hidden = false;
          msg.textContent = '⚠️ ' + e.message;
          btn.disabled = false;
        }
      });
    }
    const out = $('#admin-logout');
    if (out)
      out.addEventListener('click', async () => {
        try {
          await aiFetch('POST', 'logout');
        } catch (e) {
          /* つながらなくても、この端末ではログアウトする */
        }
        endAdminSession();
        toast('ログアウトしました');
      });
  }
  function showAiStatus(st) {
    const el = $('#ai-status');
    if (!el) return;
    el.innerHTML = st.configured
      ? `APIキー：<b>設定済み</b>（末尾 ${esc(st.keyHint)}）／モデル：<b>${esc(st.model)}</b>${
          st.fromEnv ? '<br><span class="muted">キーは環境変数で渡されています。画面で変えても、Pi を再起動すると環境変数のキーに戻ります。</span>' : ''
        }`
      : 'APIキー：<b>未設定</b>';
    if (st.retired) {
      const r = st.retired;
      el.innerHTML += `<br><span class="exp">設定のモデル「${esc(r.model)}」は OpenAI が ${esc(r.date.replace(/-/g, '/'))} に提供を終えたため、代わりに「${esc(
        r.next
      )}」を使っています。</span>`;
    }
    if (st.last) {
      const t = new Date(st.last.at);
      const when = `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      const u = st.last.usage;
      const cost = u ? Models.costUsd(st.last.model, u.input, u.output) : null;
      el.innerHTML += `<br>前回のAI読み取り（${esc(when)}）：${
        st.last.ok ? `<b>成功</b>（${Math.round(st.last.ms / 1000)}秒）` : `<b class="exp">失敗</b> ${esc(st.last.message)}`
      }${
        u
          ? `<br><span class="muted">使った量：入力 ${u.input.toLocaleString('ja-JP')}・出力 ${u.output.toLocaleString('ja-JP')}トークン${
              cost != null ? `（${esc(Models.fmtYen(cost))}・${esc(Models.fmtUsd(cost))}、${esc(st.last.model)}）` : ''
            }</span>`
          : ''
      }`;
    }
    markCurrentModel(st.model);
    const dm = $('#ai-default-model');
    if (dm && st.defaultModel) dm.textContent = st.defaultModel;
  }
  function showAiResult(ok, msg) {
    const el = $('#ai-result');
    if (!el) return;
    el.hidden = false;
    el.className = 'notice ' + (ok ? 'ok' : 'error');
    el.textContent = (ok ? '✅ ' : '⚠️ ') + msg;
  }
  async function afterAiChange(st) {
    showAiStatus(st);
    const before = !!(DB.serverInfo && DB.serverInfo.ai);
    await DB.refresh();
    if (before !== !!(DB.serverInfo && DB.serverInfo.ai)) {
      const msg = $('#ai-result') && $('#ai-result').textContent;
      const cls = $('#ai-result') && $('#ai-result').className;
      renderSettings();
      const el = $('#ai-result');
      if (el && msg) {
        el.hidden = false;
        el.className = cls;
        el.textContent = msg;
      }
    }
  }
  function bindAiSettings() {
    bindAdminLogin();
    if (DB.mode !== 'server' || !$('#ai-card')) return;
    aiFetch('GET', 'status')
      .then(showAiStatus)
      .catch(() => $('#ai-status') && ($('#ai-status').textContent = 'OpenAI の設定を読み込めませんでした。'));
    const busy = (btn, on) => {
      btn.disabled = on;
      if (on) btn.dataset.label = btn.textContent;
      btn.textContent = on ? '確認しています…' : btn.dataset.label;
    };
    $('#ai-test').addEventListener('click', async (ev) => {
      busy(ev.target, true);
      try {
        const r = await aiFetch('POST', 'test', {});
        showAiResult(r.ok, r.message);
      } catch (e) {
        showAiResult(false, e.message);
      }
      busy(ev.target, false);
    });
    const form = $('#ai-form');
    const radios = $$('input[name=modelPick]', form);
    radios.forEach((r) =>
      r.addEventListener('change', () => {
        radios.forEach((x) => (x.dataset.touched = '1'));
        form.model.disabled = r.value !== '__other';
        if (r.value === '__other') form.model.focus();
      })
    );
    const pickedModel = () => {
      const r = radios.find((x) => x.checked);
      if (!r) return '';
      return r.value === '__other' ? form.model.value.trim() : r.value;
    };
    // モデルは、選び直したときだけ送る
    const values = () => ({ key: form.key.value.trim(), model: radios.some((x) => x.dataset.touched) ? pickedModel() : '' });
    $('#ai-test-new').addEventListener('click', async (ev) => {
      const v = values();
      busy(ev.target, true);
      try {
        const r = await aiFetch('POST', 'test', { key: v.key || undefined, model: v.model || undefined });
        showAiResult(r.ok, r.message);
      } catch (e) {
        showAiResult(false, e.message);
      }
      busy(ev.target, false);
    });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const v = values();
      const btn = $('button[type=submit]', form);
      busy(btn, true);
      try {
        const body = {};
        if (v.key) body.key = v.key;
        if (v.model) body.model = v.model;
        if (!v.key && !v.model) {
          showAiResult(false, '新しいAPIキーを入れるか、モデルを選び直してください。');
          busy(btn, false);
          return;
        }
        const r = await aiFetch('PUT', 'key', body);
        if (r.saved) {
          form.key.value = '';
          radios.forEach((x) => delete x.dataset.touched);
          showAiResult(r.test.ok, r.test.ok ? '保存しました。' + r.test.message : '保存しました。ただし確認はできませんでした：' + r.test.message);
          busy(btn, false);
          await afterAiChange(r.status);
          return;
        }
        showAiResult(false, '保存しませんでした。' + r.test.message);
      } catch (e) {
        showAiResult(false, e.message);
      }
      busy(btn, false);
    });
    $('#ai-remove').addEventListener('click', async () => {
      if (!confirm('サーバーに保存した OpenAI の APIキーを消します。AIでの読み取りは止まり、この端末での読み取りになります。よろしいですか？')) return;
      try {
        const r = await aiFetch('DELETE', 'key', {});
        showAiResult(true, 'APIキーを消しました。');
        await afterAiChange(r.status);
      } catch (e) {
        showAiResult(false, e.message);
      }
    });
  }
  function storageNote() {
    return DB.mode === 'server'
      ? 'データはこのサーバーに保存され、同じアドレスを開いた端末どうしで共有されます。'
      : 'データはこのブラウザの中だけに保存され、外部には送られません。';
  }

  // ---------- 状態 ----------
  const DEFAULT_SETTINGS = {
    teamName: '',
    fyStart: 4,
    openingBalance: 0,
    categories: JSON.parse(JSON.stringify(Cat.DEFAULT_CATEGORIES)),
    storeRules: {},
    storeNames: {},
    lastBackup: null,
  };
  const state = {
    entries: [],
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    view: 'home',
    period: null,
    ledger: { type: 'all', category: '', q: '', group: false, order: 'asc' },
    input: { type: 'expense' },
    scan: [],
    scanBusy: false,
    // 「選んで削除」中の画面と選んだ記録
    select: { view: null, ids: new Set(), visible: [] },
  };
  const imageUrls = new Map();

  async function loadAll() {
    state.entries = (await DB.getAll('entries')) || [];
    const saved = await DB.getSetting('settings', null);
    if (saved && typeof saved === 'object') {
      state.settings = Object.assign(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), saved);
      const c = state.settings.categories || {};
      state.settings.categories = {
        expense: Array.isArray(c.expense) && c.expense.length ? c.expense : DEFAULT_SETTINGS.categories.expense.slice(),
        income: Array.isArray(c.income) && c.income.length ? c.income : DEFAULT_SETTINGS.categories.income.slice(),
      };
    }
    if (!state.period) state.period = 'fy:' + fyOf(todayStr());
  }
  function saveSettings() {
    return DB.setSetting('settings', state.settings);
  }
  async function saveEntry(entry) {
    entry.updatedAt = Date.now();
    if (!entry.createdAt) entry.createdAt = entry.updatedAt;
    await DB.put('entries', entry);
    const i = state.entries.findIndex((e) => e.id === entry.id);
    if (i >= 0) state.entries[i] = entry;
    else state.entries.push(entry);
    if (DB.mode === 'local' && navigator.storage && navigator.storage.persist && !saveEntry.asked) {
      saveEntry.asked = true;
      navigator.storage.persist().catch(() => {});
    }
  }
  /**
   * 記録をまとめて削除する（レシート画像も消す）。
   * 直後に「元に戻す」ができるように、消した記録と画像をしばらく手元に残しておく。
   */
  const UNDO_MS = 12000;
  async function deleteEntries(ids) {
    const want = new Set(ids);
    const targets = state.entries.filter((e) => want.has(e.id));
    const removed = [];
    let failed = 0;
    for (const e of targets) {
      let image = null;
      try {
        if (e.receiptId) {
          const row = await DB.get('receipts', e.receiptId).catch(() => null);
          if (row && row.blob) image = { id: e.receiptId, blob: row.blob, createdAt: row.createdAt || Date.now() };
        }
        await DB.remove('entries', e.id);
        state.entries = state.entries.filter((x) => x.id !== e.id);
        removed.push({ entry: e, image });
        if (e.receiptId) {
          const url = imageUrls.get(e.receiptId);
          imageUrls.delete(e.receiptId);
          if (url) setTimeout(() => URL.revokeObjectURL(url), UNDO_MS + 5000);
          await DB.remove('receipts', e.receiptId).catch(() => {});
        }
      } catch (err) {
        failed++;
      }
    }
    return { removed, failed };
  }
  async function undoDelete(removed) {
    let n = 0;
    for (const r of removed) {
      try {
        if (r.image) await DB.put('receipts', r.image);
        await DB.put('entries', r.entry);
        if (!state.entries.some((x) => x.id === r.entry.id)) state.entries.push(r.entry);
        n++;
      } catch (err) {
        /* 戻せなかったものは数えない */
      }
    }
    render();
    toast(n === removed.length ? `${n}件を元に戻しました` : `${n}件だけ元に戻せました`);
  }
  function describeEntry(e) {
    return `${fmtDate(e.date)} ${e.payee || e.category} ${yen(e.amount)}`;
  }
  /** 確認してから削除し、「元に戻す」付きのお知らせを出す。消したら true */
  async function confirmAndDelete(ids) {
    const list = state.entries.filter((e) => ids.includes(e.id));
    if (!list.length) return false;
    const withImg = list.filter((e) => e.receiptId).length;
    const head =
      list.length === 1
        ? `${describeEntry(list[0])} を削除しますか？`
        : `${list.length}件の記録を削除しますか？\n\n${list
            .slice(0, 5)
            .map((e) => '・' + describeEntry(e))
            .join('\n')}${list.length > 5 ? `\n…ほか${list.length - 5}件` : ''}`;
    const note = withImg ? `\n\n（レシート画像${list.length > 1 ? ` ${withImg}枚` : ''}も一緒に消えます）` : '';
    if (!confirm(head + note)) return false;
    const { removed, failed } = await deleteEntries(list.map((e) => e.id));
    render();
    if (failed && !removed.length) {
      toast('削除できませんでした。通信を確かめてください');
      return false;
    }
    toast(failed ? `${removed.length}件を削除しました（${failed}件は消せませんでした）` : `${removed.length}件を削除しました`, {
      action: '元に戻す',
      onAction: () => undoDelete(removed),
      ms: UNDO_MS,
    });
    return true;
  }
  async function saveImage(blob) {
    const id = DB.newId();
    await DB.put('receipts', { id, blob, createdAt: Date.now() });
    return id;
  }
  async function imageUrl(id) {
    if (!id) return null;
    if (imageUrls.has(id)) return imageUrls.get(id);
    const row = await DB.get('receipts', id);
    if (!row || !row.blob) return null;
    const url = URL.createObjectURL(row.blob);
    imageUrls.set(id, url);
    return url;
  }
  function learnStore(store, category) {
    const key = Cat.storeKey(store);
    if (!key || key.length < 2) return;
    state.settings.storeRules[key] = category;
    state.settings.storeNames[key] = String(store).trim().slice(0, 60);
  }

  // ---------- 期間（年度・月） ----------
  function fyOf(dateStr) {
    const [y, m] = dateStr.split('-').map(Number);
    return m >= state.settings.fyStart ? y : y - 1;
  }
  function fyLabel(fy) {
    return state.settings.fyStart === 1 ? `${fy}年` : `${fy}年度`;
  }
  function fyRange(fy) {
    const s = state.settings.fyStart;
    const start = `${fy}-${pad(s)}-01`;
    const endD = new Date(fy + 1, s - 1, 0);
    const end = `${endD.getFullYear()}-${pad(endD.getMonth() + 1)}-${pad(endD.getDate())}`;
    return { start, end };
  }
  function periodRange(p) {
    const v = p || state.period;
    if (v === 'all') return null;
    if (v.startsWith('fy:')) return fyRange(parseInt(v.slice(3), 10));
    if (v.startsWith('m:')) {
      const [y, m] = v.slice(2).split('-').map(Number);
      const endD = new Date(y, m, 0);
      return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(endD.getDate())}` };
    }
    return null;
  }
  function periodLabel(p) {
    const v = p || state.period;
    if (v === 'all') return '全期間';
    if (v.startsWith('fy:')) return fyLabel(parseInt(v.slice(3), 10));
    const [y, m] = v.slice(2).split('-').map(Number);
    return `${y}年${m}月`;
  }
  function inPeriod(e, p) {
    const r = periodRange(p);
    return !r || (e.date >= r.start && e.date <= r.end);
  }
  function periodSelectHtml(id) {
    const fys = new Set([fyOf(todayStr())]);
    state.entries.forEach((e) => fys.add(fyOf(e.date)));
    const curFy = state.period.startsWith('fy:') ? parseInt(state.period.slice(3), 10) : state.period.startsWith('m:') ? fyOf(state.period.slice(2) + '-01') : fyOf(todayStr());
    fys.add(curFy);
    let html = `<select id="${id}" class="period-select" aria-label="期間">`;
    Array.from(fys)
      .sort((a, b) => b - a)
      .forEach((fy) => {
        const r = fyRange(fy);
        html += `<option value="fy:${fy}">${fyLabel(fy)}（${r.start.slice(0, 7).replace('-', '/')}〜${r.end.slice(0, 7).replace('-', '/')}）</option>`;
        if (fy === curFy) {
          const s = state.settings.fyStart;
          for (let i = 0; i < 12; i++) {
            const d = new Date(fy, s - 1 + i, 1);
            const v = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
            html += `<option value="m:${v}">　${d.getFullYear()}年${d.getMonth() + 1}月</option>`;
          }
        }
      });
    html += `<option value="all">全期間</option></select>`;
    return html;
  }
  function bindPeriodSelect(id) {
    const sel = $('#' + id);
    if (!sel) return;
    sel.value = state.period;
    sel.addEventListener('change', () => {
      state.period = sel.value;
      render();
    });
  }

  // ---------- 集計 ----------
  // 「集計から除外」にした記録は、金額を 0 として数える（帳簿には残す）
  const counted = (e) => !e.excluded;
  const amt = (e) => (e.excluded ? 0 : Number(e.amount) || 0);
  const signed = (e) => (e.type === 'income' ? 1 : -1) * amt(e);
  function sorted(entries, order) {
    const key = (e) => e.date + ' ' + (e.time || '');
    const list = entries.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : (a.createdAt || 0) - (b.createdAt || 0)));
    return order === 'desc' ? list.reverse() : list;
  }
  function carryOver(p) {
    const r = periodRange(p);
    let bal = Number(state.settings.openingBalance) || 0;
    if (r) state.entries.forEach((e) => e.date < r.start && (bal += signed(e)));
    return bal;
  }
  function summarize(p) {
    const list = state.entries.filter((e) => inPeriod(e, p) && counted(e));
    const sum = { income: 0, expense: 0, byCat: { income: {}, expense: {} }, count: { income: {}, expense: {} }, list };
    list.forEach((e) => {
      const t = e.type === 'income' ? 'income' : 'expense';
      const a = Number(e.amount) || 0;
      sum[t] += a;
      sum.byCat[t][e.category] = (sum.byCat[t][e.category] || 0) + a;
      sum.count[t][e.category] = (sum.count[t][e.category] || 0) + 1;
    });
    sum.carry = carryOver(p);
    sum.balance = sum.carry + sum.income - sum.expense;
    return sum;
  }
  function runningBalances() {
    const map = new Map();
    let bal = Number(state.settings.openingBalance) || 0;
    sorted(state.entries, 'asc').forEach((e) => {
      bal += signed(e);
      map.set(e.id, bal);
    });
    return map;
  }
  function catColor(name, type) {
    return Cat.colorOf(name, state.settings.categories[type] || []);
  }
  function chip(name, type) {
    return `<span class="chip" style="--c:${catColor(name, type)}">${esc(name)}</span>`;
  }

  // ---------- 画面切り替え ----------
  const VIEWS = ['home', 'scan', 'ledger', 'input', 'receipts', 'settings'];
  function go(view) {
    if (!VIEWS.includes(view)) view = 'home';
    if (state.select.view !== view) endSelect(true);
    if (location.hash !== '#' + view) history.pushState(null, '', '#' + view);
    state.view = view;
    render();
    window.scrollTo(0, 0);
  }
  function render() {
    $('#team-name').textContent = state.settings.teamName || 'クラブ会計';
    document.title = (state.settings.teamName ? state.settings.teamName + ' ' : '') + 'クラブ会計';
    $$('.tab').forEach((t) => {
      const on = t.dataset.view === state.view;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    VIEWS.forEach((v) => ($('#view-' + v).hidden = v !== state.view));
    if (state.view === 'home') renderHome();
    if (state.view === 'scan') renderScanHeader();
    if (state.view === 'ledger') renderLedger();
    if (state.view === 'input') renderInput();
    if (state.view === 'receipts') renderReceipts();
    if (state.view === 'settings') renderSettings();
  }

  // ---------- ホーム ----------
  function bars(byCat, type, total) {
    const cats = Object.keys(byCat).sort((a, b) => byCat[b] - byCat[a]);
    if (!cats.length) return `<p class="muted">まだ記録がありません</p>`;
    return `<ul class="bars">${cats
      .map((c) => {
        const pct = total ? Math.round((byCat[c] / total) * 1000) / 10 : 0;
        return `<li><div class="bar-label">${chip(c, type)}<span class="bar-amount">${yen(byCat[c])}<small>${pct}%</small></span></div>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.max(pct, 1)}%;background:${catColor(c, type)}"></div></div></li>`;
      })
      .join('')}</ul>`;
  }
  function monthChart() {
    let months = [];
    let fy;
    if (state.period.startsWith('fy:')) fy = parseInt(state.period.slice(3), 10);
    else if (state.period.startsWith('m:')) fy = fyOf(state.period.slice(2) + '-01');
    if (fy != null) {
      for (let i = 0; i < 12; i++) {
        const d = new Date(fy, state.settings.fyStart - 1 + i, 1);
        months.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
      }
    } else {
      const now = new Date();
      for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        months.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
      }
    }
    const data = months.map((m) => {
      let inc = 0;
      let exp = 0;
      state.entries.forEach((e) => {
        if (e.date.slice(0, 7) !== m || !counted(e)) return;
        if (e.type === 'income') inc += Number(e.amount) || 0;
        else exp += Number(e.amount) || 0;
      });
      return { m, inc, exp };
    });
    const max = Math.max(1, ...data.map((d) => Math.max(d.inc, d.exp)));
    return `<div class="month-chart" role="img" aria-label="月ごとの収入と支出">${data
      .map(
        (d) => `<button class="mc-col" data-month="${d.m}" title="${d.m.replace('-', '年')}月 収入 ${yen(d.inc)} / 支出 ${yen(d.exp)}">
        <div class="mc-bars"><div class="mc-bar inc" style="height:${(d.inc / max) * 100}%"></div><div class="mc-bar exp" style="height:${(d.exp / max) * 100}%"></div></div>
        <div class="mc-label">${parseInt(d.m.slice(5), 10)}月</div></button>`
      )
      .join('')}</div>
      <div class="legend"><span><i class="dot inc"></i>収入</span><span><i class="dot exp"></i>支出</span><span class="muted">月を押すとその月の帳簿を表示</span></div>`;
  }
  function entryRows(list, opts) {
    const o = opts || {};
    const bal = o.balance ? runningBalances() : null;
    const dup = dupGroups();
    return list
      .map((e) => {
        const isInc = e.type === 'income';
        return `<tr class="entry-row${o.select && state.select.ids.has(e.id) ? ' sel' : ''}${e.excluded ? ' excluded' : ''}" data-id="${esc(e.id)}" tabindex="0">
          ${o.select ? selCell(e.id) : ''}<td class="nowrap c-date">${fmtDate(e.date)}${timeHtml(e)}</td>
          <td class="c-cat">${chip(e.category, isInc ? 'income' : 'expense')}</td>
          <td class="desc"><div>${esc(e.payee || '')}${entryBadges(e, dup)}</div>${e.memo ? `<div class="muted small">${esc(e.memo)}</div>` : ''}</td>
          <td class="num inc">${isInc ? yen(e.amount) : ''}</td>
          <td class="num exp">${isInc ? '' : yen(e.amount)}</td>
          ${bal ? `<td class="num c-bal">${e.excluded ? '' : yen(bal.get(e.id))}</td>` : ''}
          <td class="center c-rc">${e.receiptId ? '<span title="レシートあり" aria-label="レシートあり">📎</span>' : ''}</td>
        </tr>`;
      })
      .join('');
  }
  // ---------- 選んで削除 ----------
  function selecting() {
    return state.select.view && state.select.view === state.view;
  }
  function selCell(id) {
    return `<td class="c-sel"><span class="checkbox${state.select.ids.has(id) ? ' on' : ''}" aria-hidden="true"></span></td>`;
  }
  function startSelect() {
    state.select = { view: state.view, ids: new Set(), visible: [] };
    render();
  }
  function endSelect(quiet) {
    state.select = { view: null, ids: new Set(), visible: [] };
    if (!quiet) render();
  }
  function toggleSelect(id, el) {
    const s = state.select.ids;
    if (s.has(id)) s.delete(id);
    else s.add(id);
    if (el) {
      el.classList.toggle('sel', s.has(id));
      const box = $('.checkbox', el);
      if (box) box.classList.toggle('on', s.has(id));
      el.setAttribute('aria-pressed', s.has(id) ? 'true' : 'false');
    }
    updateSelectBar();
  }
  /** 一覧の上に出す「選んで削除」のボタン、または選んでいる最中の操作バー */
  function selectBarHtml(visibleIds) {
    if (!selecting()) {
      return visibleIds.length ? `<button class="btn" data-sel="start">🗑 選んで削除</button>` : '';
    }
    state.select.visible = visibleIds;
    return '';
  }
  function selectPanelHtml() {
    if (!selecting()) return '';
    return `<div class="select-bar" role="region" aria-label="選んで削除">
      <span class="sel-count"></span>
      <button class="btn small" data-sel="all"></button>
      <span class="spacer"></span>
      <button class="btn small" data-sel="cancel">やめる</button>
      <button class="btn small danger" data-sel="delete">🗑 削除</button>
    </div>`;
  }
  function updateSelectBar() {
    const bar = $('.select-bar');
    if (!bar) return;
    const s = state.select;
    // 絞り込みで見えなくなったものは数えない
    const vis = new Set(s.visible);
    Array.from(s.ids).forEach((id) => vis.has(id) || s.ids.delete(id));
    const n = s.ids.size;
    $('.sel-count', bar).textContent = n ? `${n}件を選んでいます` : '消したい記録を押して選んでください';
    const all = $('[data-sel=all]', bar);
    const allOn = s.visible.length > 0 && n === s.visible.length;
    all.textContent = allOn ? '選ぶのをやめる' : `表示中の${s.visible.length}件をすべて選ぶ`;
    all.dataset.on = allOn ? '1' : '';
    $('[data-sel=delete]', bar).disabled = !n;
    $('[data-sel=delete]', bar).textContent = n ? `🗑 ${n}件を削除` : '🗑 削除';
  }
  function bindSelect(root) {
    const start = $('[data-sel=start]', root);
    if (start) start.addEventListener('click', startSelect);
    const bar = $('.select-bar', root);
    if (!bar) return;
    $('[data-sel=cancel]', bar).addEventListener('click', () => endSelect());
    $('[data-sel=all]', bar).addEventListener('click', (ev) => {
      const s = state.select;
      s.ids = ev.currentTarget.dataset.on ? new Set() : new Set(s.visible);
      $$('[data-id]', root).forEach((el) => {
        const on = s.ids.has(el.dataset.id);
        el.classList.toggle('sel', on);
        const box = $('.checkbox', el);
        if (box) box.classList.toggle('on', on);
      });
      updateSelectBar();
    });
    $('[data-sel=delete]', bar).addEventListener('click', async () => {
      const ids = Array.from(state.select.ids);
      if (!ids.length) return;
      // render() の中で選択が消えないよう、確認のあいだは選んだままにする
      if (await confirmAndDelete(ids)) endSelect();
    });
    updateSelectBar();
  }

  function bindEntryRows(root) {
    $$('.entry-row', root).forEach((row) => {
      const open = () => (selecting() ? toggleSelect(row.dataset.id, row) : openEditor(row.dataset.id));
      row.addEventListener('click', open);
      row.addEventListener('keydown', (ev) => (ev.key === 'Enter' ? open() : null));
    });
  }
  function renderHome() {
    const el = $('#view-home');
    if (!state.entries.length) {
      el.innerHTML = `
        <div class="welcome card">
          <h2>ようこそ！ クラブの会計をはじめましょう</h2>
          <ol class="steps">
            <li><b>設定</b>でチーム名と、今の残高（前年度からの繰越金）を入れます。</li>
            <li><b>レシート読み取り</b>で、レシートの写真を選びます。日付・お店・金額を読み取り、ジャンルを自動で仕分けます。</li>
            <li>会費などの<b>収入</b>は「手入力」から記録します。</li>
          </ol>
          <div class="btn-row">
            <button class="btn primary big" data-go="scan">📷 レシートを読み取る</button>
            <button class="btn big" data-go="input">✏️ 収入を記録する</button>
            <button class="btn big" data-go="settings">⚙️ 設定をする</button>
          </div>
          <p class="muted small">${storageNote()}</p>
        </div>`;
      $$('[data-go]', el).forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
      return;
    }
    const s = summarize();
    const recent = sorted(state.entries, 'desc').slice(0, 5);
    const needBackup = !state.settings.lastBackup || Date.now() - state.settings.lastBackup > 30 * 864e5;
    el.innerHTML = `
      <div class="toolbar">
        <label>期間 ${periodSelectHtml('home-period')}</label>
        <span class="spacer"></span>
        <button class="btn" id="print-report">🖨️ 収支報告書を印刷</button>
      </div>
      ${needBackup ? `<div class="notice">💾 しばらくバックアップを保存していません。<a href="#settings" data-go="settings">設定</a>から保存しておくと安心です。</div>` : ''}
      ${dupNoticeHtml(dupGroups(), () => true)}
      <div class="cards">
        <div class="stat"><div class="stat-label">前期からの繰越</div><div class="stat-value">${yen(s.carry)}</div></div>
        <div class="stat inc"><div class="stat-label">収入</div><div class="stat-value">${yen(s.income)}</div></div>
        <div class="stat exp"><div class="stat-label">支出</div><div class="stat-value">${yen(s.expense)}</div></div>
        <div class="stat bal"><div class="stat-label">残高</div><div class="stat-value">${yen(s.balance)}</div></div>
      </div>
      <div class="grid2">
        <div class="card"><h3>支出のジャンル別（${esc(periodLabel())}）</h3>${bars(s.byCat.expense, 'expense', s.expense)}</div>
        <div class="card"><h3>収入の内訳（${esc(periodLabel())}）</h3>${bars(s.byCat.income, 'income', s.income)}</div>
      </div>
      <div class="card"><h3>月ごとの収支</h3>${monthChart()}</div>
      <div class="card">
        <div class="card-head"><h3>最近の記録</h3><button class="btn small" data-go="ledger">帳簿をすべて見る</button></div>
        <div class="table-wrap"><table class="ledger"><thead><tr><th>日付</th><th>ジャンル</th><th>内容</th><th class="num">収入</th><th class="num">支出</th><th></th></tr></thead>
        <tbody>${entryRows(recent)}</tbody></table></div>
      </div>`;
    bindPeriodSelect('home-period');
    bindDupNotice(el);
    $$('[data-go]', el).forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.preventDefault();
        go(b.dataset.go);
      })
    );
    $('#print-report').addEventListener('click', printReportDialog);
    $$('.mc-col', el).forEach((c) =>
      c.addEventListener('click', () => {
        state.period = 'm:' + c.dataset.month;
        go('ledger');
      })
    );
    bindEntryRows(el);
  }

  // ---------- 同じレシートの重複 ----------
  function normPayee(s) {
    return String(s || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s・･\-ー_.,、。()（）「」『』【】]/g, '');
  }
  /** 2つの記録が「同じレシート」らしいか（同じ写真か、支出で日付・金額・お店・時刻が食い違わない） */
  function sameReceipt(a, b) {
    if (a === b || (a.id && a.id === b.id)) return false;
    if (a.type === 'income' || b.type === 'income') return false;
    if (a.imageHash && b.imageHash && a.imageHash === b.imageHash) return true;
    if (a.date !== b.date || Number(a.amount) !== Number(b.amount) || !(Number(a.amount) > 0)) return false;
    if (a.time && b.time && a.time !== b.time) return false;
    const pa = normPayee(a.payee);
    const pb = normPayee(b.payee);
    return !(pa && pb && pa !== pb);
  }
  /** 重複している記録のまとまりを探す。「重複ではない」にした組どうしは数えない */
  function dupGroups() {
    const ex = state.entries.filter((e) => e.type !== 'income');
    const parent = new Map(ex.map((e) => [e.id, e.id]));
    const root = (id) => {
      while (parent.get(id) !== id) id = parent.get(id);
      return id;
    };
    const buckets = new Map();
    const put = (k, e) => (buckets.get(k) || buckets.set(k, []).get(k)).push(e);
    ex.forEach((e) => {
      put('d:' + e.date + '|' + Number(e.amount), e);
      if (e.imageHash) put('h:' + e.imageHash, e);
    });
    buckets.forEach((list) => {
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          if (a.dupOk && b.dupOk) continue;
          if (sameReceipt(a, b)) parent.set(root(a.id), root(b.id));
        }
    });
    const groups = new Map();
    ex.forEach((e) => {
      const r = root(e.id);
      (groups.get(r) || groups.set(r, []).get(r)).push(e);
    });
    const all = Array.from(groups.values())
      .filter((g) => g.length > 1)
      .map((g) => sorted(g, 'asc').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)));
    const byId = new Map();
    all.forEach((g) => g.forEach((e) => byId.set(e.id, g)));
    // まだ2件以上が集計に入っている組だけが「要確認」
    const open = all.filter((g) => g.filter(counted).length > 1);
    const openIds = new Set();
    open.forEach((g) => g.forEach((e) => counted(e) && openIds.add(e.id)));
    return { all, open, byId, openIds };
  }
  function entryBadges(e, dup) {
    let b = '';
    if (e.excluded) b += '<span class="badge excl" title="合計に入れていません">集計から除外</span>';
    else if (dup && dup.openIds.has(e.id)) b += '<span class="badge dup" title="同じ内容の記録がほかにもあります">重複?</span>';
    return b;
  }
  function timeHtml(e) {
    return e.time ? ` <span class="c-time">${esc(e.time)}</span>` : '';
  }
  /** 残す1件を選ぶ：集計に入っているもの → レシート画像があるもの → 先に登録したもの */
  function keeperOf(g) {
    return g.slice().sort((a, b) => (counted(b) - counted(a)) || (!!b.receiptId - !!a.receiptId) || (a.createdAt || 0) - (b.createdAt || 0))[0];
  }
  function dupNoticeHtml(dup, inView) {
    const n = dup.open.filter((g) => g.some(inView)).length;
    if (!n) return '';
    return `<div class="notice dup-notice">⚠️ 同じレシートが2回以上登録されているようです（${n}組）。
      <button class="btn small" data-act="dup-open">確かめる</button></div>`;
  }
  function bindDupNotice(el) {
    const b = $('[data-act=dup-open]', el);
    if (b) b.addEventListener('click', () => openDupDialog());
  }
  async function updateEntries(list, patch) {
    for (const e of list) await saveEntry(Object.assign({}, e, patch));
  }
  function openDupDialog(onlyId) {
    const dup = dupGroups();
    let groups = dup.all.filter((g) => g.filter(counted).length > 1 || (onlyId && g.some((e) => e.id === onlyId)));
    if (onlyId) groups = groups.filter((g) => g.some((e) => e.id === onlyId));
    const body = $('#modal-body');
    const rowHtml = (e, keep) => `<tr class="${e.excluded ? 'excluded' : ''}">
        <td class="nowrap">${fmtDate(e.date)}${timeHtml(e)}</td>
        <td class="desc"><div>${esc(e.payee || '（お店名なし）')}</div><div class="muted small">${esc(e.category)}${e.receiptId ? '・📎画像あり' : ''}${
          e.createdAt ? `・${esc(fmtStamp(e.createdAt))} に登録` : ''
        }</div></td>
        <td class="num">${yen(e.amount)}</td>
        <td class="nowrap">${e.excluded ? '<span class="badge excl">除外中</span>' : keep ? '<span class="badge keep">残す候補</span>' : ''}
          <button class="link-btn" data-open="${esc(e.id)}">開く</button></td></tr>`;
    body.innerHTML = `
      <div class="modal-head"><h2>同じレシートの確認</h2><span class="spacer"></span><button class="icon-btn" data-act="close" aria-label="閉じる">✕</button></div>
      ${
        groups.length
          ? `<p class="muted small">日付・金額・お店（時刻があれば時刻も）が同じ記録や、同じ写真から作った記録をまとめています。1件だけ残して、ほかを削除するか集計から除外してください。別々の買い物なら「重複ではない」を押します。</p>
        ${groups
          .map((g, i) => {
            const keep = keeperOf(g);
            const extra = g.filter((e) => e !== keep);
            return `<div class="dup-group card" data-g="${i}">
              <div class="table-wrap"><table class="ledger compact"><tbody>${g.map((e) => rowHtml(e, e === keep)).join('')}</tbody></table></div>
              <div class="btn-row wrap">
                <button class="btn small danger" data-do="delete" data-g="${i}">「残す候補」以外の${extra.length}件を削除</button>
                <button class="btn small" data-do="exclude" data-g="${i}">「残す候補」以外を集計から除外</button>
                <button class="btn small" data-do="notdup" data-g="${i}">重複ではない</button>
              </div></div>`;
          })
          .join('')}`
          : '<div class="empty">確かめが必要な重複はありません。</div>'
      }
      <div class="btn-row"><button class="btn" data-act="close">閉じる</button></div>`;
    $$('[data-act=close]', body).forEach((b) => b.addEventListener('click', closeModal));
    $$('[data-open]', body).forEach((b) => b.addEventListener('click', () => openEditor(b.dataset.open)));
    $$('[data-do]', body).forEach((b) =>
      b.addEventListener('click', async () => {
        const g = groups[+b.dataset.g];
        const keep = keeperOf(g);
        const extra = g.filter((e) => e !== keep);
        if (b.dataset.do === 'delete') {
          if (!(await confirmAndDelete(extra.map((e) => e.id)))) return;
        } else if (b.dataset.do === 'exclude') {
          await updateEntries(extra, { excluded: true });
          await updateEntries([keep], { excluded: false });
          toast(`${extra.length}件を集計から除外しました`);
        } else {
          await updateEntries(g, { dupOk: true });
          toast('重複ではないものとして覚えました');
        }
        render();
        openDupDialog(onlyId);
      })
    );
    if (!modal().open) modal().showModal();
  }
  function fmtStamp(ms) {
    const t = new Date(ms);
    return `${t.getMonth() + 1}/${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
  }

  // ---------- 帳簿 ----------
  function ledgerList() {
    const f = state.ledger;
    const q = f.q.trim().normalize('NFKC').toLowerCase();
    return state.entries.filter((e) => {
      if (!inPeriod(e)) return false;
      if (f.type !== 'all' && e.type !== f.type) return false;
      if (f.category && e.category !== f.category) return false;
      if (q) {
        const hay = [e.payee, e.memo, e.category, (e.items || []).map((i) => i.name).join(' '), String(e.amount)]
          .join(' ')
          .normalize('NFKC')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }
  function renderLedger() {
    const el = $('#view-ledger');
    const f = state.ledger;
    const cats = Array.from(new Set([...state.settings.categories.expense, ...state.settings.categories.income]));
    const list = ledgerList();
    const sel = selecting();
    const selTop = selectBarHtml(list.map((e) => e.id));
    const inc = list.filter((e) => e.type === 'income').reduce((a, e) => a + amt(e), 0);
    const exp = list.filter((e) => e.type !== 'income').reduce((a, e) => a + amt(e), 0);
    const nCounted = list.filter(counted).length;
    const nExcl = list.length - nCounted;
    const dup = dupGroups();
    let body = '';
    if (!list.length) {
      body = `<div class="empty">この条件の記録はありません。</div>`;
    } else if (!f.group) {
      body = `<div class="table-wrap"><table class="ledger"><thead><tr>${sel ? '<th class="c-sel"></th>' : ''}<th>日付</th><th>ジャンル</th><th>内容</th><th class="num">収入</th><th class="num">支出</th><th class="num">残高</th><th></th></tr></thead>
        <tbody>${entryRows(sorted(list, f.order), { balance: true, select: sel })}</tbody>
        <tfoot><tr><td colspan="${sel ? 4 : 3}">合計（${nCounted}件${nExcl ? `・除外${nExcl}件は含まない` : ''}）</td><td class="num inc">${yen(inc)}</td><td class="num exp">${yen(exp)}</td><td colspan="2"></td></tr></tfoot></table></div>`;
    } else {
      ['income', 'expense'].forEach((type) => {
        const ofType = list.filter((e) => (type === 'income' ? e.type === 'income' : e.type !== 'income'));
        if (!ofType.length) return;
        const order = state.settings.categories[type];
        const groups = {};
        ofType.forEach((e) => (groups[e.category] = groups[e.category] || []).push(e));
        const names = Object.keys(groups).sort((a, b) => {
          const ia = order.indexOf(a);
          const ib = order.indexOf(b);
          return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        });
        const total = ofType.reduce((a, e) => a + amt(e), 0);
        body += `<h3 class="group-title ${type}">${type === 'income' ? '収入' : '支出'}　${yen(total)}</h3>`;
        names.forEach((name) => {
          const g = sorted(groups[name], f.order);
          const sum = g.reduce((a, e) => a + amt(e), 0);
          body += `<details class="group" open><summary>${chip(name, type)}<span class="muted">${g.filter(counted).length}件</span><span class="group-sum">${yen(sum)}</span></summary>
            <div class="table-wrap"><table class="ledger compact"><tbody>${g
              .map(
                (e) => `<tr class="entry-row${sel && state.select.ids.has(e.id) ? ' sel' : ''}${e.excluded ? ' excluded' : ''}" data-id="${esc(e.id)}" tabindex="0">${sel ? selCell(e.id) : ''}<td class="nowrap c-date">${fmtDate(e.date)}${timeHtml(e)}</td>
                <td class="desc"><div>${esc(e.payee || '')}${entryBadges(e, dup)}</div>${e.memo ? `<div class="muted small">${esc(e.memo)}</div>` : ''}</td>
                <td class="num c-amt">${yen(e.amount)}</td><td class="center c-rc">${e.receiptId ? '📎' : ''}</td></tr>`
              )
              .join('')}</tbody></table></div></details>`;
        });
      });
    }
    el.innerHTML = `
      <h2>帳簿</h2>
      <div class="toolbar wrap">
        <label>期間 ${periodSelectHtml('ledger-period')}</label>
        <label>種類 <select id="lg-type"><option value="all">すべて</option><option value="income">収入</option><option value="expense">支出</option></select></label>
        <label>ジャンル <select id="lg-cat"><option value="">すべて</option>${cats.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>
        <label class="grow">検索 <input type="search" id="lg-q" placeholder="お店・メモ・品目・金額" value="${esc(f.q)}"></label>
      </div>
      <div class="toolbar">
        <div class="seg" role="group" aria-label="表示方法">
          <button class="${f.group ? '' : 'on'}" data-group="0">日付順</button>
          <button class="${f.group ? 'on' : ''}" data-group="1">ジャンル別に仕分け</button>
        </div>
        <select id="lg-order" aria-label="並び順"><option value="asc">古い順</option><option value="desc">新しい順</option></select>
        <span class="spacer"></span>
        ${selTop}
        <button class="btn" id="lg-sheet">🔍 Excelで見る</button>
        <button class="btn primary" id="lg-xlsx">📊 Excelでダウンロード</button>
        <button class="btn" id="lg-csv">📄 CSV</button>
      </div>
      ${sel ? '' : dupNoticeHtml(dup, (e) => inPeriod(e))}
      <div class="summary-line">${nCounted}件${nExcl ? `（ほかに集計から除外 ${nExcl}件）` : ''}　収入 <b class="inc">${yen(inc)}</b>　支出 <b class="exp">${yen(exp)}</b>　差引 <b>${yen(inc - exp)}</b>${
        list.length && !sel ? '<span class="muted small hint-inline">記録を押すと編集・削除できます</span>' : ''
      }</div>
      ${selectPanelHtml()}
      ${body}`;
    bindPeriodSelect('ledger-period');
    bindDupNotice(el);
    $('#lg-type').value = f.type;
    $('#lg-cat').value = f.category;
    $('#lg-order').value = f.order;
    $('#lg-type').addEventListener('change', (ev) => ((f.type = ev.target.value), renderLedger()));
    $('#lg-cat').addEventListener('change', (ev) => ((f.category = ev.target.value), renderLedger()));
    $('#lg-order').addEventListener('change', (ev) => ((f.order = ev.target.value), renderLedger()));
    const q = $('#lg-q');
    q.addEventListener('input', () => {
      f.q = q.value;
      clearTimeout(renderLedger.t);
      renderLedger.t = setTimeout(() => {
        renderLedger();
        const nq = $('#lg-q');
        nq.focus();
        nq.setSelectionRange(nq.value.length, nq.value.length);
      }, 250);
    });
    $$('[data-group]', el).forEach((b) => b.addEventListener('click', () => ((f.group = b.dataset.group === '1'), renderLedger())));
    $('#lg-csv').addEventListener('click', () => exportCsv(sorted(list, 'asc')));
    $('#lg-xlsx').addEventListener('click', () => exportXlsx(sorted(list, 'asc'), state.period, ledgerFilterLabel()));
    $('#lg-sheet').addEventListener('click', () => showSheets(sorted(list, 'asc'), state.period, ledgerFilterLabel()));
    bindEntryRows(el);
    bindSelect(el);
  }

  // ---------- 品目の編集（読み取り画面と編集画面で共通） ----------
  function itemsEditorHtml(items) {
    return `<div class="items">
      <div class="items-head"><span>品目（任意）</span><button type="button" class="btn small" data-act="add-item">＋ 品目を追加</button></div>
      <div class="items-rows">${(items || []).map(itemRowHtml).join('')}</div>
      <div class="items-foot muted small"></div>
    </div>`;
  }
  function itemRowHtml(it) {
    return `<div class="item-row"><input type="text" class="it-name" placeholder="品名" value="${esc(it ? it.name : '')}" aria-label="品名">
      <input type="text" inputmode="numeric" class="it-price" placeholder="金額" value="${it && it.price ? esc(it.price) : ''}" aria-label="品目の金額">
      <button type="button" class="icon-btn" data-act="del-item" aria-label="この品目を消す">✕</button></div>`;
  }
  function readItems(root) {
    return $$('.item-row', root)
      .map((r) => ({ name: $('.it-name', r).value.trim(), price: toInt($('.it-price', r).value) }))
      .filter((i) => i.name || i.price);
  }
  function bindItemsEditor(root, getAmountInput) {
    const update = () => {
      const items = readItems(root);
      const foot = $('.items-foot', root);
      if (!items.length) {
        foot.innerHTML = '';
        return;
      }
      const sum = items.reduce((a, i) => a + i.price, 0);
      const amt = toInt(getAmountInput().value);
      if (amt && sum !== amt) {
        foot.innerHTML = `品目の合計 ${yen(sum)}（金額 ${yen(amt)} と違います。割引・税・読み取りの違いかもしれません）
          <button type="button" class="link-btn" data-act="use-sum">品目の合計を金額にする</button>`;
      } else foot.textContent = `品目の合計 ${yen(sum)}`;
    };
    root.addEventListener('click', (ev) => {
      const act = ev.target.dataset && ev.target.dataset.act;
      if (act === 'add-item') {
        $('.items-rows', root).insertAdjacentHTML('beforeend', itemRowHtml(null));
        const rows = $$('.item-row', root);
        $('.it-name', rows[rows.length - 1]).focus();
        update();
      } else if (act === 'del-item') {
        ev.target.closest('.item-row').remove();
        update();
      } else if (act === 'use-sum') {
        getAmountInput().value = readItems(root).reduce((a, i) => a + i.price, 0);
        getAmountInput().dispatchEvent(new Event('input', { bubbles: true }));
        update();
      }
    });
    root.addEventListener('input', update);
    getAmountInput().addEventListener('input', update);
    update();
    return update;
  }
  function categoryOptions(type, selected) {
    const list = state.settings.categories[type].slice();
    if (selected && !list.includes(selected)) list.push(selected);
    return list.map((c) => `<option ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('');
  }
  /** 写真ファイルの中身から作る目印（同じ写真をもう一度選んだときに気づくため。暗号用ではない） */
  async function fileHash(file) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let h1 = 0xdeadbeef ^ bytes.length;
      let h2 = 0x41c6ce57 ^ bytes.length;
      for (let i = 0; i < bytes.length; i++) {
        h1 = Math.imul(h1 ^ bytes[i], 2654435761);
        h2 = Math.imul(h2 ^ bytes[i], 1597334677);
      }
      h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
      h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
      return bytes.length.toString(36) + '-' + (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
    } catch (e) {
      return '';
    }
  }
  /** 読み取り中のレシートが、登録済みの記録やほかの読み取り結果と同じらしいか */
  function scanDuplicate(item, entriesOnly) {
    const d = item.data;
    if (!d) return null;
    const me = { type: 'expense', date: d.date, time: d.time || '', amount: toInt(d.amount), payee: d.store, imageHash: item.hash || '' };
    const saved = state.entries.find((e) => sameReceipt(me, e));
    if (saved) return { entry: saved, samePhoto: !!(me.imageHash && saved.imageHash === me.imageHash) };
    if (entriesOnly) return null;
    const other = state.scan.find(
      (s) =>
        s !== item &&
        s.status === 'done' &&
        s.data &&
        sameReceipt(me, { id: s.id, type: 'expense', date: s.data.date, time: s.data.time || '', amount: toInt(s.data.amount), payee: s.data.store, imageHash: s.hash || '' })
    );
    if (other) return { scan: other, samePhoto: !!(me.imageHash && other.hash === me.imageHash) };
    return null;
  }
  function dupWarnHtml(item) {
    const dup = scanDuplicate(item);
    if (!dup) return '';
    if (dup.scan) {
      return `<div class="notice warn">⚠️ ${dup.samePhoto ? '同じ写真が2回選ばれています' : '同じ内容のレシートがこの画面にもう1枚あります'}。同じものなら、どちらかを「取り消す」で消してください。</div>`;
    }
    const e = dup.entry;
    return `<div class="notice warn">⚠️ ${dup.samePhoto ? 'この写真はすでに登録されています' : '同じレシートがすでに登録されているようです'}：${esc(fmtDate(e.date))}${e.time ? ' ' + esc(e.time) : ''} ${esc(
      e.payee || e.category
    )} ${yen(e.amount)}${e.excluded ? '（集計から除外中）' : ''}
      <div class="btn-row wrap"><button class="btn small" data-act="dup-see" data-id="${esc(e.id)}">登録済みの記録を見る</button><button class="btn small" data-act="dup-skip">保存しないで閉じる</button></div>
      <div class="muted small">別の買い物なら、そのまま保存してかまいません。</div></div>`;
  }

  // ---------- レシート読み取り ----------
  function renderScanHeader() {
    const pending = state.scan.filter((s) => s.status !== 'saved');
    $('#scan-actions').hidden = pending.filter((s) => s.status === 'done').length < 2;
    $('#scan-count').textContent = pending.length ? `確認待ち ${pending.length}枚` : '';
  }
  async function addFiles(files) {
    const imgs = Array.from(files).filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(f.name));
    if (!imgs.length) {
      toast('画像ファイルを選んでください');
      return;
    }
    for (const file of imgs) {
      const item = { id: DB.newId(), file, rotation: 0, status: 'queued', progress: 0, progressText: '順番待ち', data: null };
      state.scan.unshift(item);
      $('#scan-list').insertAdjacentHTML('afterbegin', `<div class="scan-card card" id="scan-${item.id}"></div>`);
      renderScanCard(item);
    }
    renderScanHeader();
    processQueue();
  }
  async function processQueue() {
    if (state.scanBusy) return;
    state.scanBusy = true;
    try {
      // 画面を開いたあとでキーが設定・変更されていることがあるので、読み取りの前に確かめ直す
      if (DB.mode === 'server') await DB.refresh();
      let item;
      while ((item = state.scan.slice().reverse().find((s) => s.status === 'queued'))) {
        await readReceipt(item);
      }
    } finally {
      state.scanBusy = false;
    }
  }
  function aiAvailable() {
    return !aiUnavailableReason();
  }
  /** AIを使わない理由（使えるときは空） */
  function aiUnavailableReason() {
    if (DB.mode !== 'server') return 'このページは Pi のサーバーを通さずに開いているため、AIは使えません。';
    if (!(DB.serverInfo && DB.serverInfo.ai)) return 'Pi に OpenAI の APIキーが設定されていないため、AIは使いませんでした（管理者が設定画面から入れられます）。';
    if (state.settings.useAI === false) return '設定で「AIで読み取る」をオフにしているため、AIは使いませんでした。';
    return '';
  }
  /** サーバー経由でAIに読み取ってもらう */
  async function callAnalyze(blob) {
    const ctl = new AbortController();
    const stop = setTimeout(() => ctl.abort(), 170000);
    try {
      const res = await fetch(DB.api('analyze'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: await blobToDataUrl(blob), categories: state.settings.categories.expense, today: todayStr() }),
        signal: ctl.signal,
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(r.error || `AIでの読み取りに失敗しました（${res.status}）。`);
      return r;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('AIの返事が来ませんでした（時間切れ）。');
      if (e instanceof TypeError) throw new Error('Pi のサーバーにつながりませんでした。');
      throw e;
    } finally {
      clearTimeout(stop);
    }
  }
  async function readWithAI(item, showProgress, blob) {
    showProgress('AIで読み取っています（10〜30秒ほど）', 0.2);
    let tick = 0.2;
    const timer = setInterval(() => showProgress('AIで読み取っています（10〜30秒ほど）', (tick = Math.min(0.92, tick + 0.02))), 800);
    let r;
    try {
      r = await callAnalyze(blob || item.blob);
    } finally {
      clearInterval(timer);
    }
    if (!r.isReceipt && !r.total && !r.store) throw new Error('AIはレシートを見つけられませんでした。');
    // 以前にこのお店で選んだジャンルがあれば、そちらを優先する
    const cats = state.settings.categories.expense;
    const rule = (state.settings.storeRules || {})[Cat.storeKey(r.store)];
    const learned = !!(rule && cats.includes(rule));
    let category = learned ? rule : r.category;
    if (!cats.includes(category)) category = Cat.guessCategory({ store: r.store, items: r.items || [], text: r.text || '' }, cats, state.settings.storeRules).category;
    item.data = {
      date: r.date || todayStr(),
      time: r.time || '',
      store: r.store || '',
      amount: r.total || '',
      category,
      memo: '',
      items: Array.isArray(r.items) ? r.items : [],
      text: r.text || '',
    };
    item.hints = { noDate: !r.date, noTotal: !r.total, learned, ai: true, reader: 'ai', readBy: 'AI（' + (r.model || 'GPT') + '）' };
    item.status = 'done';
    renderScanCard(item);
    renderScanHeader();
    return true;
  }
  async function readReceipt(item) {
    item.status = 'reading';
    item.progress = 0;
    item.progressText = '準備しています';
    item.error = null;
    renderScanCard(item);
    try {
      if (item.hash == null) item.hash = await fileHash(item.file);
      item.blob = await OCR.compress(item.file, item.rotation);
      if (item.url) URL.revokeObjectURL(item.url);
      item.url = URL.createObjectURL(item.blob);
      renderScanCard(item);
      const showProgress = (text, p) => {
        item.progressText = text;
        item.progress = p;
        const card = $('#scan-' + item.id);
        if (card) {
          const bar = $('.progress-fill', card);
          const label = $('.progress-text', card);
          if (bar) bar.style.width = Math.round(p * 100) + '%';
          if (label) label.textContent = text;
        }
      };
      const useAI = aiAvailable();
      // 写真からレシートの部分を切り抜き、まっすぐに直して、文字をくっきりさせる（OpenCV）
      let prep = null;
      try {
        const photo = await OCR.photoCanvas(item.file, item.rotation);
        prep = await Prep.prepare(photo, { onProgress: (t) => showProgress(t, 0.1) });
        if (item.prepUrl) URL.revokeObjectURL(item.prepUrl);
        item.prepUrl = URL.createObjectURL(await OCR.toJpeg(useAI ? prep.color : prep.ocr, 2000, 0.85));
      } catch (e) {
        console.warn('前処理に失敗しました', e);
      }
      // サーバーにAI（OpenAI）のキーが設定されていれば、まずAIで読み取る
      let aiNote = '';
      if (useAI) {
        try {
          const blob = prep ? await OCR.toJpeg(prep.color, 2000, 0.9) : item.blob;
          if (await readWithAI(item, showProgress, blob)) return;
        } catch (e) {
          console.warn(e);
          aiNote = (e && e.message ? e.message : 'AIで読み取れませんでした。') + ' 代わりにこの端末で読み取りました。';
        }
      } else {
        aiNote = DB.mode === 'server' ? aiUnavailableReason() : '';
      }
      const res = await OCR.recognize(item.blob, {
        canvas: prep ? prep.ocr : undefined,
        onProgress: (text, p, status) => showProgress(text, status === 'recognizing text' ? 0.3 + p * 0.7 : Math.min(0.3, p * 0.3)),
      });
      const parsed = Parser.parseReceipt(res.text);
      const guess = Cat.guessCategory(parsed, state.settings.categories.expense, state.settings.storeRules);
      item.data = {
        date: parsed.date || todayStr(),
        time: parsed.time || '',
        store: parsed.store,
        amount: parsed.total || '',
        category: guess.category,
        memo: '',
        items: parsed.items,
        text: res.text,
      };
      item.hints = {
        noDate: !parsed.date,
        noTotal: !parsed.total,
        learned: guess.learned,
        lowConf: res.confidence < 50,
        aiNote,
        reader: 'local',
        readBy: 'この端末（Tesseract' + (prep ? (prep.engine === 'opencv' ? '＋OpenCVで補正' : '＋簡易補正') : '') + '）',
      };
      item.status = 'done';
    } catch (e) {
      console.error(e);
      item.status = 'error';
      item.error = e && e.message ? e.message : '読み取りに失敗しました';
      if (!item.data) item.data = { date: todayStr(), time: '', store: '', amount: '', category: 'その他', memo: '', items: [], text: '' };
    }
    renderScanCard(item);
    renderScanHeader();
  }
  function renderScanCard(item) {
    const card = $('#scan-' + item.id);
    if (!card) return;
    if (item.status === 'saved') {
      card.classList.add('saved');
      card.innerHTML = `<div class="saved-line">✅ 保存しました：${fmtDate(item.saved.date)} ${esc(item.saved.payee)} ${yen(item.saved.amount)}（${esc(item.saved.category)}）
        <button class="link-btn" data-act="open">開く</button><button class="link-btn" data-act="hide">閉じる</button></div>`;
      $('[data-act=open]', card).addEventListener('click', () => openEditor(item.saved.id));
      $('[data-act=hide]', card).addEventListener('click', () => {
        card.remove();
        state.scan = state.scan.filter((s) => s !== item);
        renderScanHeader();
      });
      return;
    }
    const img = item.url ? `<img src="${item.url}" alt="レシートの画像" data-act="zoom">` : `<div class="img-placeholder">画像を準備中…</div>`;
    const reading = item.status === 'reading' || item.status === 'queued';
    let form = '';
    if (reading) {
      form = `<div class="reading"><div class="progress-text">${esc(item.progressText)}</div>
        <div class="progress"><div class="progress-fill" style="width:${Math.round(item.progress * 100)}%"></div></div>
        <p class="muted small">初めての読み取りは、準備に少し時間がかかります。</p></div>`;
    } else {
      const d = item.data;
      const h = item.hints || {};
      form = `
        ${item.error ? `<div class="notice error">⚠️ ${esc(item.error)} 内容を手で入力して保存することもできます。</div>` : ''}
        ${h.readBy ? `<div class="read-by ${h.reader === 'ai' ? 'ai' : 'local'}">${h.reader === 'ai' ? '🤖' : '📱'} 読み取り：${esc(h.readBy)}</div>` : ''}
        ${h.aiNote ? `<div class="notice">${esc(h.aiNote)}</div>` : ''}
        ${h.lowConf ? `<div class="notice">文字がはっきり読み取れなかったかもしれません。内容をよく確認してください。</div>` : ''}
        <div class="form-grid">
          <label>日付・時刻${h.noDate ? '<span class="hint">日付を読み取れなかったので今日です</span>' : ''}<span class="dt"><input type="date" class="f-date" value="${esc(
            d.date
          )}" required><input type="time" class="f-time" value="${esc(d.time || '')}" aria-label="時刻（任意）" title="時刻（任意）"></span></label>
          <label>金額（円）${h.noTotal ? '<span class="hint">読み取れませんでした</span>' : ''}<input type="text" inputmode="numeric" class="f-amount big-input" value="${esc(d.amount)}" placeholder="例: 1200" required></label>
          <label class="full">お店・支払先<input type="text" class="f-store" value="${esc(d.store)}" placeholder="例: スポーツショップ○○"></label>
          <label>ジャンル<span class="hint ok">${h.learned ? '以前の選択から自動で選びました' : h.ai ? 'AIが選びました' : '自動で選びました'}</span>
            <select class="f-cat">${categoryOptions('expense', d.category)}</select></label>
          <label>メモ<input type="text" class="f-memo" value="${esc(d.memo)}" placeholder="例: 練習用ボール"></label>
        </div>
        ${itemsEditorHtml(d.items)}
        <div class="dup-warn">${dupWarnHtml(item)}</div>
        <details class="raw"><summary>${h.ai ? 'AIが読み取った文字を見る' : '読み取った文字を見る'}</summary>${
          item.prepUrl ? `<p class="muted small">読み取りに使った画像（切り抜き・補正したもの）：</p><img class="prep-img" src="${item.prepUrl}" alt="読み取りに使った画像" data-act="zoom-prep">` : ''
        }<pre>${esc(d.text || '（なし）')}</pre></details>
        <div class="btn-row">
          <button class="btn primary" data-act="save">💾 保存する</button>
          <button class="btn" data-act="discard">取り消す</button>
        </div>`;
    }
    card.innerHTML = `
      <div class="scan-img">${img}
        <div class="img-actions">
          <button class="btn small" data-act="rotate" ${reading ? 'disabled' : ''}>↻ 回転して読み直す</button>
          <button class="btn small" data-act="reread" ${reading ? 'disabled' : ''}>もう一度読み取る</button>
        </div>
      </div>
      <div class="scan-form">${form}</div>`;
    const zoom = $('[data-act=zoom]', card);
    if (zoom) zoom.addEventListener('click', () => showImage(item.url));
    const zoomPrep = $('[data-act=zoom-prep]', card);
    if (zoomPrep) zoomPrep.addEventListener('click', () => showImage(item.prepUrl));
    $('[data-act=rotate]', card).addEventListener('click', () => {
      item.rotation = (item.rotation + 90) % 360;
      item.status = 'queued';
      renderScanCard(item);
      processQueue();
    });
    $('[data-act=reread]', card).addEventListener('click', () => {
      item.status = 'queued';
      renderScanCard(item);
      processQueue();
    });
    if (reading) return;
    const sync = () => {
      const d = item.data;
      d.date = $('.f-date', card).value;
      d.time = $('.f-time', card).value;
      d.amount = $('.f-amount', card).value;
      d.store = $('.f-store', card).value;
      d.category = $('.f-cat', card).value;
      d.memo = $('.f-memo', card).value;
      d.items = readItems(card);
      $('.dup-warn', card).innerHTML = dupWarnHtml(item);
    };
    card.addEventListener('input', sync);
    card.addEventListener('change', sync);
    bindItemsEditor($('.items', card), () => $('.f-amount', card));
    $('[data-act=save]', card).addEventListener('click', () => saveScan(item));
    const drop = () => {
      card.remove();
      state.scan = state.scan.filter((s) => s !== item);
      renderScanHeader();
      state.scan.forEach((s) => {
        const c = $('#scan-' + s.id + ' .dup-warn');
        if (c && s.status === 'done') c.innerHTML = dupWarnHtml(s);
      });
    };
    $('[data-act=discard]', card).addEventListener('click', () => {
      if (!confirm('この読み取り結果を取り消しますか？（保存されません）')) return;
      drop();
    });
    $('.dup-warn', card).addEventListener('click', (ev) => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'dup-see') openEditor(b.dataset.id);
      if (b.dataset.act === 'dup-skip') {
        drop();
        toast('保存せずに閉じました');
      }
    });
  }
  async function saveScan(item, quiet) {
    const d = item.data;
    const amount = toInt(d.amount);
    if (!d.date || amount <= 0) {
      if (!quiet) toast('日付と金額を入れてください');
      const card = $('#scan-' + item.id);
      if (card) $(amount <= 0 ? '.f-amount' : '.f-date', card).focus();
      return false;
    }
    const receiptId = item.blob ? await saveImage(item.blob) : null;
    const entry = {
      id: DB.newId(),
      type: 'expense',
      date: d.date,
      time: validTime(d.time),
      category: d.category,
      payee: d.store.trim(),
      amount,
      memo: d.memo.trim(),
      items: d.items.filter((i) => i.name || i.price),
      receiptId,
      ocrText: d.text || '',
      readBy: (item.hints && item.hints.readBy) || '',
      imageHash: item.hash || '',
    };
    await saveEntry(entry);
    if (entry.payee) {
      learnStore(entry.payee, entry.category);
      await saveSettings();
    }
    item.status = 'saved';
    item.saved = entry;
    renderScanCard(item);
    renderScanHeader();
    if (!quiet) toast('保存しました');
    return true;
  }

  // ---------- 手入力 ----------
  function renderInput() {
    const el = $('#view-input');
    const type = state.input.type;
    const isInc = type === 'income';
    const recent = sorted(state.entries.filter((e) => !e.ocrText), 'desc').slice(0, 5);
    el.innerHTML = `
      <h2>手入力</h2>
      <p class="lead">会費などの収入や、レシートのない支出を記録します。</p>
      <div class="seg big" role="group" aria-label="収入か支出か">
        <button class="${isInc ? 'on inc' : ''}" data-type="income">＋ 収入</button>
        <button class="${isInc ? '' : 'on exp'}" data-type="expense">− 支出</button>
      </div>
      <form class="card" id="input-form" autocomplete="off">
        <div class="form-grid">
          <label>日付・時刻<span class="dt"><input type="date" name="date" value="${todayStr()}" required><input type="time" name="time" aria-label="時刻（任意）" title="時刻（任意）"></span></label>
          <label>ジャンル<select name="category">${categoryOptions(type, isInc ? '会費' : 'その他')}</select></label>
          <label class="full">${isInc ? '誰から・何のお金か' : 'お店・支払先'}<input type="text" name="payee" placeholder="${isInc ? '例: 4月分会費' : '例: ○○体育館'}"></label>
          ${
            isInc
              ? `<div class="full calc"><span class="muted small">人数×金額で計算（任意）</span>
                 <div class="calc-row"><input type="text" inputmode="numeric" name="unit" placeholder="1人あたり" aria-label="1人あたりの金額"> 円 ×
                 <input type="text" inputmode="numeric" name="count" placeholder="人数" aria-label="人数"> 人</div></div>`
              : ''
          }
          <label>金額（円）<input type="text" inputmode="numeric" name="amount" class="big-input" placeholder="例: 3000" required></label>
          <label>メモ<input type="text" name="memo" placeholder="${isInc ? '例: 15名分' : '例: 練習試合の会場代'}"></label>
          <label class="full">レシート・領収書の画像（任意）<input type="file" name="image" accept="image/*"></label>
        </div>
        <div class="btn-row"><button class="btn primary big" type="submit">記録する</button></div>
      </form>
      ${
        recent.length
          ? `<div class="card"><h3>最近の手入力</h3><div class="table-wrap"><table class="ledger"><thead><tr><th>日付</th><th>ジャンル</th><th>内容</th><th class="num">収入</th><th class="num">支出</th><th></th></tr></thead><tbody>${entryRows(
              recent
            )}</tbody></table></div></div>`
          : ''
      }`;
    $$('[data-type]', el).forEach((b) => b.addEventListener('click', () => ((state.input.type = b.dataset.type), renderInput())));
    const form = $('#input-form');
    if (isInc) {
      const calc = () => {
        const u = toInt(form.unit.value);
        const c = toInt(form.count.value);
        if (u && c) {
          form.amount.value = u * c;
          if (!form.memo.value || /^\d+名分$/.test(form.memo.value)) form.memo.value = `${c}名分`;
        }
      };
      form.unit.addEventListener('input', calc);
      form.count.addEventListener('input', calc);
    }
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const amount = toInt(form.amount.value);
      if (!form.date.value || amount <= 0) {
        toast('日付と金額を入れてください');
        return;
      }
      let receiptId = null;
      const file = form.image.files[0];
      if (file) {
        try {
          receiptId = await saveImage(await OCR.compress(file));
        } catch (e) {
          toast('画像を保存できませんでした');
        }
      }
      const entry = {
        id: DB.newId(),
        type,
        date: form.date.value,
        time: validTime(form.time.value),
        category: form.category.value,
        payee: form.payee.value.trim(),
        amount,
        memo: form.memo.value.trim(),
        items: [],
        receiptId,
      };
      await saveEntry(entry);
      if (type === 'expense' && entry.payee) {
        learnStore(entry.payee, entry.category);
        await saveSettings();
      }
      toast(`${isInc ? '収入' : '支出'} ${yen(amount)} を記録しました`);
      renderInput();
    });
  }

  // ---------- レシート保管 ----------
  async function renderReceipts() {
    const el = $('#view-receipts');
    const withImg = sorted(state.entries.filter((e) => e.receiptId && inPeriod(e)), 'desc');
    const without = state.entries.filter((e) => !e.receiptId && e.type !== 'income' && inPeriod(e));
    const sel = selecting();
    const selTop = selectBarHtml(withImg.map((e) => e.id));
    const dupRc = dupGroups();
    el.innerHTML = `
      <h2>レシート保管</h2>
      <div class="toolbar"><label>期間 ${periodSelectHtml('rc-period')}</label><span class="spacer"></span>
        <span class="muted">${withImg.length}枚${without.length ? `／レシートのない支出 ${without.length}件` : ''}</span>${selTop}</div>
      ${withImg.length ? (sel ? '' : '<p class="muted small">レシートを押すと編集・削除できます。まとめて消すときは「選んで削除」を押してください。</p>') : '<div class="empty">この期間のレシート画像はありません。</div>'}
      ${selectPanelHtml()}
      ${sel ? '' : dupNoticeHtml(dupRc, (e) => inPeriod(e))}
      <div class="gallery${sel ? ' selecting' : ''}">${withImg
        .map(
          (e) => `<button class="rc-card${sel && state.select.ids.has(e.id) ? ' sel' : ''}" data-id="${esc(e.id)}"${sel ? ` aria-pressed="${state.select.ids.has(e.id)}"` : ''}>${
            sel ? `<span class="checkbox${state.select.ids.has(e.id) ? ' on' : ''}" aria-hidden="true"></span>` : ''
          }<div class="rc-thumb" data-rid="${esc(e.receiptId)}"></div>
          <div class="rc-info"><div class="rc-top"><span>${fmtDate(e.date)}${timeHtml(e)}</span><b class="${e.excluded ? 'struck' : ''}">${yen(e.amount)}</b></div>
          <div class="rc-payee">${esc(e.payee || '（お店名なし）')}${entryBadges(e, dupRc)}</div>${chip(e.category, e.type === 'income' ? 'income' : 'expense')}</div></button>`
        )
        .join('')}</div>`;
    bindPeriodSelect('rc-period');
    bindDupNotice(el);
    $$('.rc-card', el).forEach((c) =>
      c.addEventListener('click', () => (selecting() ? toggleSelect(c.dataset.id, c) : openEditor(c.dataset.id)))
    );
    bindSelect(el);
    for (const t of $$('.rc-thumb', el)) {
      const url = await imageUrl(t.dataset.rid);
      if (url) t.style.backgroundImage = `url("${url}")`;
    }
  }

  // ---------- 編集画面 ----------
  const modal = () => $('#modal');
  function closeModal() {
    if (modal().open) modal().close();
  }
  function showImage(url) {
    if (!url) return;
    $('#modal-body').innerHTML = `<div class="img-view"><img src="${url}" alt="レシートの画像"></div>
      <div class="btn-row"><button class="btn" data-act="close">閉じる</button></div>`;
    $('[data-act=close]', modal()).addEventListener('click', closeModal);
    if (!modal().open) modal().showModal();
  }
  async function openEditor(id) {
    const e = state.entries.find((x) => x.id === id);
    if (!e) return;
    let type = e.type === 'income' ? 'income' : 'expense';
    let newImage = null;
    let removeImage = false;
    const url = await imageUrl(e.receiptId);
    const body = $('#modal-body');
    const edGroup = dupGroups().byId.get(e.id);
    const edDup = edGroup
      ? `<div class="notice warn">⚠️ 同じレシートらしい記録がほかに${edGroup.length - 1}件あります。<button class="btn small" data-act="dup-group">並べて確かめる</button></div>`
      : '';
    body.innerHTML = `
      <div class="modal-head"><h2>記録の編集</h2><span class="spacer"></span><button class="btn small danger" data-act="delete">🗑 削除</button><button class="icon-btn" data-act="close" aria-label="閉じる">✕</button></div>
      <div class="editor">
        <div class="ed-img">${url ? `<img src="${url}" alt="レシートの画像" data-act="zoom">` : '<div class="img-placeholder">画像なし</div>'}
          <label class="btn small file-btn">${url ? '画像を差し替える' : '画像を付ける'}<input type="file" accept="image/*" data-act="img" hidden></label>
          ${url ? '<button class="btn small" data-act="rmimg">画像を外す</button>' : ''}
        </div>
        <div class="ed-form">
          <div class="seg" role="group" aria-label="収入か支出か"><button data-type="income">＋ 収入</button><button data-type="expense">− 支出</button></div>
          <div class="form-grid">
            <label>日付・時刻<span class="dt"><input type="date" class="f-date" value="${esc(e.date)}"><input type="time" class="f-time" value="${esc(
              e.time || ''
            )}" aria-label="時刻（任意）" title="時刻（任意）"></span></label>
            <label>金額（円）<input type="text" inputmode="numeric" class="f-amount big-input" value="${esc(e.amount)}"></label>
            <label class="full">お店・支払先・相手<input type="text" class="f-store" value="${esc(e.payee || '')}"></label>
            <label>ジャンル<select class="f-cat"></select></label>
            <label>メモ<input type="text" class="f-memo" value="${esc(e.memo || '')}"></label>
          </div>
          ${itemsEditorHtml(e.items)}
          <label class="check excl-check"><input type="checkbox" class="f-excl" ${e.excluded ? 'checked' : ''}> 集計から除外する<span class="muted small">（重複したレシートなど。帳簿には残り、合計には入りません）</span></label>
          ${edDup}
          ${e.readBy ? `<p class="muted small">読み取り：${esc(e.readBy)}</p>` : ''}
          ${e.ocrText ? `<details class="raw"><summary>読み取った文字を見る</summary><pre>${esc(e.ocrText)}</pre></details>` : ''}
          <div class="btn-row">
            <button class="btn primary" data-act="save">💾 保存する</button>
            <button class="btn" data-act="close">閉じる</button>
            <span class="spacer"></span>
            <button class="btn danger" data-act="delete">🗑 削除</button>
          </div>
        </div>
      </div>`;
    const catSel = $('.f-cat', body);
    const setType = (t) => {
      const keep = catSel.value || e.category;
      type = t;
      $$('[data-type]', body).forEach((b) => b.classList.toggle('on', b.dataset.type === t));
      catSel.innerHTML = categoryOptions(t, state.settings.categories[t].includes(keep) || t === (e.type === 'income' ? 'income' : 'expense') ? keep : 'その他');
    };
    setType(type);
    $$('[data-type]', body).forEach((b) => b.addEventListener('click', () => setType(b.dataset.type)));
    bindItemsEditor($('.items', body), () => $('.f-amount', body));
    $$('[data-act=close]', body).forEach((b) => b.addEventListener('click', closeModal));
    const dg = $('[data-act=dup-group]', body);
    if (dg) dg.addEventListener('click', () => openDupDialog(e.id));
    const zoom = $('[data-act=zoom]', body);
    if (zoom) zoom.addEventListener('click', () => window.open(url, '_blank'));
    $('[data-act=img]', body).addEventListener('change', async (ev) => {
      const f = ev.target.files[0];
      if (!f) return;
      newImage = await OCR.compress(f);
      removeImage = false;
      $('.ed-img', body).insertAdjacentHTML('afterbegin', '<p class="hint ok">新しい画像を選びました（保存で反映）</p>');
    });
    const rm = $('[data-act=rmimg]', body);
    if (rm)
      rm.addEventListener('click', () => {
        removeImage = true;
        newImage = null;
        $('.ed-img img', body).style.opacity = 0.3;
        toast('保存すると画像が外れます');
      });
    $('[data-act=save]', body).addEventListener('click', async () => {
      const amount = toInt($('.f-amount', body).value);
      const date = $('.f-date', body).value;
      if (!date || amount <= 0) {
        toast('日付と金額を入れてください');
        return;
      }
      const updated = Object.assign({}, e, {
        type,
        date,
        time: validTime($('.f-time', body).value),
        excluded: $('.f-excl', body).checked,
        amount,
        payee: $('.f-store', body).value.trim(),
        category: catSel.value,
        memo: $('.f-memo', body).value.trim(),
        items: readItems(body),
      });
      if ((removeImage || newImage) && e.receiptId) {
        await DB.remove('receipts', e.receiptId);
        imageUrls.delete(e.receiptId);
        updated.receiptId = null;
      }
      if (newImage) updated.receiptId = await saveImage(newImage);
      await saveEntry(updated);
      if (type === 'expense' && updated.payee) {
        learnStore(updated.payee, updated.category);
        await saveSettings();
      }
      closeModal();
      toast('保存しました');
      render();
    });
    $$('[data-act=delete]', body).forEach((b) =>
      b.addEventListener('click', async () => {
        if (await confirmAndDelete([e.id])) closeModal();
      })
    );
    if (!modal().open) modal().showModal();
  }

  // ---------- 設定 ----------
  function renderSettings() {
    const el = $('#view-settings');
    const st = state.settings;
    const months = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${st.fyStart === i + 1 ? 'selected' : ''}>${i + 1}月</option>`).join('');
    const catList = (type) =>
      `<ul class="cat-list">${st.categories[type]
        .map(
          (c) => `<li>${chip(c, type)}<span class="spacer"></span>
          ${c === 'その他' ? '' : `<button class="link-btn" data-rename="${type}" data-name="${esc(c)}">名前を変える</button><button class="link-btn danger" data-del="${type}" data-name="${esc(c)}">削除</button>`}</li>`
        )
        .join('')}</ul>
      <form class="add-cat" data-type="${type}"><input type="text" placeholder="新しいジャンル名" maxlength="20" aria-label="新しいジャンル名"><button class="btn small" type="submit">追加</button></form>`;
    const rules = Object.entries(st.storeRules || {});
    el.innerHTML = `
      <h2>設定</h2>
      <form class="card" id="basic-form">
        <h3>基本設定</h3>
        <div class="form-grid">
          <label class="full">チーム名<input type="text" name="teamName" value="${esc(st.teamName)}" placeholder="例: ○○FC" maxlength="40"></label>
          <label>年度の始まり<select name="fyStart">${months}</select></label>
          <label>使い始める前の残高（前年度からの繰越金）<input type="text" inputmode="numeric" name="openingBalance" value="${esc(st.openingBalance)}"></label>
        </div>
        <div class="btn-row"><button class="btn primary" type="submit">保存する</button></div>
      </form>
      <div class="card">
        <h3>ジャンル</h3>
        <p class="muted small">レシートはこのジャンルに自動で仕分けられます。名前を変えると、これまでの記録も変わります。</p>
        <div class="grid2"><div><h4>支出</h4>${catList('expense')}</div><div><h4>収入</h4>${catList('income')}</div></div>
      </div>
      <div class="card">
        <h3>覚えたお店</h3>
        <p class="muted small">保存したお店とジャンルの組み合わせを覚えて、次から自動で選びます。</p>
        ${
          rules.length
            ? `<ul class="rule-list">${rules
                .map(
                  ([k, c]) => `<li><span>${esc((st.storeNames || {})[k] || k)}</span><span class="spacer"></span>
                  <select data-rule="${esc(k)}" aria-label="ジャンル">${categoryOptions('expense', c)}</select>
                  <button class="icon-btn" data-delrule="${esc(k)}" aria-label="忘れる">✕</button></li>`
                )
                .join('')}</ul>`
            : '<p class="muted">まだありません。</p>'
        }
      </div>
      <div class="card">
        <h3>データの保存と引き継ぎ</h3>
        ${
          DB.mode === 'server'
            ? `<p>データは<b>サーバー（${esc((DB.serverInfo && DB.serverInfo.host) || 'Raspberry Pi')}）</b>に保存されています。同じアドレスを開いたスマホやパソコンから、同じデータを見たり記録したりできます。念のため、ときどき「バックアップを保存」でファイルにも残しておくと安心です。</p>`
            : `<p>データは<b>このブラウザの中だけ</b>に保存されています。別のパソコンやスマホでは見られません。役員の引き継ぎや端末の買い替えのときは、「バックアップを保存」したファイルを新しい端末で「バックアップから戻す」で読み込んでください。</p>`
        }
        <p class="muted small">最後にバックアップを保存した日: ${st.lastBackup ? fmtDate(new Date(st.lastBackup).toISOString().slice(0, 10)) : 'まだありません'}</p>
        <div class="btn-row wrap">
          <button class="btn primary" id="backup">💾 バックアップを保存</button>
          <label class="btn file-btn">📂 バックアップから戻す<input type="file" id="restore" accept="application/json,.json" hidden></label>
          <button class="btn" id="xlsx-all">📊 全データをExcelでダウンロード</button>
          <button class="btn" id="csv-all">📄 全データをCSVで書き出す</button>
          <span class="spacer"></span>
          <button class="btn danger" id="wipe">すべてのデータを消す</button>
        </div>
      </div>
      ${readerCard()}`;
    bindAiSettings();
    const aiToggle = $('#use-ai');
    if (aiToggle)
      aiToggle.addEventListener('change', async () => {
        st.useAI = aiToggle.checked;
        await saveSettings();
        toast(aiToggle.checked ? 'AIで読み取ります' : 'この端末で読み取ります');
      });
    $('#basic-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      st.teamName = f.teamName.value.trim();
      st.fyStart = Math.min(12, Math.max(1, parseInt(f.fyStart.value, 10) || 4));
      st.openingBalance = toInt(f.openingBalance.value);
      await saveSettings();
      state.period = 'fy:' + fyOf(todayStr());
      toast('設定を保存しました');
      render();
    });
    $$('.add-cat', el).forEach((form) =>
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const type = form.dataset.type;
        const name = $('input', form).value.trim();
        if (!name) return;
        if (st.categories[type].includes(name)) return toast('同じ名前のジャンルがあります');
        const list = st.categories[type];
        const other = list.indexOf('その他');
        if (other >= 0) list.splice(other, 0, name);
        else list.push(name);
        await saveSettings();
        renderSettings();
      })
    );
    $$('[data-rename]', el).forEach((b) =>
      b.addEventListener('click', async () => {
        const type = b.dataset.rename;
        const old = b.dataset.name;
        const name = (prompt(`「${old}」の新しい名前`, old) || '').trim();
        if (!name || name === old) return;
        if (st.categories[type].includes(name)) return toast('同じ名前のジャンルがあります');
        st.categories[type] = st.categories[type].map((c) => (c === old ? name : c));
        for (const e of state.entries) {
          if ((e.type === 'income' ? 'income' : 'expense') === type && e.category === old) {
            e.category = name;
            await saveEntry(e);
          }
        }
        if (type === 'expense') Object.keys(st.storeRules).forEach((k) => st.storeRules[k] === old && (st.storeRules[k] = name));
        await saveSettings();
        toast('名前を変えました');
        renderSettings();
      })
    );
    $$('[data-del]', el).forEach((b) =>
      b.addEventListener('click', async () => {
        const type = b.dataset.del;
        const name = b.dataset.name;
        const used = state.entries.filter((e) => (e.type === 'income' ? 'income' : 'expense') === type && e.category === name);
        if (!confirm(used.length ? `「${name}」には${used.length}件の記録があります。削除すると「その他」に移ります。よろしいですか？` : `「${name}」を削除しますか？`)) return;
        st.categories[type] = st.categories[type].filter((c) => c !== name);
        if (!st.categories[type].includes('その他')) st.categories[type].push('その他');
        for (const e of used) {
          e.category = 'その他';
          await saveEntry(e);
        }
        if (type === 'expense') Object.keys(st.storeRules).forEach((k) => st.storeRules[k] === name && delete st.storeRules[k]);
        await saveSettings();
        renderSettings();
      })
    );
    $$('[data-rule]', el).forEach((s) =>
      s.addEventListener('change', async () => {
        st.storeRules[s.dataset.rule] = s.value;
        await saveSettings();
        toast('変更しました');
      })
    );
    $$('[data-delrule]', el).forEach((b) =>
      b.addEventListener('click', async () => {
        delete st.storeRules[b.dataset.delrule];
        delete st.storeNames[b.dataset.delrule];
        await saveSettings();
        renderSettings();
      })
    );
    $('#backup').addEventListener('click', backup);
    $('#restore').addEventListener('change', (ev) => ev.target.files[0] && restore(ev.target.files[0]));
    $('#csv-all').addEventListener('click', () => exportCsv(sorted(state.entries, 'asc')));
    $('#xlsx-all').addEventListener('click', () => exportXlsx(sorted(state.entries, 'asc'), 'all', ''));
    $('#wipe').addEventListener('click', async () => {
      const ans = prompt('すべての記録・レシート画像・設定を消します。元に戻せません。\n消す場合は「けす」と入力してください。');
      if (ans !== 'けす') return;
      await DB.clear('entries');
      await DB.clear('receipts');
      await DB.clear('settings');
      imageUrls.clear();
      state.entries = [];
      state.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
      state.period = 'fy:' + fyOf(todayStr());
      toast('すべてのデータを消しました');
      go('home');
    });
  }

  // ---------- 書き出し・バックアップ ----------
  function csvCell(v) {
    const s = String(v == null ? '' : v);
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+$/.test(s) ? "'" + s : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }
  function exportCsv(list) {
    const head = ['日付', '時刻', '種類', 'ジャンル', 'お店・相手', 'メモ', '収入', '支出', '集計', '品目', 'レシート画像'];
    const rows = list.map((e) => [
      e.date,
      e.time || '',
      e.type === 'income' ? '収入' : '支出',
      e.category,
      e.payee || '',
      e.memo || '',
      e.type === 'income' ? e.amount : '',
      e.type === 'income' ? '' : e.amount,
      e.excluded ? '除外' : '',
      (e.items || []).map((i) => `${i.name} ${i.price}`).join(' / '),
      e.receiptId ? 'あり' : '',
    ]);
    const csv = '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    download(`会計_${(state.settings.teamName || 'クラブ').replace(/[\\/:*?"<>|]/g, '')}_${todayStr()}.csv`, new Blob([csv], { type: 'text/csv' }));
    toast(`${list.length}件を書き出しました`);
  }
  /** 帳簿の絞り込み（種類・ジャンル・検索）を短い文にする。絞り込みがなければ空 */
  function ledgerFilterLabel() {
    const f = state.ledger;
    const parts = [];
    if (f.type !== 'all') parts.push(f.type === 'income' ? '収入のみ' : '支出のみ');
    if (f.category) parts.push(`ジャンル「${f.category}」`);
    if (f.q.trim()) parts.push(`検索「${f.q.trim()}」`);
    return parts.join('・');
  }
  /** 帳簿・集計・月別の3つのシートがある Excel ファイルを作ってダウンロードする */
  function exportXlsx(list, p, filterLabel) {
    const X = window.KaikeiXlsx;
    if (!X) return toast('Excelの書き出し機能を読み込めませんでした。ページを開き直してください');
    const wb = workbookData(list, p, filterLabel);
    const bytes = X.build(wb.sheets, { title: wb.title });
    download(wb.filename, new Blob([bytes], { type: X.MIME }));
    toast(`${list.length}件をExcelで書き出しました`);
  }
  /** Excel の3つのシート（帳簿・集計・月別）の中身を作る。ダウンロードと画面の表示で同じものを使う */
  function workbookData(list, p, filterLabel) {
    const st = state.settings;
    const team = st.teamName || 'クラブ';
    const r = periodRange(p);
    const pLabel = periodLabel(p);
    const rangeText = r ? `${fmtDate(r.start)} 〜 ${fmtDate(r.end)}` : '全期間';
    const madeText = `作成日 ${fmtDate(todayStr())}`;
    const yenCell = (v) => (v === '' || v == null ? '' : { v: Number(v) || 0, t: 'num', s: 'yen' });

    // 1) 帳簿（明細）
    const head = ['日付', '時刻', '種類', 'ジャンル', 'お店・相手', 'メモ', '収入', '支出', '集計', '品目', 'レシート画像'].map((v) => ({ v, s: 'head' }));
    const rows = [
      [{ v: `${team}　帳簿（${pLabel}）`, s: 'title' }],
      [{ v: `期間 ${rangeText}${filterLabel ? '　絞り込み：' + filterLabel : ''}　${madeText}`, s: 'muted' }],
      head,
    ];
    list.forEach((e) => {
      const inc = e.type === 'income';
      rows.push([
        { v: e.date, t: 'date' },
        e.time || '',
        inc ? '収入' : '支出',
        e.category || '',
        e.payee || '',
        e.memo || '',
        inc ? yenCell(e.amount) : '',
        inc ? '' : yenCell(e.amount),
        e.excluded ? '除外' : '',
        (e.items || []).map((i) => `${i.name} ${i.price}`).join(' / '),
        e.receiptId ? 'あり' : '',
      ]);
    });
    const first = 4;
    const last = rows.length;
    const incSum = list.filter((e) => e.type === 'income').reduce((a, e) => a + amt(e), 0);
    const expSum = list.filter((e) => e.type !== 'income').reduce((a, e) => a + amt(e), 0);
    const nExcl = list.filter((e) => e.excluded).length;
    const sumF = (col) => (last >= first ? `SUMIFS(${col}${first}:${col}${last},I${first}:I${last},"<>除外")` : '0');
    rows.push([
      { v: `合計（${list.length - nExcl}件${nExcl ? `・除外${nExcl}件は含まない` : ''}）`, s: 'total' },
      { v: '', s: 'total' },
      { v: '', s: 'total' },
      { v: '', s: 'total' },
      { v: '', s: 'total' },
      { v: '差引', s: 'total' },
      { f: sumF('G'), v: incSum, s: 'totalYen' },
      { f: sumF('H'), v: expSum, s: 'totalYen' },
      { v: '', s: 'total' },
      { v: '', s: 'total' },
      { v: '', s: 'total' },
    ]);
    const totalRow = rows.length;
    rows.push(['', '', '', '', '', { v: '収入 − 支出', s: 'total' }, { f: `G${totalRow}-H${totalRow}`, v: incSum - expSum, s: 'totalYen' }]);
    const ledgerSheet = {
      name: '帳簿',
      rows,
      cols: [12, 8, 6, 14, 22, 24, 11, 11, 7, 36, 10],
      freeze: 3,
      landscape: true,
      filter: `A3:K${Math.max(3, last)}`,
    };

    // 2) 集計（印刷用の会計報告と同じ形。期間全体を数える）
    const s = summarize(p);
    const catNames = (type) => st.categories[type].filter((c) => s.byCat[type][c]).concat(Object.keys(s.byCat[type]).filter((c) => !st.categories[type].includes(c)));
    const rep = [
      [{ v: `${team}　${pLabel} 会計報告`, s: 'title' }],
      [{ v: `期間 ${rangeText}　${madeText}${filterLabel ? '　※この表は絞り込みに関係なく期間全体です' : ''}`, s: 'muted' }],
      [],
      [{ v: '収入の部', s: 'head' }, { v: '金額', s: 'head' }, { v: '件数', s: 'head' }],
      ['前期繰越金', yenCell(s.carry), ''],
    ];
    const incStart = rep.length + 1;
    catNames('income').forEach((c) => rep.push([c, yenCell(s.byCat.income[c]), s.count.income[c]]));
    const incEnd = rep.length;
    rep.push([{ v: '収入合計', s: 'total' }, { f: `SUM(B${incStart - 1}:B${incEnd})`, v: s.carry + s.income, s: 'totalYen' }, { v: '', s: 'total' }]);
    const incTotalRow = rep.length;
    rep.push([]);
    rep.push([{ v: '支出の部', s: 'head' }, { v: '金額', s: 'head' }, { v: '件数', s: 'head' }]);
    const expStart = rep.length + 1;
    const expNames = catNames('expense');
    if (expNames.length) expNames.forEach((c) => rep.push([c, yenCell(s.byCat.expense[c]), s.count.expense[c]]));
    else rep.push(['なし', yenCell(0), '']);
    const expEnd = rep.length;
    rep.push([{ v: '支出合計', s: 'total' }, { f: `SUM(B${expStart}:B${expEnd})`, v: s.expense, s: 'totalYen' }, { v: '', s: 'total' }]);
    const expTotalRow = rep.length;
    rep.push([]);
    rep.push([{ v: '次期繰越金（収入合計 − 支出合計）', s: 'total' }, { f: `B${incTotalRow}-B${expTotalRow}`, v: s.balance, s: 'totalYen' }, { v: '', s: 'total' }]);
    const nEx = state.entries.filter((e) => inPeriod(e, p) && e.excluded).length;
    if (nEx) rep.push([{ v: `集計から除外した記録 ${nEx}件は含みません`, s: 'muted' }]);
    const reportSheet = { name: '集計', rows: rep, cols: [34, 14, 8] };

    // 3) 月別（期間全体、除外は含まない）
    const byMonth = {};
    s.list.forEach((e) => {
      const m = e.date.slice(0, 7);
      const o = (byMonth[m] = byMonth[m] || { inc: 0, exp: 0, n: 0 });
      o[e.type === 'income' ? 'inc' : 'exp'] += Number(e.amount) || 0;
      o.n++;
    });
    const mon = [
      [{ v: `${team}　月別の収支（${pLabel}）`, s: 'title' }],
      [{ v: `期間 ${rangeText}　${madeText}`, s: 'muted' }],
      ['月', '収入', '支出', '差引', '件数'].map((v) => ({ v, s: 'head' })),
    ];
    const months = Object.keys(byMonth).sort();
    months.forEach((m, i) => {
      const row = mon.length + 1;
      const o = byMonth[m];
      mon.push([`${m.slice(0, 4)}年${Number(m.slice(5))}月`, yenCell(o.inc), yenCell(o.exp), { f: `B${row}-C${row}`, v: o.inc - o.exp, s: 'yen' }, o.n]);
    });
    const mFirst = 4;
    const mLast = mon.length;
    const mSum = (col, v) => ({ f: mLast >= mFirst ? `SUM(${col}${mFirst}:${col}${mLast})` : '0', v, s: 'totalYen' });
    mon.push([{ v: '合計', s: 'total' }, mSum('B', s.income), mSum('C', s.expense), mSum('D', s.income - s.expense), { v: s.list.length, t: 'num', s: 'total' }]);
    const monthSheet = { name: '月別', rows: mon, cols: [14, 13, 13, 13, 8], freeze: 3 };

    const safe = (x) => String(x).replace(/[\\/:*?"<>|]/g, '');
    return {
      sheets: [ledgerSheet, reportSheet, monthSheet],
      title: `${team} 会計`,
      filename: `会計_${safe(team)}_${safe(p === 'all' ? '全期間' : pLabel)}_${todayStr()}.xlsx`,
    };
  }

  // ---------- Excel の表を画面で見る ----------
  /** セル1つを画面に出す文字と見た目にする（Excel の表示形式に合わせる） */
  function sheetCellView(c) {
    if (c == null || c === '') return { text: '', cls: '', raw: '' };
    const o = typeof c === 'object' ? c : { v: c };
    const cls = [o.s ? 'xs-' + o.s : ''];
    let text;
    let num = false;
    if (o.t === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(String(o.v))) {
      text = fmtDate(o.v);
      num = true;
    } else if (o.f || o.t === 'num' || typeof o.v === 'number') {
      const n = Number(o.v) || 0;
      text = o.s === 'yen' || o.s === 'totalYen' ? Math.round(n).toLocaleString('ja-JP') : String(n);
      num = true;
      if (n < 0) cls.push('xs-neg');
    } else text = o.v == null ? '' : String(o.v);
    if (num) cls.push('xs-num');
    return { text, cls: cls.filter(Boolean).join(' '), raw: o.f ? '=' + o.f : text };
  }
  function sheetGridHtml(sh) {
    const X = window.KaikeiXlsx;
    const width = Math.max(1, (sh.cols || []).length, ...sh.rows.map((r) => r.length));
    const k = window.innerWidth < 600 ? 6.5 : 8; // スマホでは少し詰める
    const colW = (i) => Math.round(((sh.cols || [])[i] || 10) * k + 10);
    const total = 40 + Array.from({ length: width }, (_, i) => colW(i)).reduce((a, b) => a + b, 0);
    let html = `<table class="xsheet" style="width:${total}px"><colgroup><col class="xs-rowhead-col">${Array.from({ length: width }, (_, i) => `<col style="width:${colW(i)}px">`).join('')}</colgroup>
      <thead><tr><th class="xs-corner"></th>${Array.from({ length: width }, (_, i) => `<th>${X.colName(i)}</th>`).join('')}</tr></thead><tbody>`;
    sh.rows.forEach((r, ri) => {
      html += `<tr><th class="xs-rowhead">${ri + 1}</th>`;
      for (let ci = 0; ci < width; ci++) {
        const v = sheetCellView(r[ci]);
        html += `<td class="${v.cls}" data-ref="${X.colName(ci)}${ri + 1}" data-raw="${esc(v.raw)}"${v.text.length > 8 ? ` title="${esc(v.text)}"` : ''}>${esc(v.text)}</td>`;
      }
      html += '</tr>';
    });
    return html + '</tbody></table>';
  }
  /** 帳簿・集計・月別を、Excel のような表で見る */
  function showSheets(list, p, filterLabel) {
    if (!window.KaikeiXlsx) return toast('Excelの表示を読み込めませんでした。ページを開き直してください');
    const wb = workbookData(list, p, filterLabel);
    let cur = 0;
    const draw = () => {
      const sh = wb.sheets[cur];
      $('#modal-body').innerHTML = `
        <div class="modal-head"><h2>🔍 Excelで見る</h2><button class="icon-btn" data-act="close" aria-label="閉じる">✕</button></div>
        <div class="xs-tabs" role="tablist">${wb.sheets
          .map((x, i) => `<button type="button" role="tab" class="xs-tab${i === cur ? ' on' : ''}" aria-selected="${i === cur}" data-sheet="${i}">${esc(x.name)}</button>`)
          .join('')}</div>
        <div class="xs-fbar"><span class="xs-ref" id="xs-ref">A1</span><span class="xs-fx">fx</span><span class="xs-raw" id="xs-raw"></span></div>
        <div class="xs-wrap" id="xs-wrap">${sheetGridHtml(sh)}</div>
        <p class="muted small">ダウンロードする Excel ファイルと同じ中身です。合計のセルを押すと、上に Excel の式が出ます。${
          filterLabel ? '「集計」と「月別」は、絞り込みに関係なく期間全体の数字です。' : ''
        }</p>
        <div class="btn-row wrap"><button class="btn primary" data-act="xlsx">📊 Excelでダウンロード</button><button class="btn" data-act="close">閉じる</button></div>`;
      $$('[data-act=close]', modal()).forEach((b) => b.addEventListener('click', closeModal));
      $('[data-act=xlsx]', modal()).addEventListener('click', () => exportXlsx(list, p, filterLabel));
      $$('[data-sheet]', modal()).forEach((b) =>
        b.addEventListener('click', () => {
          cur = Number(b.dataset.sheet);
          draw();
        })
      );
      const pick = (td) => {
        $$('.xsheet td.sel', modal()).forEach((x) => x.classList.remove('sel'));
        td.classList.add('sel');
        $('#xs-ref').textContent = td.dataset.ref;
        $('#xs-raw').textContent = td.dataset.raw;
      };
      $('#xs-wrap').addEventListener('click', (ev) => {
        const td = ev.target.closest('td[data-ref]');
        if (td) pick(td);
      });
      const first = $('.xsheet td[data-ref="A1"]', modal());
      if (first) pick(first);
    };
    draw();
    modal().classList.add('wide');
    if (!modal().open) modal().showModal();
  }
  async function backup() {
    toast('バックアップを作っています…');
    const receipts = (await DB.getAll('receipts')) || [];
    const imgs = [];
    for (const r of receipts) {
      if (r.blob) imgs.push({ id: r.id, data: await blobToDataUrl(r.blob) });
    }
    const st = Object.assign({}, state.settings, { lastBackup: Date.now() });
    const data = { app: 'kaikei-soft', version: 1, exportedAt: new Date().toISOString(), settings: st, entries: state.entries, receipts: imgs };
    download(`会計バックアップ_${todayStr()}.json`, new Blob([JSON.stringify(data)], { type: 'application/json' }));
    state.settings.lastBackup = st.lastBackup;
    await saveSettings();
    toast('バックアップを保存しました');
    if (state.view === 'settings') renderSettings();
  }
  function safeId(v) {
    const s = String(v == null ? '' : v).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
    return s || null;
  }
  function cleanEntry(e) {
    if (!e || typeof e !== 'object') return null;
    const date = String(e.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    return {
      id: safeId(e.id) || DB.newId(),
      type: e.type === 'income' ? 'income' : 'expense',
      date,
      time: validTime(e.time),
      category: String(e.category || 'その他').slice(0, 40),
      payee: String(e.payee || '').slice(0, 200),
      amount: Math.max(0, toInt(e.amount)),
      memo: String(e.memo || '').slice(0, 500),
      items: Array.isArray(e.items) ? e.items.slice(0, 200).map((i) => ({ name: String((i && i.name) || '').slice(0, 100), price: toInt(i && i.price) })) : [],
      receiptId: safeId(e.receiptId),
      ocrText: e.ocrText ? String(e.ocrText).slice(0, 20000) : '',
      readBy: e.readBy ? String(e.readBy).slice(0, 80) : '',
      excluded: e.excluded === true,
      dupOk: e.dupOk === true,
      imageHash: /^[a-z0-9-]{1,40}$/.test(String(e.imageHash || '')) ? e.imageHash : '',
      createdAt: Number(e.createdAt) || Date.now(),
      updatedAt: Number(e.updatedAt) || Date.now(),
    };
  }
  async function restore(file) {
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch (e) {
      return toast('バックアップファイルを読み込めませんでした');
    }
    if (!data || data.app !== 'kaikei-soft' || !Array.isArray(data.entries)) return toast('このアプリのバックアップファイルではないようです');
    const entries = data.entries.map(cleanEntry).filter(Boolean);
    if (!confirm(`${entries.length}件の記録を読み込みます。今保存されているデータは置き換えられます。よろしいですか？`)) return;
    await DB.clear('entries');
    await DB.clear('receipts');
    imageUrls.clear();
    for (const r of Array.isArray(data.receipts) ? data.receipts : []) {
      const blob = await dataUrlToBlob(r && r.data);
      if (blob && safeId(r.id)) await DB.put('receipts', { id: safeId(r.id), blob, createdAt: Date.now() });
    }
    for (const e of entries) await DB.put('entries', e);
    const s = data.settings && typeof data.settings === 'object' ? data.settings : {};
    const strList = (a) => (Array.isArray(a) ? a.map((x) => String(x).slice(0, 40)).filter(Boolean) : null);
    const rules = {};
    const names = {};
    Object.entries(s.storeRules || {}).forEach(([k, v]) => (rules[String(k).slice(0, 80)] = String(v).slice(0, 40)));
    Object.entries(s.storeNames || {}).forEach(([k, v]) => (names[String(k).slice(0, 80)] = String(v).slice(0, 60)));
    state.settings = Object.assign(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), {
      teamName: String(s.teamName || '').slice(0, 40),
      fyStart: Math.min(12, Math.max(1, parseInt(s.fyStart, 10) || 4)),
      openingBalance: toInt(s.openingBalance),
      categories: {
        expense: strList(s.categories && s.categories.expense) || DEFAULT_SETTINGS.categories.expense.slice(),
        income: strList(s.categories && s.categories.income) || DEFAULT_SETTINGS.categories.income.slice(),
      },
      storeRules: rules,
      storeNames: names,
      lastBackup: Number(s.lastBackup) || null,
    });
    await saveSettings();
    state.entries = entries;
    state.period = 'fy:' + fyOf(todayStr());
    toast(`${entries.length}件を読み込みました`);
    go('home');
  }

  // ---------- 収支報告書（印刷） ----------
  function printReportDialog() {
    $('#modal-body').innerHTML = `
      <div class="modal-head"><h2>収支報告書を印刷</h2><button class="icon-btn" data-act="close" aria-label="閉じる">✕</button></div>
      <p>総会などで配れる収支報告書を作ります。印刷画面で「PDFに保存」を選ぶとPDFにもできます。</p>
      <div class="form-grid">
        <label class="full">期間 ${periodSelectHtml('pr-period')}</label>
        <label class="full check"><input type="checkbox" id="pr-detail" checked> 明細（すべての記録の一覧）も付ける</label>
      </div>
      <div class="btn-row"><button class="btn primary" data-act="print">🖨️ 印刷する</button><button class="btn" data-act="close">閉じる</button></div>`;
    const sel = $('#pr-period');
    sel.value = state.period.startsWith('m:') ? 'fy:' + fyOf(state.period.slice(2) + '-01') : state.period;
    $$('[data-act=close]', modal()).forEach((b) => b.addEventListener('click', closeModal));
    $('[data-act=print]', modal()).addEventListener('click', () => {
      buildReport(sel.value, $('#pr-detail').checked);
      closeModal();
      setTimeout(() => window.print(), 50);
    });
    if (!modal().open) modal().showModal();
  }
  function buildReport(p, detail) {
    const s = summarize(p);
    const r = periodRange(p);
    const st = state.settings;
    const rows = (type) => {
      const names = st.categories[type].filter((c) => s.byCat[type][c]).concat(Object.keys(s.byCat[type]).filter((c) => !st.categories[type].includes(c)));
      return names.map((c) => `<tr><td>${esc(c)}</td><td class="num">${yen(s.byCat[type][c])}</td><td class="muted">${s.count[type][c]}件</td></tr>`).join('');
    };
    const list = sorted(s.list, 'asc');
    $('#print-area').innerHTML = `
      <h1>${esc(st.teamName || 'クラブ')}　${esc(periodLabel(p))} 会計報告</h1>
      <p class="pr-period">${r ? `期間：${fmtDate(r.start)} 〜 ${fmtDate(r.end)}` : '期間：全期間'}</p>
      <h2>収入の部</h2>
      <table class="pr-table"><thead><tr><th style="width:50%">科目</th><th class="num" style="width:25%">金額</th><th>備考</th></tr></thead><tbody>
        <tr><td>前期繰越金</td><td class="num">${yen(s.carry)}</td><td></td></tr>${rows('income')}</tbody>
        <tfoot><tr><td>収入合計</td><td class="num">${yen(s.carry + s.income)}</td><td></td></tr></tfoot></table>
      <h2>支出の部</h2>
      <table class="pr-table"><thead><tr><th style="width:50%">科目</th><th class="num" style="width:25%">金額</th><th>備考</th></tr></thead><tbody>${rows('expense') || '<tr><td colspan="3">なし</td></tr>'}</tbody>
        <tfoot><tr><td>支出合計</td><td class="num">${yen(s.expense)}</td><td></td></tr></tfoot></table>
      <table class="pr-table pr-total"><tr><td style="width:75%">次期繰越金（収入合計 − 支出合計）</td><td class="num">${yen(s.balance)}</td></tr></table>
      <div class="pr-sign">
        <p>上記のとおり報告いたします。</p>
        <p>　　　　年　　月　　日　　会計　＿＿＿＿＿＿＿＿＿＿＿＿</p>
        <p>帳簿・領収書等を監査した結果、適正であることを認めます。</p>
        <p>　　　　年　　月　　日　　監査　＿＿＿＿＿＿＿＿＿＿＿＿</p>
      </div>
      ${
        detail
          ? `<h2 class="pr-break">明細</h2><table class="pr-table small"><thead><tr><th style="width:15%">日付</th><th style="width:17%">科目</th><th>内容</th><th class="num" style="width:14%">収入</th><th class="num" style="width:14%">支出</th></tr></thead><tbody>${list
              .map(
                (e) => `<tr><td>${fmtDate(e.date)}${e.time ? ' ' + esc(e.time) : ''}</td><td>${esc(e.category)}</td><td>${esc([e.payee, e.memo].filter(Boolean).join('／'))}</td>
                <td class="num">${e.type === 'income' ? yen(e.amount) : ''}</td><td class="num">${e.type === 'income' ? '' : yen(e.amount)}</td></tr>`
              )
              .join('')}</tbody></table>`
          : ''
      }`;
  }

  // ---------- はじめの準備 ----------
  async function init() {
    try {
      await DB.ready;
      await loadAll();
    } catch (e) {
      console.error(e);
      document.getElementById('main').innerHTML =
        DB.mode === 'server'
          ? '<div class="notice error">サーバーからデータを読み込めませんでした。Wi-Fiとサーバーの電源を確かめて、ページを開き直してください。</div>'
          : '<div class="notice error">データを保存する場所（IndexedDB）を使えませんでした。プライベートブラウズを終了するか、別のブラウザで開いてください。</div>';
      return;
    }
    // 保存に失敗したとき（サーバーにつながらないなど）は、画面に知らせる
    window.addEventListener('unhandledrejection', (ev) => {
      const msg = ev.reason && ev.reason.message;
      if (msg && /サーバー/.test(msg)) toast(msg);
    });
    // サーバーに保存しているときは、ほかの端末で記録した分を、画面に戻ったときに読み込み直す
    if (DB.mode === 'server') {
      document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState !== 'visible' || state.scanBusy || modal().open) return;
        try {
          await loadAll();
          if (['home', 'ledger', 'receipts'].includes(state.view)) render();
        } catch (e) {
          /* つながらないときは今の表示のまま */
        }
      });
    }
    $$('.tab').forEach((t) => t.addEventListener('click', () => go(t.dataset.view)));
    window.addEventListener('popstate', () => {
      state.view = (location.hash || '#home').slice(1);
      render();
    });
    const input = $('#file-input');
    input.addEventListener('change', () => {
      addFiles(input.files);
      input.value = '';
    });
    const dz = $('#dropzone');
    dz.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        input.click();
      }
    });
    ['dragenter', 'dragover'].forEach((t) =>
      dz.addEventListener(t, (ev) => {
        ev.preventDefault();
        dz.classList.add('over');
      })
    );
    ['dragleave', 'drop'].forEach((t) => dz.addEventListener(t, () => dz.classList.remove('over')));
    dz.addEventListener('drop', (ev) => {
      ev.preventDefault();
      if (ev.dataTransfer && ev.dataTransfer.files) addFiles(ev.dataTransfer.files);
    });
    $('#save-all').addEventListener('click', async () => {
      let n = 0;
      let skipped = 0;
      for (const item of state.scan.filter((s) => s.status === 'done')) {
        // すでに登録済みと同じらしいものは、確かめてもらうために残す
        if (scanDuplicate(item, true)) {
          skipped++;
          continue;
        }
        if (await saveScan(item, true)) n++;
      }
      state.scan.forEach((s) => {
        const c = $('#scan-' + s.id + ' .dup-warn');
        if (c && s.status === 'done') c.innerHTML = dupWarnHtml(s);
      });
      toast(skipped ? `${n}件を保存しました。同じレシートかもしれない${skipped}枚は残してあります` : `${n}件を保存しました`);
    });
    modal().addEventListener('click', (ev) => {
      if (ev.target === modal()) closeModal();
    });
    modal().addEventListener('close', () => modal().classList.remove('wide'));
    window.addEventListener('afterprint', () => ($('#print-area').innerHTML = ''));
    state.view = VIEWS.includes((location.hash || '').slice(1)) ? location.hash.slice(1) : 'home';
    render();
  }

  // テスト・確認用
  window.KaikeiApp = { state, render, go };
  init();
})();
