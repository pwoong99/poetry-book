// 학생 화면: 로그인 → 제목·작품·낭독 → 제출
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN_KEY = 'poetry-student-token';

  let token = sessionStorage.getItem(TOKEN_KEY) || '';
  let me = null;           // 지금 고른 문집의 내 작품 (no, name, title, hasImage, hasAudio, status)
  let student = null;      // { no, name }
  let bookId = '';
  let bookTitle = '';
  let newArt = null;      // Blob (JPG) — 한 장 문집
  let newArtKind = '';    // 'photo' | 'pdf'
  let maxPages = 1;       // 이 문집에서 올릴 수 있는 쪽 수 (1이면 한 장 문집)
  let pages = [];         // 여러 장 문집: [{ keep: 기존 쪽 번호, url } | { blob, url }]
  let pagesKind = '';     // 'photo' | 'pdf'
  let pagesDirty = false;
  let pagesGen = 0;
  let newAudio = null;    // { blob, mime, ext }
  let removeAudio = false; // 올라간 낭독 지우기
  let recorder = null;
  let busy = false;

  $('maker').textContent = `만든이 ${APP_CONFIG.MAKER} · ${APP_CONFIG.VERSION}`;

  function msg(boxId, text, type = 'info') {
    $(boxId).innerHTML = text ? `<div class="msg ${type}">${text}</div>` : '';
  }
  function toast(t) {
    const el = $('toast'); el.textContent = t; el.classList.add('show');
    clearTimeout(el._h); el._h = setTimeout(() => el.classList.remove('show'), 2600);
  }
  function show(view) {
    ['loginView', 'booksView', 'mainView', 'bootMsg'].forEach((v) => $(v).classList.toggle('hidden', v !== view));
  }

  /* ───── 로그인: 번호·이름 고르기 → 비밀번호 ───── */
  let picked = null;

  if (token) {
    show('bootMsg');
    API.call('studentMe', { token })
      .then((st) => { student = st; showBooks(true); })
      .catch(() => { token = ''; sessionStorage.removeItem(TOKEN_KEY); startLogin(); });
  } else {
    startLogin();
  }

  async function startLogin() {
    show('loginView');
    $('pickStep').classList.remove('hidden');
    $('pwStep').classList.add('hidden');
    try {
      const list = await API.call('studentRoster');
      const box = $('roster');
      box.innerHTML = '';
      if (!list.length) { box.innerHTML = '<p class="hint">아직 등록된 학생이 없어요. 선생님께 알려 주세요.</p>'; return; }
      list.forEach((s) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.innerHTML = `<span class="rn">${esc(s.no)}</span><span>${esc(s.name)}</span>`;
        b.addEventListener('click', () => pick(s));
        box.appendChild(b);
      });
    } catch (err) {
      $('roster').innerHTML = '';
      msg('rosterMsg', esc(err.message) + ' <button class="btn small" onclick="location.reload()">다시 시도</button>', 'error');
    }
  }

  function pick(s) {
    picked = s;
    $('pickedName').textContent = `${s.no}번 ${s.name}`;
    $('lpw').value = '';
    msg('loginMsg', '');
    $('pickStep').classList.add('hidden');
    $('pwStep').classList.remove('hidden');
    setTimeout(() => $('lpw').focus(), 50);
  }

  $('backBtn').addEventListener('click', () => {
    picked = null;
    $('pwStep').classList.add('hidden');
    $('pickStep').classList.remove('hidden');
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!picked) return;
    const btn = $('loginBtn');
    btn.disabled = true; btn.textContent = '확인 중…';
    msg('loginMsg', '');
    try {
      const r = await API.call('studentLogin', { no: picked.no, pw: $('lpw').value.trim() });
      token = r.token; student = r.student;
      sessionStorage.setItem(TOKEN_KEY, token);
      showBooks(true);
    } catch (err) {
      msg('loginMsg', esc(err.message), 'error');
    } finally {
      btn.disabled = false; btn.textContent = '들어가기';
    }
  });

  document.querySelectorAll('.logout').forEach((b) => b.addEventListener('click', () => {
    if (dirty() && !confirm('아직 제출하지 않은 내용이 있어요. 나갈까요?')) return;
    sessionStorage.removeItem(TOKEN_KEY);
    me = null;
    location.reload();
  }));

  /* ───── 문집 고르기 ───── */
  const PALETTE = [['#b5543c', '#e7a77f'], ['#3f6b8f', '#9cc0dc'], ['#4f7d5a', '#a9cfa8'], ['#7a5a96', '#c7b1dd'], ['#a8842c', '#e6cf86'], ['#3e7d7a', '#9fd1cc']];
  const STATUS_LABEL = { '미제출': '아직 제출 전', '검토중': '선생님 확인 중', '공개': '문집에 실렸어요', '숨김': '잠시 숨김' };

  async function showBooks(autoEnter) {
    show('booksView');
    me = null;
    $('whoName2').textContent = `${student.no}번 ${student.name}`;
    const box = $('sbooks');
    box.innerHTML = '<div class="spinner" style="margin:30px auto"></div>';
    let list;
    try {
      list = await API.call('studentBooks', { token, have: API.thumbKeys() });
    } catch (err) {
      if (/로그인이 끝났/.test(err.message)) { sessionStorage.removeItem(TOKEN_KEY); token = ''; startLogin(); return; }
      box.innerHTML = `<div class="msg error">${esc(err.message)}</div>`;
      return;
    }
    if (!list.length) {
      box.innerHTML = '<div class="msg info">지금 글을 받고 있는 문집이 없어요. 선생님이 문집을 열면 여기에 나타나요.</div>';
      return;
    }
    if (autoEnter && list.length === 1) { enterBook(list[0]); return; }
    box.innerHTML = '';
    list.forEach((b, i) => {
      const [c1, c2] = PALETTE[(Number(String(b.id).replace(/\D/g, '')) || i) % PALETTE.length];
      const m = b.my;
      const parts = m.status === '미제출' ? '' : ['제목', '작품', '낭독'].map((n, k) =>
        `${n} ${[!!m.title, m.hasImage, m.hasAudio][k] ? '✓' : '·'}`).join('  ');
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'sbook';
      card.innerHTML = `
        <div class="sb-cover" style="--c1:${c1};--c2:${c2}">❦</div>
        <div class="sb-info">
          <div class="sb-title">${esc(b.title)}</div>
          <span class="badge ${esc(m.status)}">${esc(STATUS_LABEL[m.status] || m.status)}</span>
          ${parts ? `<div class="sb-parts">${parts}</div>` : ''}
          ${Number(b.maxPages) > 1 ? `<div class="sb-parts">여러 쪽 문집 · 최대 ${b.maxPages}쪽</div>` : ''}
        </div>
        <div class="sb-go">›</div>`;
      card.addEventListener('click', () => enterBook(b));
      box.appendChild(card);
      const turl = API.thumbUrl(b.thumb);
      if (turl) {
        const img = new Image(); img.alt = ''; img.src = turl;
        card.querySelector('.sb-cover').appendChild(img);
      } else if (b.hasCover) {
        API.call('studentCover', { token, bookId: b.id }).then((f) => {
          const img = new Image(); img.alt = ''; img.src = API.fileToUrl(f);
          card.querySelector('.sb-cover').appendChild(img);
        }).catch(() => {});
      }
    });
  }

  function enterBook(b) {
    bookId = b.id;
    bookTitle = b.title;
    maxPages = Number(b.maxPages) || 1;
    me = b.my;
    enterMain();
  }

  $('booksBtn').addEventListener('click', async () => {
    if (dirty() && !confirm('아직 제출하지 않은 내용이 있어요. 문집 목록으로 갈까요?')) return;
    if (recorder) { const r = recorder; recorder = null; try { await r.stop(); } catch (e) { /* 무시 */ } }
    msg('saveMsg', ''); msg('artMsg', ''); msg('audioMsg', '');
    showBooks(false);
  });

  /* ───── 작업 화면 ───── */
  function enterMain() {
    show('mainView');
    window.scrollTo(0, 0);
    $('bookName').textContent = bookTitle;
    $('whoName').textContent = `${student.no}번 ${student.name}`;
    renderStatus();
    $('title').value = me.title || '';
    newArt = null; newArtKind = ''; newAudio = null; removeAudio = false;
    $('artPreview').innerHTML = ''; $('audioPreview').innerHTML = ''; msg('artMsg', '');
    const multi = maxPages > 1;
    $('artSingle').classList.toggle('hidden', multi);
    $('artMulti').classList.toggle('hidden', !multi);
    if (multi) {
      pages = []; pagesDirty = false;
      pagesKind = me.artKind === 'PDF' ? 'pdf' : me.artKind === '사진' ? 'photo' : '';
      renderPages();
      if (me.pages) loadExistingPages();
    } else if (me.hasImage) loadExisting('image');
    if (me.hasAudio) loadExisting('audio');
    if (!Media.canRecord()) {
      $('recBox').innerHTML = '<span class="hint">이 기기에서는 바로 녹음이 안 돼요. 아래에서 음성 파일을 골라 주세요.</span>';
    }
    updateSaveBar();
  }

  // 제출 현황: 제목·작품·낭독 중 무엇이 들어갔는지
  function renderProgress() {
    const items = [
      ['제목', 'secTitle', !!me.title, $('title').value.trim() !== (me.title || '')],
      [maxPages > 1 && me.pages ? `작품 ${me.pages}쪽` : '작품', 'secArt', me.hasImage, !!newArt || pagesDirty],
      ['낭독', 'secAudio', me.hasAudio && !removeAudio, !!newAudio || removeAudio],
    ];
    $('progress').innerHTML = items.map(([name, sec, done, changed]) => {
      const cls = changed ? 'new' : done ? 'done' : 'todo';
      const mark = changed ? '✏️ 바꾸는 중' : done ? '✓ 올림' : '아직';
      return `<button type="button" class="${cls}" data-sec="${sec}">${name} · ${mark}</button>`;
    }).join('');
    $('progress').querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => $(b.dataset.sec).scrollIntoView({ behavior: 'smooth', block: 'start' })));
  }

  function renderStatus() {
    const s = me.status || '미제출';
    const label = STATUS_LABEL[s] || s;
    const b = $('whoStatus');
    b.className = 'badge ' + s;
    b.textContent = label;
  }

  async function loadExisting(kind) {
    const box = kind === 'image' ? 'artPreview' : 'audioPreview';
    const forBook = bookId;
    $(box).innerHTML = '<div class="hint">지금 올라가 있는 파일을 불러오는 중…</div>';
    try {
      const f = await API.call('studentFile', { token, bookId: forBook, kind });
      if (forBook !== bookId || !me) return; // 그새 다른 문집으로 옮겼으면 무시
      if ((kind === 'image' && newArt) || (kind === 'audio' && newAudio)) return; // 그새 새 파일을 골랐으면 무시
      const url = API.fileToUrl(f);
      $(box).innerHTML = kind === 'image'
        ? `<div class="hint" style="margin-bottom:8px">지금 올라가 있는 작품</div><img src="${url}" alt="내 작품">`
        : `<div class="hint" style="margin-bottom:6px">지금 올라가 있는 낭독 · 다시 녹음하거나 파일을 고르면 바뀌어요</div>
           <audio controls src="${url}"></audio>
           <div class="remove-row"><button class="btn small ghost" type="button" id="rmAudio">🗑 낭독 지우기</button></div>`;
      $('rmAudio')?.addEventListener('click', () => {
        removeAudio = true; newAudio = null;
        $('audioPreview').innerHTML = `<div class="msg info">제출하면 올라간 낭독이 지워져요.
          <button class="btn small" type="button" id="rmCancel" style="margin-left:8px">취소</button></div>`;
        $('rmCancel').addEventListener('click', () => { removeAudio = false; loadExisting('audio'); updateSaveBar(); });
        updateSaveBar();
      });
    } catch (e) {
      if (forBook !== bookId) return;
      $(box).innerHTML = `<div class="hint">올라간 파일을 불러오지 못했어요. (${esc(e.message)})</div>`;
    }
  }

  // 작품 고르기
  $('artFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    msg('artMsg', '작품을 준비하는 중…');
    try {
      const r = await Media.prepareArtwork(file);
      newArt = r.blob;
      newArtKind = /pdf/i.test(file.type) || /\.pdf$/i.test(file.name) ? 'pdf' : 'photo';
      const url = URL.createObjectURL(r.blob);
      $('artPreview').innerHTML = `<div class="hint" style="margin-bottom:8px">새로 올릴 작품</div><img src="${url}" alt="새 작품">`;
      msg('artMsg', r.pages > 1 ? `PDF가 ${r.pages}쪽이에요. 첫 쪽만 문집에 실려요.` : '', 'info');
    } catch (err) {
      msg('artMsg', esc(err.message || '작품을 열지 못했어요.'), 'error');
    }
    updateSaveBar();
  });

  /* ───── 여러 장 문집: 사진 여러 장 또는 PDF 하나 ───── */
  async function loadExistingPages() {
    const my = ++pagesGen, forBook = bookId, n = me.pages;
    pages = Array.from({ length: n }, (_, i) => ({ keep: i, url: '' }));
    renderPages();
    for (let i = 0; i < n; i++) {
      try {
        const f = await API.call('studentFile', { token, bookId: forBook, kind: 'image', page: i });
        if (my !== pagesGen || forBook !== bookId) return; // 그새 바뀌었으면 그만
        const p = pages.find((x) => x.keep === i);
        if (p) { p.url = API.fileToUrl(f); renderPages(); }
      } catch (e) { /* 한 쪽을 못 불러와도 계속 */ }
    }
  }

  function renderPages() {
    const box = $('pagesBox');
    const kindTxt = pagesKind === 'pdf' ? 'PDF' : pagesKind === 'photo' ? '사진' : '';
    $('multiHint').innerHTML = `이 문집은 <b>최대 ${maxPages}쪽</b>까지 올릴 수 있어요. 사진과 PDF 중 하나만 올릴 수 있어요.` +
      (pages.length ? `<br>지금 <b>${pages.length}쪽</b>${kindTxt ? ` (${kindTxt})` : ''} · 화살표로 순서를 바꾸고 ✕로 뺄 수 있어요.` : '');
    box.innerHTML = '';
    pages.forEach((p, i) => {
      const d = document.createElement('div');
      d.className = 'pg' + (p.keep === undefined ? ' new' : '');
      d.innerHTML = `<span class="pg-no">${i + 1}쪽</span>
        <div class="pg-img">${p.url ? `<img src="${p.url}" alt="${i + 1}쪽">` : '<div class="spinner" style="width:24px;height:24px"></div>'}</div>
        <div class="pg-tools">
          <button type="button" data-l ${i === 0 ? 'disabled' : ''} aria-label="앞으로">◀</button>
          <button type="button" class="del" data-x aria-label="빼기">✕</button>
          <button type="button" data-r ${i === pages.length - 1 ? 'disabled' : ''} aria-label="뒤로">▶</button>
        </div>`;
      d.querySelector('[data-l]').addEventListener('click', () => movePage(i, -1));
      d.querySelector('[data-r]').addEventListener('click', () => movePage(i, 1));
      d.querySelector('[data-x]').addEventListener('click', () => {
        if (!confirm(`${i + 1}쪽을 뺄까요?`)) return;
        pages.splice(i, 1);
        if (!pages.length) pagesKind = '';
        changedPages();
      });
      box.appendChild(d);
    });
  }

  function movePage(i, d) {
    const j = i + d;
    if (j < 0 || j >= pages.length) return;
    [pages[i], pages[j]] = [pages[j], pages[i]];
    changedPages();
  }

  function changedPages() {
    pagesGen++; // 불러오던 기존 쪽은 이제 그대로 둠
    pagesDirty = true;
    renderPages();
    updateSaveBar();
  }

  $('photoFiles').addEventListener('change', async (e) => {
    let files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    if (pagesKind === 'pdf' && pages.length) {
      if (!confirm('지금 올린 PDF를 빼고 사진으로 바꿀까요? (사진과 PDF는 함께 올릴 수 없어요)')) return;
      pages = [];
    }
    files.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
    const room = maxPages - pages.length;
    if (room <= 0) { msg('artMsg', `이미 ${maxPages}쪽이 다 찼어요. 빼고 다시 넣어 주세요.`, 'error'); return; }
    const over = files.length > room;
    files = files.slice(0, room);
    pagesKind = 'photo';
    try {
      for (let k = 0; k < files.length; k++) {
        msg('artMsg', `사진을 준비하는 중… ${k + 1}/${files.length}`);
        const r = await Media.imageToJpeg(files[k]);
        pages.push({ blob: r.blob, url: URL.createObjectURL(r.blob) });
        changedPages();
      }
      msg('artMsg', over ? `최대 ${maxPages}쪽까지라서 앞의 ${files.length}장만 넣었어요.` : '', 'info');
    } catch (err) {
      msg('artMsg', esc(err.message || '사진을 열지 못했어요.'), 'error');
    }
  });

  $('pdfFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (pages.length && !confirm(pagesKind === 'pdf' ? '지금 올린 PDF를 새 PDF로 바꿀까요?' : '지금 올린 사진을 빼고 PDF로 바꿀까요? (사진과 PDF는 함께 올릴 수 없어요)')) return;
    try {
      msg('artMsg', 'PDF를 여는 중…');
      const r = await Media.pdfToJpegs(file, maxPages, (i, n) => msg('artMsg', `PDF를 그림으로 바꾸는 중… ${i}/${n}쪽`));
      pages = r.blobs.map((b) => ({ blob: b, url: URL.createObjectURL(b) }));
      pagesKind = 'pdf';
      changedPages();
      msg('artMsg', r.total > maxPages ? `PDF가 ${r.total}쪽이에요. 이 문집은 ${maxPages}쪽까지라서 앞의 ${maxPages}쪽만 넣었어요.` : '', 'info');
    } catch (err) {
      msg('artMsg', esc(err.message || 'PDF를 열지 못했어요.'), 'error');
    }
  });

  // 녹음
  $('recBtn')?.addEventListener('click', async () => {
    const btn = $('recBtn');
    if (!recorder) {
      try {
        recorder = await Media.startRecording({
          onTick: (sec) => { $('recTime').textContent = Media.fmtTime(sec); },
          onAutoStop: () => { toast('3분이 되어 녹음을 멈췄어요'); finishRecording(); }
        });
        btn.classList.add('recording');
        btn.textContent = '⏹ 녹음 멈추기';
        msg('audioMsg', '녹음 중이에요. 천천히, 또박또박 읽어 보세요.', 'info');
      } catch (err) {
        recorder = null;
        msg('audioMsg', '마이크를 쓸 수 없어요. 마이크 사용을 허용했는지 확인해 주세요.', 'error');
      }
    } else {
      finishRecording();
    }
  });

  async function finishRecording() {
    if (!recorder) return;
    const r = recorder; recorder = null;
    const btn = $('recBtn');
    btn.classList.remove('recording');
    btn.textContent = '🎙️ 다시 녹음';
    const raw = await r.stop();
    await useAudio(raw);
  }

  // 음성 파일 고르기
  $('audioFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (recorder) await finishRecording();
    await useAudio(file);
  });

  async function useAudio(blob) {
    msg('audioMsg', '음성을 준비하는 중… 0%');
    try {
      const r = await Media.toMp3(blob, (p) => msg('audioMsg', `음성을 준비하는 중… ${Math.round(p * 100)}%`));
      if (r.duration < 1) throw Object.assign(new Error('녹음이 너무 짧아요. 다시 녹음해 주세요.'), { user: true });
      newAudio = { blob: r.blob, mime: 'audio/mpeg', ext: 'mp3' };
      removeAudio = false;
      msg('audioMsg', '');
    } catch (err) {
      if (err.user) { msg('audioMsg', esc(err.message), 'error'); updateSaveBar(); return; }
      // MP3로 못 바꾸면, 브라우저가 재생할 수 있는 형식일 때만 원래 파일 그대로 올림
      const mime = blob.type || '';
      const playable = mime && document.createElement('audio').canPlayType(mime) !== '';
      if (!playable || blob.size > 10 * 1024 * 1024) {
        msg('audioMsg', '이 음성 파일은 문집에서 재생할 수 없는 형식이에요. ' +
          '위의 <b>녹음 시작</b>으로 바로 녹음하거나, m4a·mp3 파일로 올려 주세요.', 'error');
        updateSaveBar();
        return;
      }
      newAudio = { blob, mime, ext: Media.extOf(mime) };
      removeAudio = false;
      msg('audioMsg', '');
    }
    const url = URL.createObjectURL(newAudio.blob);
    $('audioPreview').innerHTML = `<div class="hint" style="margin-bottom:6px">새로 올릴 낭독 (들어 보고 마음에 들면 제출하세요)</div><audio controls src="${url}"></audio>`;
    updateSaveBar();
  }

  $('title').addEventListener('input', updateSaveBar);

  function dirty() {
    if (!me) return false;
    return !!(newArt || pagesDirty || newAudio || removeAudio || ($('title').value.trim() !== (me.title || '')));
  }

  function updateSaveBar() {
    const parts = [];
    if ($('title').value.trim() !== (me.title || '')) parts.push('제목');
    if (newArt || pagesDirty) parts.push('작품');
    if (newAudio) parts.push('낭독');
    if (removeAudio) parts.push('낭독 지우기');
    const missing = [];
    if (!$('title').value.trim()) missing.push('제목');
    const hasArt = maxPages > 1 ? (pagesDirty ? pages.length > 0 : me.hasImage) : (me.hasImage || newArt);
    if (!hasArt) missing.push('작품');
    if (!((me.hasAudio && !removeAudio) || newAudio)) missing.push('낭독');
    const later = missing.length && missing.length < 3 ? ` · ${missing.join(', ')}은(는) 나중에 올려도 돼요` : '';
    $('saveInfo').textContent = parts.length
      ? `바꾼 내용: ${parts.join(', ')}${later}`
      : (me.status === '미제출' ? '제목, 작품, 낭독 중 준비된 것부터 올려도 돼요' : '바꾼 내용이 없어요');
    $('saveBtn').disabled = busy || !parts.length;
    renderProgress();
  }

  $('saveBtn').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    const btn = $('saveBtn');
    btn.disabled = true; btn.textContent = '올리는 중…';
    msg('saveMsg', '');
    try {
      const body = { token, bookId, title: $('title').value.trim() };
      if (maxPages > 1 && pagesDirty) {
        btn.textContent = `올리는 중… (${pages.length}쪽)`;
        body.pages = await Promise.all(pages.map(async (p) =>
          p.keep !== undefined ? { keep: p.keep } : { b64: await API.blobToBase64(p.blob), mime: 'image/jpeg' }));
        body.artKind = pagesKind;
      } else if (newArt) {
        body.image = { b64: await API.blobToBase64(newArt), mime: 'image/jpeg' };
        body.artKind = newArtKind;
      }
      if (newAudio) body.audio = { b64: await API.blobToBase64(newAudio.blob), mime: newAudio.mime, ext: newAudio.ext };
      else if (removeAudio) body.removeAudio = true;
      me = await API.call('studentSave', body, { retries: 0 });
      const hadNewAudio = !!newAudio;
      const hadPages = pagesDirty;
      newArt = null; newAudio = null; removeAudio = false;
      if (hadPages) { pagesDirty = false; pages = []; renderPages(); if (me.pages) loadExistingPages(); }
      renderStatus();
      if (!me.hasAudio) $('audioPreview').innerHTML = '';
      else if (hadNewAudio) loadExisting('audio');
      const later = !me.hasAudio ? ' 낭독은 나중에 다시 들어와서 녹음해도 돼요.' : '';
      msg('saveMsg', '제출했어요! 선생님이 확인하면 문집에 실려요. 🌱' + later, 'ok');
      toast('제출 완료!');
    } catch (err) {
      msg('saveMsg', '제출하지 못했어요: ' + esc(err.message), 'error');
    } finally {
      busy = false;
      btn.textContent = '제출하기';
      updateSaveBar();
    }
  });

  /* ───── 비밀번호 바꾸기 ───── */
  const pwModal = $('pwModal');
  document.querySelectorAll('.pw-open').forEach((b) => b.addEventListener('click', () => {
    $('pwForm').reset(); msg('pwMsg', '');
    pwModal.classList.remove('hidden');
    setTimeout(() => $('pwOld').focus(), 50);
  }));
  $('pwClose').addEventListener('click', () => pwModal.classList.add('hidden'));
  pwModal.addEventListener('click', (e) => { if (e.target === pwModal) pwModal.classList.add('hidden'); });
  $('pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const oldPw = $('pwOld').value.trim(), newPw = $('pwNew').value.trim();
    if (!/^[0-9A-Za-z]{4,20}$/.test(newPw)) { msg('pwMsg', '새 비밀번호는 숫자·영문 4~20자로 정해 주세요.', 'error'); return; }
    if (newPw !== $('pwNew2').value.trim()) { msg('pwMsg', '새 비밀번호 두 개가 서로 달라요.', 'error'); return; }
    if (newPw === oldPw) { msg('pwMsg', '지금 비밀번호와 다르게 정해 주세요.', 'error'); return; }
    const btn = $('pwSave'); btn.disabled = true; btn.textContent = '바꾸는 중…';
    try {
      await API.call('studentChangePassword', { token, oldPw, newPw }, { retries: 0 });
      pwModal.classList.add('hidden');
      toast('비밀번호를 바꿨어요. 다음부터 새 비밀번호로 들어와요.');
    } catch (err) {
      msg('pwMsg', esc(err.message), 'error');
    } finally { btn.disabled = false; btn.textContent = '바꾸기'; }
  });

  window.addEventListener('beforeunload', (e) => {
    if (me && dirty()) { e.preventDefault(); e.returnValue = ''; }
  });
})();
