/*
 * レシート写真の前処理（読み取りの前に、写真を読みやすく整える）。
 *
 * 1. 写真の中からレシート（白い紙）の部分を探して切り抜く
 * 2. 斜めや台形に写っていたら、まっすぐに直す（台形補正）
 * 3. 影や明るさのむらを取り、文字をくっきりさせる（白黒にする）
 *
 * 画像処理には OpenCV（OpenCV.js、オープンソース）を使います。
 * 初回だけ OpenCV のプログラム（約10MB）をダウンロードし、あとはブラウザに保存されたものを使います。
 * OpenCV を読み込めないときは、同じ考え方の簡易版（切り抜きと明るさのむら取り）で処理します。
 * 画像はこの端末の中だけで処理し、外部には送りません。
 */
(function (root) {
  'use strict';

  const OPENCV = {
    script: 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js',
    integrity: 'sha384-XsTfGA62I8LzqS3D7IcgiSOCrJuECWLcg4s1M0AnrkDCcJ8lXX+j+qdg+o6t7KZa',
  };
  const LOAD_TIMEOUT_MS = 90000;

  let cvPromise = null;

  /**
   * OpenCV.js を読み込む（1回だけ）。{ cv } を返し、失敗したら null を返す。
   * ※ OpenCV の本体は then を持つので、そのまま Promise で返すと終わらなくなる。
   *   いったん { cv } に包んで受け渡す。
   */
  function loadBox(onProgress) {
    if (cvPromise) return cvPromise;
    cvPromise = new Promise((resolve) => {
      if (root.cv && root.cv.Mat) return resolve({ cv: root.cv });
      if (onProgress) onProgress('画像を整えるプログラム（OpenCV）を準備しています（初回のみ約10MB）');
      let settled = false;
      const done = (cv) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!cv) cvPromise = null; // 次の読み取りでもう一度試す
        resolve(cv ? { cv } : null);
      };
      const timer = setTimeout(() => done(null), LOAD_TIMEOUT_MS);
      const s = document.createElement('script');
      s.src = OPENCV.script;
      s.integrity = OPENCV.integrity;
      s.crossOrigin = 'anonymous';
      s.async = true;
      s.onerror = () => done(null);
      s.onload = () => {
        const c = root.cv;
        if (!c) return done(null);
        if (c.Mat) return done(c);
        // 準備ができるまで待つ（形式が版によって違うので、どれでも分かるようにする）
        // ※ then を持つオブジェクトを await すると止まることがあるので、コールバックで受け取る
        if (typeof c.then === 'function') {
          try {
            c.then((m) => {
              const mod = m && m.Mat ? m : c;
              if (mod.Mat) {
                root.cv = mod;
                done(mod);
              }
            });
          } catch (e) {
            /* 下の方法で待つ */
          }
        }
        const prev = c.onRuntimeInitialized;
        c.onRuntimeInitialized = () => {
          if (typeof prev === 'function') prev();
          done(root.cv && root.cv.Mat ? root.cv : c);
        };
        const poll = setInterval(() => {
          if (settled) return clearInterval(poll);
          const cur = root.cv;
          if (cur && cur.Mat) {
            clearInterval(poll);
            done(cur);
          }
        }, 250);
      };
      document.head.appendChild(s);
    });
    return cvPromise;
  }

  // ---------- 共通 ----------

  function canvasOf(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  /** 長い辺を maxSide 以下に縮めた canvas */
  function scaled(src, maxSide) {
    const s = Math.min(1, maxSide / Math.max(src.width, src.height));
    const c = canvasOf(src.width * s, src.height * s);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return { canvas: c, scale: s };
  }
  /** 4つの角を 左上・右上・右下・左下 の順に並べる */
  function orderCorners(pts) {
    const bySum = pts.slice().sort((a, b) => a.x + a.y - (b.x + b.y));
    const byDiff = pts.slice().sort((a, b) => a.y - a.x - (b.y - b.x));
    return [bySum[0], byDiff[0], bySum[3], byDiff[3]];
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  /** OCR に向いた大きさ：レシートの幅がおよそ 1100〜1400px（文字の高さ 25〜40px くらい） */
  function ocrWidth(w) {
    return Math.max(1100, Math.min(1400, w));
  }

  // ---------- OpenCV 版 ----------

  /** レシートの四隅を探す（見つからなければ null） */
  function findReceiptCV(cv, small) {
    const src = cv.imread(small);
    const hsv = new cv.Mat();
    const gray = new cv.Mat();
    const mask = new cv.Mat();
    const tmp = new cv.Mat();
    const contours = new cv.MatVector();
    const hier = new cv.Mat();
    const mats = [src, hsv, gray, mask, tmp, contours, hier];
    try {
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
      const rgb = new cv.Mat();
      mats.push(rgb);
      cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
      const ch = new cv.MatVector();
      mats.push(ch);
      cv.split(hsv, ch);
      const sat = ch.get(1);
      mats.push(sat);
      // 明るい（大津の方法）かつ色が薄い（白い紙）ところ
      const bright = new cv.Mat();
      const pale = new cv.Mat();
      mats.push(bright, pale);
      const otsu = cv.threshold(gray, bright, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      cv.threshold(sat, pale, 70, 255, cv.THRESH_BINARY_INV);
      cv.bitwise_and(bright, pale, mask);
      // 文字のすき間を埋め、細かいゴミを消す
      const k = Math.max(5, Math.round(Math.max(small.width, small.height) / 60)) | 1;
      const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(k, k));
      mats.push(kernel);
      cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, kernel);
      cv.morphologyEx(mask, mask, cv.MORPH_OPEN, kernel);
      cv.findContours(mask, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      let best = null;
      let bestArea = 0;
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        const a = cv.contourArea(c);
        if (a > bestArea) {
          if (best) best.delete();
          best = c;
          bestArea = a;
        } else c.delete();
      }
      const imgArea = small.width * small.height;
      if (!best || bestArea < imgArea * 0.04) {
        if (best) best.delete();
        return null;
      }
      mats.push(best);
      const hull = new cv.Mat();
      const approx = new cv.Mat();
      mats.push(hull, approx);
      cv.convexHull(best, hull, false, true);
      const peri = cv.arcLength(hull, true);
      let pts = null;
      for (const eps of [0.02, 0.03, 0.045]) {
        cv.approxPolyDP(hull, approx, eps * peri, true);
        if (approx.rows === 4) {
          pts = [];
          for (let i = 0; i < 4; i++) pts.push({ x: approx.data32S[i * 2], y: approx.data32S[i * 2 + 1] });
          break;
        }
      }
      if (pts) {
        // 四角形が輪郭の面積とかけ離れていたら（ちぎれた紙など）、回転した外接長方形を使う
        const quadArea = cv.contourArea(approx);
        if (quadArea > bestArea * 1.35) pts = null;
      }
      if (!pts) {
        const r = cv.minAreaRect(hull);
        pts = cv.RotatedRect.points(r).map((p) => ({ x: p.x, y: p.y }));
      }
      return { corners: orderCorners(pts), coverage: bestArea / imgArea, otsu };
    } finally {
      mats.forEach((m) => {
        try {
          m.delete();
        } catch (e) {
          /* 解放済み */
        }
      });
    }
  }

  /** 四隅を使ってまっすぐな長方形に直す */
  function warpCV(cv, full, corners) {
    const [tl, tr, br, bl] = corners;
    let w = Math.max(dist(tl, tr), dist(bl, br));
    let h = Math.max(dist(tl, bl), dist(tr, br));
    const s = ocrWidth(w) / w;
    w = Math.round(w * s);
    h = Math.round(h * s);
    // 長すぎるレシートは高さを抑える（メモリ対策）
    if (h > 6000) {
      w = Math.round((w * 6000) / h);
      h = 6000;
    }
    const src = cv.imread(full);
    const dst = new cv.Mat();
    const from = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
    const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
    const M = cv.getPerspectiveTransform(from, to);
    try {
      cv.warpPerspective(src, dst, M, new cv.Size(w, h), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
      const out = canvasOf(w, h);
      cv.imshow(out, dst);
      return out;
    } finally {
      [src, dst, from, to, M].forEach((m) => m.delete());
    }
  }

  /**
   * 文字をくっきりさせる：
   *   明るさのむら（影）を取る → コントラストを上げる → 適応的二値化（白黒）
   */
  function cleanCV(cv, canvas) {
    const src = cv.imread(canvas);
    const gray = new cv.Mat();
    const bg = new cv.Mat();
    const norm = new cv.Mat();
    const bin = new cv.Mat();
    const mats = [src, gray, bg, norm, bin];
    try {
      cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
      // 背景（紙の明るさ）を推定：文字を消すように膨張してからぼかす
      const k = Math.max(15, Math.round(canvas.width / 40)) | 1;
      const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(k, k));
      mats.push(kernel);
      cv.dilate(gray, bg, kernel);
      cv.medianBlur(bg, bg, k);
      // 文字 ÷ 背景 で、影や照明のむらを消す
      cv.divide(gray, bg, norm, 255);
      cv.normalize(norm, norm, 0, 255, cv.NORM_MINMAX);
      // 文字の太さに合わせたブロックで白黒にする
      const block = Math.max(21, Math.round(canvas.width / 40)) | 1;
      cv.adaptiveThreshold(norm, bin, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, block, 12);
      // 点のようなノイズを取る
      cv.medianBlur(bin, bin, 3);
      const out = canvasOf(canvas.width, canvas.height);
      cv.imshow(out, bin);
      const soft = canvasOf(canvas.width, canvas.height);
      cv.imshow(soft, norm);
      return { binary: out, gray: soft };
    } finally {
      mats.forEach((m) => m.delete());
    }
  }

  // ---------- OpenCV を使えないときの簡易版 ----------

  function grayData(canvas) {
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const g = new Uint8ClampedArray(canvas.width * canvas.height);
    const s = new Uint8ClampedArray(canvas.width * canvas.height);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) {
      const r = data[i];
      const gg = data[i + 1];
      const b = data[i + 2];
      g[j] = (r * 299 + gg * 587 + b * 114) / 1000;
      const mx = Math.max(r, gg, b);
      s[j] = mx ? ((mx - Math.min(r, gg, b)) * 255) / mx : 0;
    }
    return { g, s };
  }
  function otsu(g) {
    const hist = new Float64Array(256);
    for (let i = 0; i < g.length; i++) hist[g[i]]++;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0;
    let wB = 0;
    let best = 0;
    let t = 128;
    for (let i = 0; i < 256; i++) {
      wB += hist[i];
      if (!wB) continue;
      const wF = g.length - wB;
      if (!wF) break;
      sumB += i * hist[i];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) {
        best = v;
        t = i;
      }
    }
    return t;
  }
  /** 白い紙のいちばん大きなかたまりの範囲（見つからなければ null） */
  function findReceiptBox(small) {
    const W = small.width;
    const H = small.height;
    const { g, s } = grayData(small);
    const t = otsu(g);
    const m = new Uint8Array(W * H);
    for (let i = 0; i < m.length; i++) m[i] = g[i] > t && s[i] < 70 ? 1 : 0;
    const seen = new Uint8Array(W * H);
    const stack = new Int32Array(W * H);
    let best = null;
    for (let start = 0; start < m.length; start++) {
      if (!m[start] || seen[start]) continue;
      let n = 0;
      let top = 0;
      stack[top++] = start;
      seen[start] = 1;
      let x0 = W;
      let y0 = H;
      let x1 = 0;
      let y1 = 0;
      while (top) {
        const p = stack[--top];
        n++;
        const x = p % W;
        const y = (p - x) / W;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        const nb = [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1];
        for (const q of nb) {
          if (q >= 0 && m[q] && !seen[q]) {
            seen[q] = 1;
            stack[top++] = q;
          }
        }
      }
      if (!best || n > best.n) best = { n, x0, y0, x1, y1 };
    }
    if (!best || best.n < W * H * 0.04) return null;
    return best;
  }
  /** 積分画像で周りの平均を取り、明るさのむらを取って文字を濃くする */
  function flatten(canvas) {
    const W = canvas.width;
    const H = canvas.height;
    const { g } = grayData(canvas);
    const I = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += g[y * W + x];
        I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
      }
    }
    const r = Math.max(12, Math.round(W / 50));
    const ctx = canvas.getContext('2d');
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    for (let y = 0; y < H; y++) {
      const ya = Math.max(0, y - r);
      const yb = Math.min(H, y + r + 1);
      for (let x = 0; x < W; x++) {
        const xa = Math.max(0, x - r);
        const xb = Math.min(W, x + r + 1);
        const sum = I[yb * (W + 1) + xb] - I[ya * (W + 1) + xb] - I[yb * (W + 1) + xa] + I[ya * (W + 1) + xa];
        const mean = sum / ((yb - ya) * (xb - xa));
        const v = g[y * W + x];
        // 周りの明るさで割って、影やむらを消す（紙は白、文字は黒に近づく）
        const ratio = mean > 0 ? v / mean : 1;
        const out = Math.max(0, Math.min(255, (ratio - 0.55) * 255 / 0.4));
        const i = (y * W + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = out;
        d[i + 3] = 255;
      }
    }
    const out = canvasOf(W, H);
    out.getContext('2d').putImageData(img, 0, 0);
    return out;
  }

  // ---------- まとめ ----------

  /**
   * 写真を読み取り向けに整える。
   * @param {HTMLCanvasElement} photo 向きを直した写真（大きいまま）
   * @param {{onProgress?: Function, useOpenCV?: boolean}} opts
   * @returns {Promise<{ocr: HTMLCanvasElement, color: HTMLCanvasElement, cropped: boolean, engine: string}>}
   *   ocr: 文字読み取り（Tesseract）用の白黒画像、color: AIに送る用のカラー画像（切り抜き・補正済み）
   */
  async function prepare(photo, opts) {
    const o = opts || {};
    const loaded = o.useOpenCV === false ? null : await loadBox(o.onProgress);
    const cv = loaded ? loaded.cv : null;
    if (o.onProgress) o.onProgress('レシートの部分を探して、まっすぐに直しています');
    const { canvas: small, scale } = scaled(photo, 900);
    if (cv) {
      try {
        const found = findReceiptCV(cv, small);
        let color = photo;
        if (found && found.coverage < 0.97) {
          const corners = found.corners.map((p) => ({ x: p.x / scale, y: p.y / scale }));
          color = warpCV(cv, photo, corners);
        } else {
          const w = ocrWidth(photo.width);
          color = scaled(photo, Math.max(photo.width, photo.height) * (w / photo.width)).canvas;
        }
        const { binary, gray } = cleanCV(cv, color);
        return { ocr: binary, gray, color, cropped: !!found, engine: 'opencv' };
      } catch (e) {
        console.warn('OpenCV での前処理に失敗しました', e);
      }
    }
    // 簡易版
    const box = findReceiptBox(small);
    let color = photo;
    if (box) {
      const pad = 0.02 * Math.max(small.width, small.height);
      const x0 = Math.max(0, (box.x0 - pad) / scale);
      const y0 = Math.max(0, (box.y0 - pad) / scale);
      const x1 = Math.min(photo.width, (box.x1 + pad) / scale);
      const y1 = Math.min(photo.height, (box.y1 + pad) / scale);
      const s = ocrWidth(x1 - x0) / (x1 - x0);
      color = canvasOf((x1 - x0) * s, (y1 - y0) * s);
      const ctx = color.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(photo, x0, y0, x1 - x0, y1 - y0, 0, 0, color.width, color.height);
    }
    return { ocr: flatten(color), color, cropped: !!box, engine: 'simple' };
  }

  root.KaikeiPrep = { prepare, loadOpenCV: loadBox, OPENCV };
})(typeof self !== 'undefined' ? self : this);
