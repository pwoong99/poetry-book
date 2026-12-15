// 서버와 주고받는 부분을 이 파일 하나에 모았습니다.
// 나중에 데이터베이스(예: Firebase)로 바꾸게 되면 이 파일만 고치면 화면 코드는 그대로 쓸 수 있습니다.
const API = (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function call(action, data = {}, opts = {}) {
    const url = (window.APP_CONFIG || {}).API_URL || '';
    if (!url || url.startsWith('PASTE')) {
      const e = new Error('서버 주소가 아직 설정되지 않았어요. (js/config.js의 API_URL)');
      e.fatal = true;
      throw e;
    }
    const retries = opts.retries ?? 2;
    let lastErr;
    for (let i = 0; i <= retries; i++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          // text/plain으로 보내야 GAS에서 사전 요청(CORS preflight) 없이 받습니다.
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action, ...data })
        });
        if (!res.ok) throw new Error('서버 응답 오류 (' + res.status + ')');
        const json = await res.json();
        if (!json.ok) {
          const e = new Error(json.error || '알 수 없는 오류가 났어요.');
          e.fatal = true; // 서버가 거절한 요청은 다시 보내지 않음
          throw e;
        }
        return json.data;
      } catch (e) {
        lastErr = e;
        if (e.fatal || i === retries) break;
        await sleep(700 * (i + 1) + Math.random() * 500);
      }
    }
    if (!lastErr.fatal && /fetch|network|Load failed/i.test(lastErr.message)) {
      lastErr = new Error('서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.');
    }
    throw lastErr;
  }

  function b64ToBlob(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime || 'application/octet-stream' });
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(new Error('파일을 읽지 못했어요.'));
      r.readAsDataURL(blob);
    });
  }

  // 서버에서 받은 파일({b64, mime})을 화면에서 쓸 수 있는 주소로 바꿈
  function fileToUrl(file) {
    return URL.createObjectURL(b64ToBlob(file.b64, file.mime));
  }

  /* 책장용 작은 표지 그림을 브라우저에 보관해 두고 다음부터 바로 씀 */
  const THUMB_PREFIX = 'pbt:';
  function thumbKeys() {
    try { return Object.keys(localStorage).filter((k) => k.startsWith(THUMB_PREFIX)).map((k) => k.slice(THUMB_PREFIX.length)); }
    catch (e) { return []; }
  }
  // t: { key, b64? } → 화면에 바로 쓸 수 있는 주소 (없으면 null)
  function thumbUrl(t) {
    if (!t || !t.key) return null;
    let b64 = t.b64;
    try {
      if (b64) localStorage.setItem(THUMB_PREFIX + t.key, b64);
      else b64 = localStorage.getItem(THUMB_PREFIX + t.key);
    } catch (e) { /* 저장 공간이 없으면 이번만 씀 */ }
    return b64 ? 'data:image/jpeg;base64,' + b64 : null;
  }

  return { call, b64ToBlob, blobToBase64, fileToUrl, thumbKeys, thumbUrl };
})();
