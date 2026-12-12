/*
 * ジャンル（勘定科目）の初期値と、レシートからジャンルを推測する処理。
 * ブラウザでは window.KaikeiCategories、Node.js（テスト）では module.exports で使えます。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KaikeiCategories = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_CATEGORIES = {
    expense: [
      '用具・備品',
      'ユニフォーム',
      '大会・登録費',
      '会場・施設費',
      '交通費',
      '飲食・差し入れ',
      '消耗品',
      '印刷・事務用品',
      '保険',
      '慶弔・記念品',
      'その他',
    ],
    income: ['会費', '寄付・協賛金', '補助金・助成金', '返金・賞金', '雑収入', 'その他'],
  };

  // ジャンルごとの手がかりになる言葉
  const KEYWORDS = {
    '用具・備品': ['スポーツ', 'ゼビオ', 'デポ', 'アルペン', 'ヒマラヤ', 'ミズノ', 'アシックス', 'アディダス', 'ナイキ', 'プーマ', 'ヨネックス', 'ボール', 'シューズ', 'スパイク', 'ラケット', 'ネット', 'ゴール', 'ビブス', 'グローブ', 'ミット', 'バット', '用具', '備品', 'コーン', 'マーカー', '空気入れ', 'ホイッスル', 'ベンチ', 'テント'],
    'ユニフォーム': ['ユニフォーム', 'ウェア', 'ウエア', 'シャツ', 'ソックス', 'ストッキング', 'ジャージ', '背番号', 'マーキング', 'プリント加工', 'パンツ', 'キャップ'],
    '大会・登録費': ['大会', '参加費', 'エントリー', '登録料', '登録費', '協会', '連盟', '審判', 'リーグ', '公式戦'],
    '会場・施設費': ['体育館', 'グラウンド', 'グランド', '施設', '使用料', '会場', 'コート', '公園', '利用料', '貸切', '会議室', 'センター'],
    '交通費': ['駐車', 'パーキング', 'ガソリン', 'ENEOS', 'エネオス', '出光', 'コスモ石油', '高速', 'ETC', 'NEXCO', '鉄道', 'JR', '電車', 'バス', 'タクシー', '交通', 'レンタカー', '乗車'],
    '飲食・差し入れ': ['コンビニ', 'セブン', 'ファミリーマート', 'ファミマ', 'ローソン', 'ミニストップ', 'デイリー', 'スーパー', 'イオン', 'イトーヨーカドー', '西友', 'ライフ', '弁当', 'おにぎり', 'お茶', 'ドリンク', '飲料', 'ジュース', 'パン', 'お菓子', '菓子', '食品', 'アイス', 'レストラン', '食堂', 'マクドナルド', 'ピザ', '寿司', '軽'],
    '消耗品': ['ダイソー', 'セリア', 'キャンドゥ', '100円', 'ドラッグ', '薬局', 'マツモトキヨシ', 'ウエルシア', 'スギ薬局', 'ツルハ', '湿布', 'テーピング', '救急', 'コールドスプレー', '絆創膏', '電池', 'ゴミ袋', '消耗', '洗剤', 'ホームセンター', 'カインズ', 'コーナン'],
    '印刷・事務用品': ['文具', '文房具', 'コピー', '印刷', 'プリント', '用紙', 'ファイル', 'ペン', '封筒', '切手', '郵便', 'はがき', 'キンコーズ', 'アスクル', 'ロフト', 'インク'],
    '保険': ['保険', 'スポーツ安全', '共済'],
    '慶弔・記念品': ['花', 'フラワー', '記念品', 'トロフィー', 'メダル', '賞状', '贈答', 'お祝い', '御祝', '香典', 'ギフト', '卒団', '表彰'],
    '会費': ['会費', '月謝', '年会費'],
    '寄付・協賛金': ['寄付', '協賛', 'スポンサー', '寄附'],
    '補助金・助成金': ['補助金', '助成金', '交付金'],
    '返金・賞金': ['返金', '賞金', '払戻'],
  };

  /** お店の名前を比べやすい形に（空白・記号を除く） */
  function storeKey(name) {
    return String(name || '')
      .normalize('NFKC')
      .replace(/[\s　・,.()（）「」\-ー_/]/g, '')
      .toLowerCase();
  }

  function countOf(text, word) {
    if (!word) return 0;
    let n = 0;
    let i = 0;
    while ((i = text.indexOf(word, i)) !== -1) {
      n++;
      i += word.length;
    }
    return n;
  }

  /**
   * レシートの解析結果からジャンルを推測する
   * @param {{store:string, text:string, items:Array}} parsed
   * @param {string[]} categories 選べるジャンル
   * @param {Object<string,string>} rules 覚えたお店 → ジャンル
   * @returns {{category: string, learned: boolean}}
   */
  function guessCategory(parsed, categories, rules) {
    const fallback = categories.includes('その他') ? 'その他' : categories[categories.length - 1];
    const key = storeKey(parsed.store);
    if (key && rules) {
      // 以前に選んだジャンル（お店の名前が一致・含まれる）を優先
      for (const [k, cat] of Object.entries(rules)) {
        if (!k || !categories.includes(cat)) continue;
        if (key === k || (k.length >= 3 && (key.includes(k) || k.includes(key)))) {
          return { category: cat, learned: true };
        }
      }
    }
    const store = String(parsed.store || '').normalize('NFKC');
    const text = String(parsed.text || '').normalize('NFKC');
    let best = null;
    for (const cat of categories) {
      const words = KEYWORDS[cat];
      if (!words) continue;
      let score = 0;
      for (const w of words) {
        const weight = w.length === 1 ? 0.5 : 1;
        score += countOf(text, w) * weight;
        if (store.includes(w)) score += 3;
      }
      if (score > 0 && (!best || score > best.score)) best = { cat, score };
    }
    return { category: best ? best.cat : fallback, learned: false };
  }

  // ジャンルの色（グラフやラベル用）
  const PALETTE = ['#2f7fd1', '#e0812f', '#2aa876', '#c94f6d', '#7b61c9', '#d4a72c', '#3fa3b8', '#8a6d5a', '#5c8a3a', '#b5579e', '#6b7a8f', '#e05c4b'];
  function colorOf(name, list) {
    const i = Math.max(0, list.indexOf(name));
    return PALETTE[i % PALETTE.length];
  }

  return { DEFAULT_CATEGORIES, KEYWORDS, storeKey, guessCategory, colorOf };
});
