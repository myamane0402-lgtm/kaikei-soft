/*
 * 設定画面で選べる、レシートの写真を読めるAIモデルと料金の目安。
 * 料金は OpenAI の公式料金ページ（https://developers.openai.com/api/docs/pricing）で
 * 確かめた値です。料金が変わったら PRICES_AS_OF と各モデルの値を直してください。
 * ブラウザでは window.KaikeiModels、Node.js（テスト）では module.exports で使えます。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KaikeiModels = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PRICES_AS_OF = '2026-12-13';
  const PRICE_SOURCE = 'https://developers.openai.com/api/docs/pricing';

  // 料金はどれも 100万トークンあたりのドル（標準の料金）
  const MODELS = [
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', tag: 'いちばん安い', input: 0.1, output: 0.5, note: '料金を抑えたいとき。はっきり写ったレシート向き' },
    { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', tag: 'おすすめ', input: 1, output: 5, note: '正確さと料金のつり合いがよい、ふだん使いの標準' },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', tag: 'より高性能', input: 2, output: 10, note: 'Terra で読み違いが多いときに。料金は Terra の2倍' },
    { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', tag: '最高性能・高い', input: 8, output: 40, note: 'いちばん高性能。料金は Terra の8倍で、ふだんは不要' },
  ];

  // レシート1枚あたりのトークン数の目安。
  // 画像：このアプリは長い辺を2000ピクセル以下にして「high」で送るので、OpenAI の計算では最大約3,000トークン。
  // それに指示文（約600）を足して入力 約3,600。出力は読み取り結果と書き起こし・考える分で 約1,500 とみています。
  const PER_RECEIPT = { input: 3600, output: 1500 };
  // 円に直すときの目安のレート（実際の請求はドル建て）
  const YEN_PER_USD = 155;

  function find(id) {
    return MODELS.find((m) => m.id === id) || null;
  }
  /** トークン数からドルを計算する */
  function costUsd(model, inputTokens, outputTokens) {
    const m = typeof model === 'string' ? find(model) : model;
    if (!m) return null;
    return ((Number(inputTokens) || 0) * m.input + (Number(outputTokens) || 0) * m.output) / 1e6;
  }
  /** レシート1枚あたりのドルの目安 */
  function perReceiptUsd(model) {
    return costUsd(model, PER_RECEIPT.input, PER_RECEIPT.output);
  }
  function fmtUsd(v) {
    if (v == null) return '';
    if (v < 0.01) return '$' + v.toFixed(4);
    if (v < 1) return '$' + v.toFixed(3);
    return '$' + v.toFixed(2);
  }
  function fmtYen(usd) {
    if (usd == null) return '';
    const y = usd * YEN_PER_USD;
    if (y < 1) return '約' + (Math.round(y * 10) / 10).toFixed(1) + '円';
    if (y < 10) return '約' + (Math.round(y * 10) / 10).toFixed(1).replace(/\.0$/, '') + '円';
    return '約' + Math.round(y).toLocaleString('ja-JP') + '円';
  }

  return { PRICES_AS_OF, PRICE_SOURCE, MODELS, PER_RECEIPT, YEN_PER_USD, find, costUsd, perReceiptUsd, fmtUsd, fmtYen };
});
