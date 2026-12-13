// レシート解析のテスト。実行: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/parser.js');
const C = require('../js/categories.js');

// 実際にOCRで読み取った文字（¥が \ になる・数字に空白が入るなどの崩れを含む）
const SPORTS = `スポーツショップ ゼビオ
横浜青葉店
TEL 045-123-4567

2026年11月23日(月) 14:32

レジ909003 No.1234

サッカーボール 5号           \\3, 980
ビブス 190枚組                          \\2, 480
テービピング 38mm                        \\660
小計                                           \\7, 120
(内消費税等 10%             \\647)
合計                                     \\7, 120
お預り                                        \\10, 000
お釣り                                         \\2, 880`;

const CONV = `ファミリーマート
港北中央店
電話 :045-987-6543

2026/12/05(土) 09:15

お茶 500mL                        \\140軽
スポーツドリンク                     \\160軽
おにぎり 鮭                          \\180軽
合計                                     \\480
(8対象                                 \\480)
現金                                     500
釣銭                                      \\20`;

const GYM = `領収書
港北区スポーツセンター 様式
令和8年10月12日
金額 \\4, 200-
但し 体育館使用料として
上記正に領収いたしました`;

test('スポーツ店のレシート', () => {
  const r = P.parseReceipt(SPORTS);
  assert.equal(r.date, '2026-11-23');
  assert.equal(r.total, 7120);
  assert.match(r.store, /ゼビオ/);
  assert.deepEqual(
    r.items.map((i) => i.price),
    [3980, 2480, 660]
  );
  assert.match(r.items[0].name, /サッカーボール/);
});

test('コンビニのレシート（軽減税率マーク付き）', () => {
  const r = P.parseReceipt(CONV);
  assert.equal(r.date, '2026-12-05');
  assert.equal(r.total, 480);
  assert.match(r.store, /ファミリーマート/);
  assert.equal(r.items.length, 3);
  assert.equal(r.items[1].name, 'スポーツドリンク');
});

test('手書き風の領収書（令和）', () => {
  const r = P.parseReceipt(GYM);
  assert.equal(r.date, '2026-10-12');
  assert.equal(r.total, 4200);
  assert.match(r.store, /スポーツセンター/);
});

test('合計の数字が次の行にある', () => {
  const r = P.parseReceipt('ABC商店\n2026-01-05\nパン ¥300\n牛乳 ¥250\n合計\n¥550\nお預り ¥1,000');
  assert.equal(r.total, 550);
  assert.equal(r.date, '2026-01-05');
});

test('合計の言葉がないときは¥付きの最大額', () => {
  const r = P.parseReceipt('テスト店\nりんご ¥120\nみかん ¥380\n');
  assert.equal(r.total, 380);
});

test('全角数字と円表記', () => {
  const r = P.parseReceipt('○○文具店\n２０２６年３月１日\n合計　１，２００円');
  assert.equal(r.total, 1200);
  assert.equal(r.date, '2026-03-01');
});

test('電話番号を日付と間違えない', () => {
  assert.equal(P.findDate(['TEL 03-1234-5678']), null);
});

test('月日だけなら今年（未来なら去年）', () => {
  const today = new Date(2026, 11, 12);
  assert.equal(P.findDate(['12月1日'], today), '2026-12-01');
  assert.equal(P.findDate(['12月25日'], today), '2025-12-25');
});

test('ジャンルの自動判定', () => {
  const cats = C.DEFAULT_CATEGORIES.expense;
  assert.equal(C.guessCategory(P.parseReceipt(SPORTS), cats, {}).category, '用具・備品');
  assert.equal(C.guessCategory(P.parseReceipt(CONV), cats, {}).category, '飲食・差し入れ');
  assert.equal(C.guessCategory(P.parseReceipt(GYM), cats, {}).category, '会場・施設費');
});

test('覚えたお店のジャンルを優先する', () => {
  const cats = C.DEFAULT_CATEGORIES.expense;
  const rules = { [C.storeKey('ファミリーマート')]: '消耗品' };
  const g = C.guessCategory(P.parseReceipt(CONV), cats, rules);
  assert.equal(g.category, '消耗品');
  assert.equal(g.learned, true);
});

test('令和がOCRで崩れても日付を読める', () => {
  assert.equal(P.findDate(['信和8年10月12日']), '2026-10-12');
  assert.equal(P.findDate(['今和8年1月5日']), '2026-01-05');
});

test('お店の名前の前後についた記号を取る', () => {
  assert.equal(P.findStore(['| スポーツショップ ミナト', '2026年11月23日']), 'スポーツショップ ミナト');
  assert.equal(P.findStore(['_ みなと市スポーツセンター']), 'みなと市スポーツセンター');
});

test('時刻を読み取る（日付の行を優先し、営業時間や電話番号は使わない）', () => {
  assert.equal(P.parseReceipt(SPORTS).time, '14:32');
  assert.equal(P.parseReceipt(CONV).time, '09:15');
  assert.equal(P.findTime(['ご利用日DATE 2026/12/11 17:42:43']), '17:42');
  assert.equal(P.findTime(['営業時間 10:00〜21:00', '2026年1月2日 8時05分']), '08:05');
  assert.equal(P.findTime(['TEL 03-1234-5678', '合計 ¥1,200']), null);
  assert.equal(P.findTime(['営業時間 10:00-21:00']), null);
  assert.equal(P.findTime(['2026/1/2 25:61']), null);
});

const M = require('../js/models.js');
test('モデルの料金の目安（公式料金ページの値と、確かめた日付）', () => {
  assert.match(M.PRICES_AS_OF, /^\d{4}-\d{2}-\d{2}$/);
  const ids = M.MODELS.map((m) => m.id);
  assert.deepEqual(ids, ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra']);
  const terra = M.find('gpt-6.1-terra');
  assert.equal(terra.input, 1);
  assert.equal(terra.output, 5);
  // 入力 3,600・出力 1,500 トークン → $0.0036 + $0.0075
  assert.ok(Math.abs(M.perReceiptUsd('gpt-6.1-terra') - 0.0111) < 1e-9);
  assert.ok(M.perReceiptUsd('gpt-6-luna') < M.perReceiptUsd('gpt-6.1-terra'));
  assert.equal(M.costUsd('no-such', 1, 1), null);
  assert.equal(M.fmtUsd(0.0111), '$0.011');
  assert.equal(M.fmtYen(0.0111), '約1.7円');
});
