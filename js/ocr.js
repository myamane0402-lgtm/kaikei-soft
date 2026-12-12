/*
 * レシート画像の文字読み取り（OCR）。
 * 無料のオープンソース「Tesseract.js」を使い、ブラウザの中だけで読み取ります。
 * APIキーは不要で、画像が外部のサーバーに送られることはありません。
 * （初回だけ、読み取りプログラムと日本語データ 約5MB をダウンロードします）
 */
(function (root) {
  'use strict';

  const TESSERACT_VERSION = '5.1.1';
  const CDN = 'https://cdn.jsdelivr.net/npm';
  const CONFIG = {
    script: `${CDN}/tesseract.js@${TESSERACT_VERSION}/dist/tesseract.min.js`,
    integrity: 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F',
    workerPath: `${CDN}/tesseract.js@${TESSERACT_VERSION}/dist/worker.min.js`,
    corePath: `${CDN}/tesseract.js-core@${TESSERACT_VERSION}`,
    langPath: `${CDN}/@tesseract.js-data/jpn/4.0.0_best_int`,
  };

  let scriptPromise = null;
  let workerPromise = null;
  let progressHandler = null;

  function loadScript() {
    if (root.Tesseract) return Promise.resolve();
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = CONFIG.script;
      s.integrity = CONFIG.integrity;
      s.crossOrigin = 'anonymous';
      s.onload = () => resolve();
      s.onerror = () => {
        scriptPromise = null;
        reject(new Error('読み取りプログラムを読み込めませんでした。インターネットに接続しているか確認してください。'));
      };
      document.head.appendChild(s);
    });
    return scriptPromise;
  }

  const STATUS_JA = {
    'loading tesseract core': '読み取りプログラムを準備しています',
    'initializing tesseract': '読み取りプログラムを準備しています',
    'initialized tesseract': '読み取りプログラムを準備しています',
    'loading language traineddata': '日本語データを読み込んでいます（初回のみ少し時間がかかります）',
    'loading language traineddata (from cache)': '日本語データを読み込んでいます',
    'initializing api': '準備しています',
    'initialized api': '準備しています',
    'recognizing text': '文字を読み取っています',
  };

  function getWorker() {
    if (workerPromise) return workerPromise;
    workerPromise = (async () => {
      await loadScript();
      const worker = await root.Tesseract.createWorker('jpn', 1, {
        workerPath: CONFIG.workerPath,
        corePath: CONFIG.corePath,
        langPath: CONFIG.langPath,
        logger: (m) => {
          if (progressHandler) progressHandler(STATUS_JA[m.status] || '準備しています', m.progress || 0, m.status);
        },
      });
      await worker.setParameters({
        tessedit_pageseg_mode: '6',
        preserve_interword_spaces: '1',
      });
      return worker;
    })().catch((e) => {
      workerPromise = null;
      throw e;
    });
    return workerPromise;
  }

  /** 画像ファイル → ImageBitmap（スマホ写真の向きも反映） */
  async function toBitmap(blob) {
    if (root.createImageBitmap) {
      try {
        return await createImageBitmap(blob, { imageOrientation: 'from-image' });
      } catch (e) {
        /* 下の方法で読み込む */
      }
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('画像を開けませんでした。JPEG または PNG の画像を選んでください。'));
      };
      img.src = url;
    });
  }

  /** 画像を回転・縮小した canvas を作る */
  function drawToCanvas(src, maxSide, rotation, minSide) {
    const w0 = src.width;
    const h0 = src.height;
    let scale = Math.min(1, maxSide / Math.max(w0, h0));
    if (minSide && Math.max(w0, h0) * scale < minSide) scale = minSide / Math.max(w0, h0);
    const w = Math.round(w0 * scale);
    const h = Math.round(h0 * scale);
    const rot = ((rotation || 0) % 360 + 360) % 360;
    const canvas = document.createElement('canvas');
    canvas.width = rot % 180 === 0 ? w : h;
    canvas.height = rot % 180 === 0 ? h : w;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, -w / 2, -h / 2, w, h);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return canvas;
  }

  /** 読み取りやすいように白黒にしてコントラストを上げる */
  function enhance(canvas) {
    const ctx = canvas.getContext('2d');
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) {
      const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
      d[i] = g;
      hist[g | 0]++;
    }
    const total = d.length / 4;
    let lo = 0;
    let hi = 255;
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc > total * 0.01) {
        lo = i;
        break;
      }
    }
    acc = 0;
    for (let i = 255; i >= 0; i--) {
      acc += hist[i];
      if (acc > total * 0.05) {
        hi = i;
        break;
      }
    }
    const range = Math.max(1, hi - lo);
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / range));
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  const KaikeiOCR = {
    CONFIG,

    /** 保存用に画像を小さくする（JPEG、長い辺 1600px） */
    async compress(blob, rotation) {
      const bmp = await toBitmap(blob);
      const canvas = drawToCanvas(bmp, 1600, rotation);
      return new Promise((resolve) => canvas.toBlob((b) => resolve(b || blob), 'image/jpeg', 0.82));
    },

    /** 前処理用に、写真を向きを直した canvas にする（長い辺 3000px まで） */
    async photoCanvas(blob, rotation) {
      const bmp = await toBitmap(blob);
      return drawToCanvas(bmp, 3000, rotation);
    },

    /** canvas を JPEG の Blob にする */
    toJpeg(canvas, maxSide, quality) {
      const c = maxSide && Math.max(canvas.width, canvas.height) > maxSide ? drawToCanvas(canvas, maxSide, 0) : canvas;
      return new Promise((resolve) => c.toBlob((b) => resolve(b), 'image/jpeg', quality || 0.9));
    },

    /** 読み取りプログラムを先に準備しておく */
    warmUp() {
      return getWorker();
    },

    /**
     * 画像から文字を読み取る
     * @param {Blob|null} blob 画像（opts.canvas があるときは使わない）
     * @param {{rotation?: number, onProgress?: Function, canvas?: HTMLCanvasElement}} opts
     *   canvas: 前処理（切り抜き・白黒化）が済んだ画像。そのまま読み取る
     * @returns {Promise<{text: string, confidence: number}>}
     */
    async recognize(blob, opts) {
      const o = opts || {};
      progressHandler = o.onProgress || null;
      try {
        if (progressHandler) progressHandler('読み取りプログラムを準備しています', 0, 'start');
        const worker = await getWorker();
        let canvas = o.canvas;
        if (!canvas) {
          const bmp = await toBitmap(blob);
          canvas = enhance(drawToCanvas(bmp, 2200, o.rotation, 1400));
        }
        const { data } = await worker.recognize(canvas);
        return { text: data.text || '', confidence: data.confidence || 0 };
      } finally {
        progressHandler = null;
      }
    },
  };

  root.KaikeiOCR = KaikeiOCR;
})(typeof self !== 'undefined' ? self : this);
