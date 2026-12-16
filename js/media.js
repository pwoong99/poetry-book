// 작품 이미지·PDF 변환, 낭독 녹음·MP3 변환 도우미
const Media = (() => {
  const MAX_SIDE = 1600;        // 작품 긴 변 최대 픽셀
  const JPEG_QUALITY = 0.85;
  const AUDIO_RATE = 22050;     // 낭독용으로 충분한 품질
  const AUDIO_KBPS = 64;
  const MAX_AUDIO_SEC = 180;    // 3분

  const yieldUI = () => new Promise((r) => setTimeout(r, 0));

  function canvasToJpeg(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('이미지를 만들지 못했어요.'))), 'image/jpeg', JPEG_QUALITY);
    });
  }

  function loadImageEl(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
      img.onerror = () => reject(new Error('이 사진은 열 수 없어요. JPG나 PNG로 올려 주세요.'));
      img.src = url;
    });
  }

  async function imageToJpeg(file) {
    const img = await loadImageEl(file); // 브라우저가 사진 회전(EXIF)을 반영해 줌
    const w = img.naturalWidth, h = img.naturalHeight;
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); // 투명 PNG 배경
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return { blob: await canvasToJpeg(c), pages: 1 };
  }

  async function openPdf(file) {
    if (!window.pdfjsLib) throw new Error('PDF 도구를 불러오지 못했어요. 새로고침 후 다시 해 주세요.');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
    try {
      return await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    } catch (e) {
      throw new Error('이 PDF는 열 수 없어요. 다른 파일로 해 주세요.');
    }
  }

  async function renderPdfPage(pdf, n) {
    const page = await pdf.getPage(n);
    const v1 = page.getViewport({ scale: 1 });
    const scale = Math.min(3, MAX_SIDE / Math.max(v1.width, v1.height));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return canvasToJpeg(c);
  }

  async function pdfToJpeg(file) {
    const pdf = await openPdf(file);
    return { blob: await renderPdfPage(pdf, 1), pages: pdf.numPages };
  }

  // PDF 모든 쪽 → JPG 여러 장 (최대 max쪽)
  async function pdfToJpegs(file, max, onProgress) {
    const pdf = await openPdf(file);
    const n = Math.min(pdf.numPages, max);
    const blobs = [];
    for (let i = 1; i <= n; i++) {
      if (onProgress) onProgress(i, n);
      blobs.push(await renderPdfPage(pdf, i));
    }
    return { blobs, total: pdf.numPages };
  }

  // 사진이든 PDF든 작품용 JPG 하나로
  async function prepareArtwork(file) {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    return isPdf ? pdfToJpeg(file) : imageToJpeg(file);
  }

  /* ───── 낭독 음성 ───── */

  async function decode(blob) {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = new AC();
    try {
      const buf = await blob.arrayBuffer();
      return await new Promise((res, rej) => ac.decodeAudioData(buf, res, rej));
    } finally {
      if (ac.close) ac.close();
    }
  }

  // 어떤 음성 파일이든 MP3(모노, 22kHz, 64kbps)로 바꿔 크기를 줄이고
  // 아이폰·안드로이드 어디서나 재생되게 함
  async function toMp3(blob, onProgress) {
    if (!window.lamejs) throw new Error('MP3 변환 도구가 없어요.');
    const decoded = await decode(blob);
    if (decoded.duration > MAX_AUDIO_SEC + 1) {
      const e = new Error('낭독은 3분 이내로 해 주세요. (지금 ' + Math.round(decoded.duration) + '초)');
      e.user = true;
      throw e;
    }
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const len = Math.max(1, Math.ceil(decoded.duration * AUDIO_RATE));
    const off = new OAC(1, len, AUDIO_RATE);
    const src = off.createBufferSource();
    src.buffer = decoded; src.connect(off.destination); src.start(0);
    const rendered = await off.startRendering();
    const data = rendered.getChannelData(0);

    // 작게 녹음된 목소리는 알맞게 키움
    let peak = 0;
    for (let i = 0; i < data.length; i++) { const a = Math.abs(data[i]); if (a > peak) peak = a; }
    const gain = peak > 0 && peak < 0.6 ? Math.min(3, 0.9 / peak) : 1;

    const enc = new lamejs.Mp3Encoder(1, AUDIO_RATE, AUDIO_KBPS);
    const BLOCK = 1152;
    const i16 = new Int16Array(BLOCK);
    const chunks = [];
    for (let i = 0, n = 0; i < data.length; i += BLOCK, n++) {
      const size = Math.min(BLOCK, data.length - i);
      for (let j = 0; j < size; j++) {
        let s = data[i + j] * gain;
        s = s > 1 ? 1 : s < -1 ? -1 : s;
        i16[j] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      const mp3 = enc.encodeBuffer(i16.subarray(0, size));
      if (mp3.length) chunks.push(new Uint8Array(mp3));
      if (n % 150 === 0) { if (onProgress) onProgress(i / data.length); await yieldUI(); }
    }
    const end = enc.flush();
    if (end.length) chunks.push(new Uint8Array(end));
    if (onProgress) onProgress(1);
    return { blob: new Blob(chunks, { type: 'audio/mpeg' }), duration: decoded.duration };
  }

  // 녹음기
  function pickRecorderType() {
    if (!window.MediaRecorder) return null;
    const types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
    return types.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
  }

  function canRecord() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  async function startRecording({ onTick, onAutoStop } = {}) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    const type = pickRecorderType();
    const rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream);
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
    const started = Date.now();
    const timer = setInterval(() => {
      const sec = (Date.now() - started) / 1000;
      if (onTick) onTick(sec);
      if (sec >= MAX_AUDIO_SEC) { stop(); if (onAutoStop) onAutoStop(); }
    }, 250);
    let stopped = null;
    function stop() {
      if (stopped) return stopped;
      stopped = new Promise((resolve) => {
        rec.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          resolve(new Blob(parts, { type: rec.mimeType || type || 'audio/webm' }));
        };
      });
      clearInterval(timer);
      if (rec.state !== 'inactive') rec.stop();
      return stopped;
    }
    rec.start(1000);
    return { stop };
  }

  function extOf(mime) {
    if (/mpeg|mp3/.test(mime)) return 'mp3';
    if (/mp4|m4a|aac/.test(mime)) return 'm4a';
    if (/ogg/.test(mime)) return 'ogg';
    if (/wav/.test(mime)) return 'wav';
    return 'webm';
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  // 책장용 작은 표지 그림 (가로 400px)
  async function makeThumb(blob, width = 400) {
    const img = await loadImageEl(blob);
    const scale = Math.min(1, width / img.naturalWidth);
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('작은 그림을 만들지 못했어요.'))), 'image/jpeg', 0.8));
  }

  return { makeThumb, prepareArtwork, pdfToJpegs, imageToJpeg, toMp3, canRecord, startRecording, extOf, fmtTime, MAX_AUDIO_SEC };
})();
