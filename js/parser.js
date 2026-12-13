/*
 * レシートの文字（OCR結果）から、日付・お店・金額・品目を取り出す処理。
 * ブラウザでは window.KaikeiParser、Node.js（テスト）では module.exports で使えます。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KaikeiParser = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 合計として扱う言葉（数字が大きいほど優先）
  const TOTAL_WORDS = [
    { re: /総\s*合\s*計|合\s*計\s*金\s*額|お?買\s*上\s*げ?\s*(合\s*計|計)?|お?買い上げ|ご?請\s*求\s*(額|金額)?|領\s*収\s*金\s*額/, score: 4 },
    { re: /合\s*計|総\s*計|総\s*額|税\s*込\s*(合計|計|額)/, score: 3 },
    { re: /お?支\s*払\s*(い)?\s*(金額|額|合計)?|金\s*額|御?会\s*計/, score: 2 },
  ];
  const SUBTOTAL_WORD = /小\s*計/;
  // 合計の候補から外す言葉（お預り・お釣り・税額など）
  const NOT_TOTAL = /預|釣|つり|対\s*象|消\s*費\s*税|税\s*額|内\s*税|外\s*税|税\s*率|ポイント|割\s*引|値\s*引|点\s*数|\d+\s*点|残\s*高|チャージ/;
  // 品目にしない行
  const NOT_ITEM = /合\s*計|小\s*計|総\s*計|総\s*額|預|釣|つり|現\s*金|対\s*象|税|ポイント|レジ|No\.|TEL|電\s*話|担当|クレジット|カード|支\s*払|領\s*収|金\s*額|お買|買上|会員|残高|伝票|取引|承認/i;
  // お店の名前らしい言葉
  const STORE_HINT = /店|ストア|マート|ショップ|商店|スーパー|薬局|ドラッグ|センター|株式会社|有限会社|㈱|㈲|\(株\)|堂|屋|館|協会|連盟|クラブ|ホール|モール|SHOP|STORE|MART/i;
  const NOT_STORE = /^(領\s*収\s*(書|証)|レ\s*シ\s*ー\s*ト|お?買上げ?明細|receipt|様|御中)$|TEL|電\s*話|FAX|〒|http|www|登録番号|^T\d{6,}|レジ|No\.|担当/i;

  /** 全角→半角や、OCRでよくある崩れ（\ → ¥、"3, 980" → "3,980"）を直す */
  function normalize(text) {
    let t = String(text || '').normalize('NFKC');
    t = t.replace(/\r/g, '');
    t = t.replace(/[\\￥]/g, '¥');
    // "3, 980" や "3. 980" や "3.980" を 3,980 に（3桁区切りのときだけ）
    t = t.replace(/(\d)\s*[,，.]\s*(?=\d{3}(?!\d))/g, '$1,');
    // "¥ 480" の空白を詰める
    t = t.replace(/¥\s+(?=\d)/g, '¥');
    return t;
  }

  function toLines(text) {
    return normalize(text)
      .split('\n')
      .map((l) => l.replace(/[ \t　]+/g, ' ').trim())
      .filter((l) => l.length > 0);
  }

  /** 1行の中の金額を全部取り出す */
  function findAmounts(line) {
    const out = [];
    const re = /(¥)?\s*(\d{1,3}(?:,\d{3})+|\d+)(\s*円|-(?!\d))?/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      const before = line.slice(Math.max(0, m.index - 1), m.index);
      const after = line.slice(re.lastIndex, re.lastIndex + 2);
      const raw = m[2];
      const value = parseInt(raw.replace(/,/g, ''), 10);
      if (!isFinite(value)) continue;
      // 日付・時刻・電話番号・％・個数の一部は除く
      if (/[\/:\-]/.test(before) && !m[1]) continue;
      if (/^\s*[\/:%％]/.test(after) || /^\s*(個|点|枚|本|名|人|ml|mL|ML|g|kg|mm|cm|号|年|月|日|時|分)/.test(after)) {
        if (!m[1] && !m[3]) continue;
      }
      const hasYen = Boolean(m[1] || (m[3] && /円/.test(m[3])) || /,/.test(raw));
      out.push({ value, hasYen, index: m.index });
    }
    return out;
  }

  function moneyIn(line) {
    // ¥や円が付いた金額を優先、なければ普通の数字
    const all = findAmounts(line);
    const yen = all.filter((a) => a.hasYen);
    return yen.length ? yen : all;
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function validDate(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    if (y < 2000 || y > 2100) return null;
    const dt = new Date(y, m - 1, d);
    if (dt.getMonth() !== m - 1) return null;
    return `${y}-${pad(m)}-${pad(d)}`;
  }

  /** 日付を探す。見つからなければ null */
  function findDate(lines, today) {
    const now = today || new Date();
    for (const line of lines) {
      let m = line.match(/([令今合信冷]\s*和|R)\s*(元|\d{1,2})\s*[年.\/]\s*(\d{1,2})\s*[月.\/]\s*(\d{1,2})/);
      if (m) {
        const y = 2018 + (m[2] === '元' ? 1 : parseInt(m[2], 10));
        const r = validDate(y, +m[3], +m[4]);
        if (r) return r;
      }
      m = line.match(/(?<!\d)(20\d{2}|\d{2})\s*[年\/.\-]\s*(\d{1,2})\s*[月\/.\-]\s*(\d{1,2})(?!\d)/);
      if (m) {
        let y = parseInt(m[1], 10);
        if (y < 100) y += 2000;
        const r = validDate(y, +m[2], +m[3]);
        if (r) return r;
      }
    }
    for (const line of lines) {
      const m = line.match(/(?<!\d)(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
      if (m) {
        let y = now.getFullYear();
        let r = validDate(y, +m[1], +m[2]);
        if (r && new Date(r) > now) r = validDate(y - 1, +m[1], +m[2]);
        if (r) return r;
      }
    }
    return null;
  }

  /** 時刻（HH:MM）を探す。日付と同じ行を優先し、営業時間のような範囲は使わない */
  function findTime(lines) {
    const DATE_RE = /(20\d{2}|\d{2}|[令今合信冷]\s*和\s*(元|\d{1,2})|R\s*(元|\d{1,2}))\s*[年\/.\-]\s*\d{1,2}\s*[月\/.\-]\s*\d{1,2}|\d{1,2}\s*月\s*\d{1,2}\s*日/;
    const SKIP = /営業|受付時間|時間帯|[〜~～]|\d{1,2}[:：]\d{2}\s*[-ー−]\s*\d{1,2}[:：]\d{2}|有効期限|期限/;
    const pick = (line) => {
      if (SKIP.test(line)) return null;
      let m = line.match(/(?<![\d:])(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*\d{2})?(?![\d:])/);
      if (!m) m = line.match(/(?<!\d)(\d{1,2})\s*時\s*(\d{1,2})\s*分/);
      if (!m) return null;
      const h = +m[1];
      const mi = +m[2];
      if (h > 23 || mi > 59) return null;
      return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    };
    for (const line of lines) {
      if (!DATE_RE.test(line)) continue;
      const t = pick(line);
      if (t) return t;
    }
    for (const line of lines) {
      const t = pick(line);
      if (t) return t;
    }
    return null;
  }

  /** 合計金額を探す */
  function findTotal(lines) {
    let best = null;
    const consider = (value, score, i) => {
      if (!value || value <= 0 || value > 10000000) return;
      if (!best || score > best.score || (score === best.score && value > best.value)) {
        best = { value, score, line: i };
      }
    };
    lines.forEach((line, i) => {
      if (NOT_TOTAL.test(line)) return;
      let score = 0;
      for (const w of TOTAL_WORDS) {
        if (w.re.test(line)) {
          score = Math.max(score, w.score);
        }
      }
      if (!score && SUBTOTAL_WORD.test(line)) score = 1;
      if (!score) return;
      let amounts = moneyIn(line);
      // 「合計」の行に数字がなければ次の行を見る
      if (!amounts.length && lines[i + 1] && !NOT_TOTAL.test(lines[i + 1])) amounts = moneyIn(lines[i + 1]);
      if (!amounts.length) return;
      const value = Math.max(...amounts.map((a) => a.value));
      consider(value, score, i);
    });
    if (best) return best.value;
    // 言葉で見つからないときは、¥付きの一番大きい金額（お預り・お釣りの行は除く）
    let max = 0;
    lines.forEach((line) => {
      if (/預|釣|つり|現\s*金|ポイント|対\s*象|税/.test(line)) return;
      findAmounts(line)
        .filter((a) => a.hasYen)
        .forEach((a) => {
          if (a.value > max && a.value <= 10000000) max = a.value;
        });
    });
    return max || null;
  }

  function cleanName(s) {
    return s
      .replace(/[¥]\s*$/, '')
      .replace(/[\s*※軽★#\-−:：.]+$/, '')
      .replace(/^[\s*※★#\-:：.]+/, '')
      .trim();
  }

  /** お店の名前を探す */
  function findStore(lines) {
    const top = lines.slice(0, 8);
    const candidates = top.filter((l) => {
      if (NOT_STORE.test(l)) return false;
      if (findDate([l])) return false;
      if (/^\d[\d\s,¥\-:\/.()]*$/.test(l)) return false;
      if (/\d{2,4}-\d{2,4}-\d{3,4}/.test(l)) return false;
      const letters = l.replace(/[\d\s¥,.\-:\/()]/g, '');
      return letters.length >= 2;
    });
    const hinted = candidates.find((l) => STORE_HINT.test(l));
    const pick = hinted || candidates[0] || '';
    // 紙のふちや影が「| _ " '」のような記号に読まれることがあるので、前後の記号を取る
    return cleanName(pick.replace(/\s*(様式|御中)$/, '').replace(/^[|_"'`~^,;!?\[\]{}<>\\/=+\s]+/, '').replace(/[|_"'`~^,;!?\[\]{}<>\\/=+\s]+$/, ''));
  }

  /** 品目（商品名と値段）を探す */
  function findItems(lines, total) {
    const items = [];
    for (const line of lines) {
      if (NOT_ITEM.test(line)) continue;
      if (findDate([line])) continue;
      const amounts = moneyIn(line);
      if (!amounts.length) continue;
      const last = amounts[amounts.length - 1];
      if (!last.hasYen && amounts.length === 1 && last.index === 0) continue;
      const name = cleanName(line.slice(0, last.index));
      if (!name || !/[^\d\s,.¥]/.test(name)) continue;
      if (total && last.value > total) continue;
      if (last.value <= 0) continue;
      items.push({ name, price: last.value });
    }
    return items;
  }

  /**
   * レシートの文字全体から情報を取り出す
   * @returns {{date: string|null, store: string, total: number|null, items: Array<{name:string, price:number}>, text: string}}
   */
  function parseReceipt(text, today) {
    const lines = toLines(text);
    const total = findTotal(lines);
    return {
      date: findDate(lines, today),
      time: findTime(lines),
      store: findStore(lines),
      total,
      items: findItems(lines, total),
      text: normalize(text),
    };
  }

  return { parseReceipt, normalize, toLines, findAmounts, findDate, findTime, findTotal, findStore, findItems };
});
