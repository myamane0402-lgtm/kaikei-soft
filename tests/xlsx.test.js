const test = require('node:test');
const assert = require('node:assert');
const zlib = require('node:zlib');
const X = require('../js/xlsx.js');

/** 格納のみの ZIP を読んで、名前→中身（文字列）にする */
function unzip(bytes) {
  const buf = Buffer.from(bytes);
  const out = {};
  let pos = 0;
  while (buf.readUInt32LE(pos) === 0x04034b50) {
    const size = buf.readUInt32LE(pos + 18);
    const nameLen = buf.readUInt16LE(pos + 26);
    const extra = buf.readUInt16LE(pos + 28);
    const name = buf.slice(pos + 30, pos + 30 + nameLen).toString('utf8');
    const start = pos + 30 + nameLen + extra;
    const data = buf.slice(start, start + size);
    assert.strictEqual(buf.readUInt32LE(pos + 14), X.crc32(data), 'CRC ' + name);
    out[name] = data.toString('utf8');
    pos = start + size;
  }
  return out;
}

test('crc32 は zlib と同じ値', () => {
  const data = Buffer.from('クラブ会計 receipt 123');
  if (zlib.crc32) assert.strictEqual(X.crc32(data), zlib.crc32(data));
  assert.strictEqual(X.crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('列の名前と日付の数', () => {
  assert.strictEqual(X.colName(0), 'A');
  assert.strictEqual(X.colName(25), 'Z');
  assert.strictEqual(X.colName(26), 'AA');
  assert.strictEqual(X.excelDate('2026-12-13'), 46369);
  assert.strictEqual(X.excelDate('1900-03-01'), 61);
  assert.strictEqual(X.excelDate('不正'), null);
});

test('シート・数値・式・日付・特殊文字が入る', () => {
  const bytes = X.build([
    {
      name: '帳簿',
      rows: [
        [{ v: '日付', s: 'head' }, { v: '金額', s: 'head' }],
        [{ v: '2026-12-13', t: 'date' }, { v: 1200, t: 'num', s: 'yen' }],
        ['<お店&"A">', 300],
        [{ v: '合計', s: 'total' }, { f: 'SUM(B2:B3)', v: 1500, s: 'totalYen' }],
      ],
      cols: [12, 10],
      freeze: 1,
      filter: 'A1:B3',
    },
    { name: '集計/月別?', rows: [['a']] },
  ]);
  const files = unzip(bytes);
  assert.ok(files['[Content_Types].xml'].includes('/xl/worksheets/sheet2.xml'));
  const wb = files['xl/workbook.xml'];
  assert.ok(wb.includes('name="帳簿"'));
  assert.ok(wb.includes('name="集計月別"'), 'シート名から使えない文字を除く');
  assert.ok(wb.includes('_xlnm._FilterDatabase'));
  const sh = files['xl/worksheets/sheet1.xml'];
  assert.ok(sh.includes('<c r="A2" s="3"><v>46369</v></c>'));
  assert.ok(sh.includes('<c r="B2" s="2"><v>1200</v></c>'));
  assert.ok(sh.includes('&lt;お店&amp;&quot;A&quot;&gt;'));
  assert.ok(sh.includes('<f>SUM(B2:B3)</f><v>1500</v>'));
  assert.ok(sh.includes('state="frozen"'));
  assert.ok(sh.includes('<autoFilter ref="A1:B3"/>'));
});
