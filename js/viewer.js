// 문집 뷰어 (학부모·학생 공용, 로그인 없이 공유 코드로 열람)
(() => {
  const $ = (id) => document.getElementById(id);
  const book = $('book'), audio = $('audio');
  const playBtn = $('playBtn'), seek = $('seek'), pTime = $('pTime'), pName = $('pName');
  const prevBtn = $('prevBtn'), nextBtn = $('nextBtn'), pageNum = $('pageNum');
  const autoPlay = $('autoPlay'), autoNext = $('autoNext');

  const params = new URLSearchParams(location.search);
  const code = (params.get('book') || '').trim();
  const bookId = (params.get('id') || '').trim();
  const bookUrl = (id) => `index.html?book=${encodeURIComponent(code)}&id=${encodeURIComponent(id)}`;
  const shelfUrl = () => `index.html?book=${encodeURIComponent(code)}`;

  let info = null;          // { title, className, pages: [...] }
  let pages = [];           // [{type:'cover'} | {type:'poem', no, name, title, hasAudio} | {type:'end'}]
  let idx = 0;
  let curEl = null;
  let animating = false;
  let unlocked = false;     // 사용자가 한 번 눌러 소리 재생이 허용됐는지
  let seeking = false;
  let gen = 0;              // 장이 바뀔 때마다 증가 (늦게 도착한 응답 무시용)
  let advanceTimer = null;
  let toldTap = false;
  let coverUrl = null;      // Promise<url|null> (표지 사진 원본)
  let thumbSrc = null;      // 작은 표지 그림 (바로 보여 줄 것)

  const imgCache = new Map();   // '번호:쪽' -> Promise<url>
  let audioNo = null;           // 지금 플레이어에 올라간 낭독의 학생 번호 (같은 학생 쪽을 넘기면 계속 재생)
  const audCache = new Map();

  /* ───── 시작 ───── */
  const CODE_KEY = 'poetry-book-code';
  const savedCode = () => { try { return localStorage.getItem(CODE_KEY) || ''; } catch (e) { return ''; } };

  const rememberCode = () => { try { localStorage.setItem(CODE_KEY, code); } catch (e) { /* 무시 */ } }; // 첫 화면 '문집 보기'에서 다시 쓰기
  const forgetBadCode = (e) => {
    if (/링크가 올바르지/.test(e.message) && savedCode() === code) {
      try { localStorage.removeItem(CODE_KEY); } catch (er) { /* 무시 */ }
    }
  };

  restoreToggles();
  if (!code) {
    showHome();
  } else if (!bookId) {
    showShelf();
  } else {
    $('shelfBtn').href = shelfUrl();
    // 1) 미리 받아 둔 문집 정보가 있으면 바로 펼침 (서버를 기다리지 않음)
    const INFO_KEY = infoKey(bookId);
    let shownInfo = '';
    try { shownInfo = localStorage.getItem(INFO_KEY) || ''; } catch (e) { /* 무시 */ }
    if (shownInfo) applyInfo(JSON.parse(shownInfo), true);
    else showLoadingCover();
    // 2) 서버에서 새 정보를 받아, 바뀌었으면 (아직 표지에 있을 때) 다시 그림
    API.call('bookInfo', { code, bookId, have: API.thumbKeys() })
      .then((data) => {
        rememberCode();
        const json = saveInfo(bookId, data);
        if (json === shownInfo) return;
        if (!shownInfo || idx === 0) applyInfo(JSON.parse(json), false);
      })
      .catch((e) => {
        forgetBadCode(e);
        try { localStorage.removeItem(INFO_KEY); } catch (er) { /* 무시 */ }
        showMessageCover('문집을 열 수 없어요', e.message, true);
      });
  }

  function infoKey(id) { return 'pbi:' + code + ':' + id; }

  // 문집 정보를 브라우저에 보관 (작은 표지 그림은 따로 보관) → 저장한 JSON 문자열을 돌려줌
  function saveInfo(id, data) {
    if (data.thumb) { API.thumbUrl(data.thumb); delete data.thumb.b64; }
    const json = JSON.stringify(data);
    try { localStorage.setItem(infoKey(id), json); } catch (e) { /* 무시 */ }
    return json;
  }

  function applyInfo(data, fromCache) {
    const first = !info;
    info = data;
    thumbSrc = API.thumbUrl(info.thumb);
    if (info.hasCover && !coverUrl) coverUrl = API.call('bookCover', { code, bookId }).then(API.fileToUrl).catch(() => null);
    const title = info.title || '우리 반 문집';
    document.title = title;
    $('tbTitle').textContent = title;
    // 학생 한 명의 작품이 여러 쪽이면 쪽마다 한 장씩 (낭독은 그 학생 것 하나)
    const poemPages = [];
    info.pages.forEach((w) => {
      const n = w.hasImage ? Math.max(1, Number(w.pages) || 1) : 1;
      for (let k = 0; k < n; k++) poemPages.push({ type: 'poem', ...w, page: k, of: n });
    });
    pages = [{ type: 'cover' }]
      .concat(poemPages)
      .concat(poemPages.length ? [{ type: 'end' }] : []);
    buildToc();
    if (first) {
      const m = location.hash.match(/^#p(\d+)$/);
      goTo(m ? Math.min(Number(m[1]), pages.length - 1) : 0, 0);
    } else {
      goTo(Math.min(idx, pages.length - 1), 0, true); // 새 정보로 지금 장을 다시 그림
    }
  }

  /* ───── 책장 (여러 권의 문집 표지) ───── */
  const PALETTE = [['#b5543c', '#e7a77f'], ['#3f6b8f', '#9cc0dc'], ['#4f7d5a', '#a9cfa8'], ['#7a5a96', '#c7b1dd'], ['#a8842c', '#e6cf86'], ['#3e7d7a', '#9fd1cc']];

  function showShelf() {
    document.body.classList.add('shelf-mode');
    $('shelf').classList.remove('hidden');
    $('shelfMaker').textContent = `만든이 ${APP_CONFIG.MAKER} · ${APP_CONFIG.VERSION}`;
    const grid = $('shelfGrid');
    const SHELF_KEY = 'pbs:' + code;

    // 1) 지난번에 본 책장이 있으면 바로 그림 (서버 응답을 기다리지 않음)
    let shown = '';
    try {
      const cached = localStorage.getItem(SHELF_KEY);
      if (cached) { renderShelf(JSON.parse(cached)); shown = cached; }
    } catch (e) { /* 무시 */ }

    // 2) 서버에서 새 책장을 받아 바뀐 게 있으면 다시 그림 (가진 작은 그림은 다시 받지 않음)
    API.call('shelf', { code, have: API.thumbKeys() }).then((data) => {
      rememberCode();
      data.books.forEach((b) => { if (b.thumb) { API.thumbUrl(b.thumb); delete b.thumb.b64; } }); // 그림은 따로 보관
      const json = JSON.stringify(data);
      try { localStorage.setItem(SHELF_KEY, json); } catch (e) { /* 무시 */ }
      if (json !== shown) renderShelf(data);
      prefetchBooks(data.books);
    }).catch((e) => {
      forgetBadCode(e);
      try { localStorage.removeItem(SHELF_KEY); } catch (er) { /* 무시 */ }
      grid.innerHTML = `<div class="msg error">${esc(e.message)}</div>
        <div style="margin-top:14px"><a class="btn small" href="index.html">처음 화면으로</a></div>`;
    });
  }

  // 책장에 있는 문집 정보를 뒤에서 하나씩 미리 받아 둠 → 표지를 누르면 바로 펼쳐짐
  async function prefetchBooks(books) {
    for (const b of books) {
      try {
        if (localStorage.getItem(infoKey(b.id))) continue; // 이미 있으면 문집을 열 때 새로 확인
        saveInfo(b.id, await API.call('bookInfo', { code, bookId: b.id, have: API.thumbKeys() }));
      } catch (e) { /* 다음 문집으로 */ }
    }
  }

  function renderShelf(data) {
    const grid = $('shelfGrid');
    $('shelfClass').textContent = data.className ? `${data.className}의 책장` : '우리 반 책장';
    if (!data.books.length) {
      grid.innerHTML = '<p class="shelf-empty">아직 책장에 꽂힌 문집이 없어요.</p>';
      return;
    }
    grid.innerHTML = '';
    const slow = []; // 작은 그림이 없는 예전 표지
    data.books.forEach((b, i) => {
      const [c1, c2] = PALETTE[(Number(String(b.id).replace(/\D/g, '')) || i) % PALETTE.length];
      const a = el('a', 'bk', `
        <div class="bk-stand"><div class="bk-cover" style="--c1:${c1};--c2:${c2}">
          <div class="bk-plain"><span class="bk-deco">❦</span><span class="bk-ptitle">${esc(b.title)}</span></div>
        </div></div>
        <div class="bk-title">${esc(b.title)}</div>
        <div class="bk-count">${b.count ? b.count + '편' : '준비 중'}</div>`);
      a.href = bookUrl(b.id);
      a.dataset.id = b.id;
      grid.appendChild(a);
      const url = API.thumbUrl(b.thumb);
      if (url) setShelfImg(a, url);
      else if (b.hasCover) slow.push([a, b.id]);
    });
    (async () => {
      for (const [a, id] of slow) {
        try { setShelfImg(a, API.fileToUrl(await API.call('bookCover', { code, bookId: id }))); } catch (e) { /* 기본 표지 그대로 */ }
      }
    })();
  }

  function setShelfImg(a, url) {
    const box = a.querySelector('.bk-cover');
    const img = new Image();
    img.alt = '';
    img.onload = () => box.classList.add('has-img');
    img.src = url;
    box.appendChild(img);
  }

  /* ───── 첫 화면 (학생·선생님·문집 보기) ───── */
  function showHome() {
    document.body.classList.add('home-mode');
    $('home').classList.remove('hidden');
    $('homeMaker').textContent = `만든이 ${APP_CONFIG.MAKER} · ${APP_CONFIG.VERSION}`;
    $('homeBook').addEventListener('click', () => {
      const c = savedCode();
      if (c) { location.href = `index.html?book=${encodeURIComponent(c)}`; return; }
      $('codeBox').classList.remove('hidden');
      $('codeInput').focus();
    });
    const open = () => {
      const v = $('codeInput').value.trim();
      if (!v) return;
      const m = v.match(/[?&]book=([^&#\s]+)/);
      const c = m ? decodeURIComponent(m[1]) : v;
      location.href = `index.html?book=${encodeURIComponent(c)}`;
    };
    $('codeOpen').addEventListener('click', open);
    $('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  }

  /* ───── 장 만들기 ───── */
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function maker() { return `<div class="maker">만든이 ${esc(APP_CONFIG.MAKER)} · ${esc(APP_CONFIG.VERSION)}</div>`; }

  function placeSingle(pageEl) {
    book.innerHTML = '';
    book.appendChild(pageEl);
    curEl = pageEl;
  }

  function showLoadingCover() {
    // 책장에서 본 표지를 기억하고 있으면 그것부터 보여 줌
    let b = null;
    try { b = (JSON.parse(localStorage.getItem('pbs:' + code) || '{}').books || []).find((x) => x.id === bookId); } catch (e) { /* 무시 */ }
    const turl = b && API.thumbUrl(b.thumb);
    if (turl) {
      placeSingle(el('div', 'page cover with-img', `
        <div class="cover-art" style="--bg:url('${turl}')"><img src="${turl}" alt="표지"></div>
        <div class="cover-band"><h1>${esc(b.title)}</h1><div class="loading" style="flex-direction:row;justify-content:center;margin-top:10px">
          <div class="spinner" style="width:22px;height:22px"></div>문집을 펼치는 중…</div></div>`));
    } else {
      placeSingle(el('div', 'page cover', `<div class="loading"><div class="spinner"></div>문집을 펼치는 중…</div>`));
    }
    setNav(false, false);
  }

  function showMessageCover(title, msg, withLinks) {
    const links = withLinks
      ? `<div class="row" style="justify-content:center;margin-top:26px">
           ${code ? `<a class="btn small" href="${shelfUrl()}">책장으로</a>` : ''}
           <a class="btn small ghost" href="index.html">처음 화면으로</a></div>` : '';
    placeSingle(el('div', 'page cover', `<div class="deco">· · ·</div><h1 style="font-size:1.8rem">${esc(title)}</h1>
      <p class="cls" style="font-size:1rem">${esc(msg)}</p>${links}${maker()}`));
    setNav(false, false);
    pageNum.textContent = '';
  }

  function makePage(i) {
    const p = pages[i];
    if (p.type === 'cover') {
      const n = info.pages.length;
      const body = `
        <h1>${esc(info.title || '우리 반 문집')}</h1>
        <div class="cls">${esc(info.className)}</div>
        <div class="count">${n ? n + '편의 글과 낭독' : '아직 공개된 글이 없어요'}</div>
        ${n ? `<button class="btn primary" data-open>문집 펼치기</button>
               <div class="note">🔊 소리를 켜고 아이들의 목소리를 들어 보세요</div>` : ''}`;
      const e = info.hasCover
        ? el('div', 'page cover with-img', `
            <div class="cover-art"><div class="loading"><div class="spinner"></div></div></div>
            <div class="cover-band">${body}</div>`)
        : el('div', 'page cover', `<div class="deco">❦</div>${body}${maker()}`);
      if (info.hasCover) {
        const art = e.querySelector('.cover-art');
        const put = (url) => {
          art.innerHTML = '';
          art.style.setProperty('--bg', `url("${url}")`);
          const img = new Image(); img.alt = '표지'; img.src = url;
          art.appendChild(img);
        };
        if (thumbSrc) put(thumbSrc);              // 작은 그림으로 먼저
        if (coverUrl) coverUrl.then((url) => {    // 원본이 오면 선명하게 바꿈
          if (url) { const big = new Image(); big.onload = () => put(url); big.src = url; }
          else if (!thumbSrc) art.innerHTML = '<div class="deco">❦</div>';
        });
      }
      const b = e.querySelector('[data-open]');
      if (b) b.addEventListener('click', () => { unlockAudio(); goTo(1, 1); });
      return e;
    }
    if (p.type === 'end') {
      const e = el('div', 'page cover', `
        <div class="deco">❦</div>
        <h1 style="font-size:clamp(1.6rem,4.5vw,2.4rem)">끝까지 함께해 주셔서<br>고맙습니다</h1>
        <div class="cls">${esc(info.className)} 친구들</div>
        <div class="row" style="justify-content:center;margin-top:24px">
          <button class="btn" data-first>처음부터 다시 보기</button>
          <a class="btn ghost" href="${shelfUrl()}">다른 문집 보기</a>
        </div>
        ${maker()}`);
      e.querySelector('[data-first]').addEventListener('click', () => goTo(1, -1));
      return e;
    }
    // 작품 장
    const pageTag = p.of > 1 ? `<span class="cp">${p.page + 1} / ${p.of}쪽</span>` : '';
    const caption = (p.title
      ? `<span class="ct">${esc(p.title)}</span><span class="cn">${esc(p.name)}</span>`
      : `<span class="ct">${esc(p.name)}</span>`) + pageTag;
    if (p.hasImage === false) {
      // 작품 없이 제목·낭독만 낸 작품: 종이 장에 제목과 이름
      return el('div', 'page', `
        <div class="art"><div class="no-art">
          <div class="na-deco">❦</div>
          <div class="na-title">${esc(p.title || '')}</div>
          <div class="na-name">${esc(p.name)}</div>
          ${p.hasAudio ? '<div class="na-hint">🔊 낭독을 들어 보세요</div>' : ''}
        </div></div>`);
    }
    const e = el('div', 'page', `
      <div class="art"><div class="loading"><div class="spinner"></div>작품을 불러오는 중…</div></div>
      <div class="caption">${caption}</div>`);
    const art = e.querySelector('.art');
    getImage(p.no, p.page).then((url) => {
      const img = new Image();
      img.alt = `${p.name} 학생의 글${p.title ? ` 「${p.title}」` : ''}${p.of > 1 ? ` ${p.page + 1}쪽` : ''}`;
      img.onload = () => img.classList.add('ready');
      img.src = url;
      art.innerHTML = '';
      art.appendChild(img);
    }).catch((err) => {
      art.innerHTML = `<div class="page-error">작품을 불러오지 못했어요.<br><small>${esc(err.message)}</small><br>
        <button class="btn small" style="margin-top:10px">다시 시도</button></div>`;
      art.querySelector('button').addEventListener('click', () => { imgCache.delete(`${p.no}:${p.page}`); goTo(i, 0, true); });
    });
    return e;
  }

  /* ───── 장 넘기기 ───── */
  function goTo(i, dir, force) {
    if (!pages.length || i < 0 || i >= pages.length) return;
    if (animating) return;
    if (i === idx && curEl && !force && dir !== 0) return;
    const next = makePage(i);
    const old = curEl;
    idx = i;
    gen++;
    clearTimeout(advanceTimer);

    if (!old || dir === 0 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      placeSingle(next);
    } else {
      animating = true;
      if (dir > 0) {
        next.classList.add('under');
        old.classList.add('over', 'flip-out');
        book.insertBefore(next, old);
      } else {
        old.classList.add('under');
        next.classList.add('over', 'flip-in');
        book.appendChild(next);
      }
      curEl = next;
      setTimeout(() => {
        if (old.parentNode) old.remove();
        next.classList.remove('under', 'over', 'flip-in');
        animating = false;
      }, 620);
    }
    onShown();
  }

  function onShown() {
    const total = pages.length;
    const poems = pages.filter((x) => x.type === 'poem').length;
    const p = pages[idx];
    pageNum.textContent = p.type === 'poem' ? `${idx} / ${poems}` : '';
    setNav(idx > 0, idx < total - 1);
    try { history.replaceState(null, '', `${bookUrl(bookId)}#p${idx}`); } catch (e) { /* 무시 */ }
    const firstOf = p.type === 'poem' ? idx - (p.page || 0) : idx;
    document.querySelectorAll('.toc-list li').forEach((li) => li.classList.toggle('cur', Number(li.dataset.i) === firstOf));
    setupAudio();
    preload();
  }

  function setNav(canPrev, canNext) {
    prevBtn.disabled = !canPrev;
    nextBtn.disabled = !canNext;
  }

  const next = () => goTo(idx + 1, 1);
  const prev = () => goTo(idx - 1, -1);
  prevBtn.addEventListener('click', prev);
  nextBtn.addEventListener('click', () => { unlockAudio(); next(); });

  // 스와이프
  let sx = 0, sy = 0, down = false;
  const stage = $('stage');
  stage.addEventListener('pointerdown', (e) => { down = true; sx = e.clientX; sy = e.clientY; });
  stage.addEventListener('pointerup', (e) => {
    if (!down) return;
    down = false;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      unlockAudio();
      dx < 0 ? next() : prev();
    }
  });
  stage.addEventListener('pointercancel', () => { down = false; });

  // 키보드
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type === 'range') return;
    if (e.key === 'ArrowRight') { unlockAudio(); next(); }
    else if (e.key === 'ArrowLeft') prev();
    else if (e.key === ' ' && !playBtn.disabled) { e.preventDefault(); togglePlay(); }
  });

  /* ───── 파일 불러오기 + 미리 불러오기 ───── */
  function getImage(no, page = 0) {
    const key = `${no}:${page}`;
    if (!imgCache.has(key)) {
      const pr = API.call('bookFile', { code, bookId, no, kind: 'image', page }).then(API.fileToUrl);
      pr.catch(() => imgCache.delete(key));
      imgCache.set(key, pr);
    }
    return imgCache.get(key);
  }
  function getAudio(no) {
    if (!audCache.has(no)) {
      const pr = API.call('bookFile', { code, bookId, no, kind: 'audio' }).then(API.fileToUrl);
      pr.catch(() => audCache.delete(no));
      audCache.set(no, pr);
    }
    return audCache.get(no);
  }

  // 지금 장을 먼저, 그다음 앞뒤 장을 차례로 불러 둠 (서버에 한꺼번에 몰리지 않게 순서대로)
  async function preload() {
    const my = gen;
    const order = [idx + 1, idx + 2, idx - 1];
    const cur = pages[idx];
    try {
      if (cur && cur.type === 'poem') {
        if (cur.hasImage !== false) await getImage(cur.no, cur.page).catch(() => {});
        if (cur.hasAudio) await getAudio(cur.no).catch(() => {});
      }
      for (const j of order) {
        if (my !== gen) return;
        const p = pages[j];
        if (!p || p.type !== 'poem') continue;
        if (p.hasImage !== false) await getImage(p.no, p.page).catch(() => {});
        if (my !== gen) return;
        if (p.hasAudio && j === idx + 1 && p.no !== cur.no) await getAudio(p.no).catch(() => {});
      }
    } catch (e) { /* 미리 불러오기 실패는 무시 */ }
  }

  /* ───── 오디오 ───── */
  function silentWavUrl() {
    const rate = 8000, n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * 2, true);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  function unlockAudio() {
    if (unlocked) return;
    unlocked = true;
    try {
      const silent = silentWavUrl();
      audio.src = silent;
      const pr = audio.play();
      // 무음 재생이 끝나기 전에 진짜 낭독이 들어왔으면 그대로 둠
      if (pr && pr.then) pr.then(() => { if (audio.src === silent) audio.pause(); }).catch(() => {});
    } catch (e) { /* 무시 */ }
  }

  function resetPlayer(label, enabled) {
    audio.pause();
    audio.removeAttribute('src');
    try { audio.load(); } catch (e) { /* 무시 */ }
    audioNo = null;
    pName.textContent = label;
    playBtn.disabled = !enabled;
    playBtn.classList.remove('playing');
    seek.disabled = true; seek.value = 0;
    pTime.textContent = '0:00';
  }

  function setupAudio() {
    const p = pages[idx];
    const my = gen;
    if (p.type !== 'poem') {
      resetPlayer(p.type === 'cover' ? '문집을 펼쳐 주세요' : '모든 낭독이 끝났어요', false);
      return;
    }
    const label = p.title ? `${p.name} · ${p.title}` : p.name;
    // 같은 학생의 다음 쪽으로 넘겼으면 낭독은 끊지 않고 그대로
    if (p.hasAudio && audioNo === p.no && audio.src) {
      pName.textContent = label;
      return;
    }
    if (!p.hasAudio) {
      resetPlayer(label + ' (낭독 없음)', false);
      if (autoNext.checked) advanceTimer = setTimeout(() => { if (my === gen) next(); }, 7000);
      return;
    }
    resetPlayer(label, false);
    pTime.textContent = '불러오는 중…';
    getAudio(p.no).then((url) => {
      if (my !== gen) return;
      audio.src = url;
      audioNo = p.no;
      playBtn.disabled = false;
      seek.disabled = false;
      pTime.textContent = '0:00';
      if (autoPlay.checked && unlocked) tryPlay();
    }).catch(() => {
      if (my !== gen) return;
      pTime.textContent = '불러오기 실패';
    });
  }

  function tryPlay() {
    const pr = audio.play();
    if (pr && pr.catch) {
      pr.catch(() => {
        if (!toldTap) { toast('▶ 버튼을 눌러 낭독을 들어 보세요'); toldTap = true; }
      });
    }
  }

  function togglePlay() {
    unlocked = true;
    if (audio.paused) tryPlay(); else audio.pause();
  }
  playBtn.addEventListener('click', togglePlay);

  audio.addEventListener('play', () => playBtn.classList.add('playing'));
  audio.addEventListener('pause', () => playBtn.classList.remove('playing'));
  audio.addEventListener('timeupdate', () => {
    if (!audio.src || pages[idx]?.type !== 'poem') return;
    const d = audio.duration;
    if (!seeking && isFinite(d) && d > 0) seek.value = Math.round((audio.currentTime / d) * 1000);
    pTime.textContent = `${Media.fmtTime(audio.currentTime)} / ${Media.fmtTime(d)}`;
  });
  audio.addEventListener('ended', () => {
    playBtn.classList.remove('playing');
    if (autoNext.checked && idx < pages.length - 1) {
      // 낭독이 끝나면 다음 학생의 첫 쪽으로 (지금 학생의 남은 쪽은 건너뜀)
      const my = gen, no = pages[idx].no;
      let j = idx + 1;
      while (j < pages.length - 1 && pages[j].type === 'poem' && pages[j].no === no) j++;
      advanceTimer = setTimeout(() => { if (my === gen) goTo(j, 1); }, 1500);
    }
  });
  seek.addEventListener('input', () => {
    seeking = true;
    const d = audio.duration;
    if (isFinite(d)) pTime.textContent = `${Media.fmtTime((seek.value / 1000) * d)} / ${Media.fmtTime(d)}`;
  });
  seek.addEventListener('change', () => {
    const d = audio.duration;
    if (isFinite(d)) audio.currentTime = (seek.value / 1000) * d;
    seeking = false;
  });

  // 토글 기억
  function restoreToggles() {
    try {
      const s = JSON.parse(localStorage.getItem('poetry-toggles') || '{}');
      if (typeof s.autoPlay === 'boolean') autoPlay.checked = s.autoPlay;
      if (typeof s.autoNext === 'boolean') autoNext.checked = s.autoNext;
    } catch (e) { /* 무시 */ }
  }
  function saveToggles() {
    try { localStorage.setItem('poetry-toggles', JSON.stringify({ autoPlay: autoPlay.checked, autoNext: autoNext.checked })); } catch (e) { /* 무시 */ }
  }
  autoPlay.addEventListener('change', () => {
    saveToggles();
    if (autoPlay.checked && audio.src && audio.paused && pages[idx]?.type === 'poem') { unlocked = true; tryPlay(); }
  });
  autoNext.addEventListener('change', () => {
    saveToggles();
    clearTimeout(advanceTimer);
    const p = pages[idx];
    if (autoNext.checked && p && p.type === 'poem' && !p.hasAudio) {
      const my = gen;
      advanceTimer = setTimeout(() => { if (my === gen) next(); }, 7000);
    }
  });

  /* ───── 목차 ───── */
  function buildToc() {
    const list = $('tocList');
    list.innerHTML = '';
    pages.forEach((p, i) => {
      if (p.type !== 'poem' || p.page > 0) return; // 학생마다 첫 쪽만
      const li = el('li', '', `<button><span class="tn">${i}</span><span class="tt">${esc(p.title || p.name)}</span>
        <span class="tw">${esc(p.name)}${p.of > 1 ? ` · ${p.of}쪽` : ''}</span>${p.hasAudio ? '<span class="ta">🔊</span>' : ''}</button>`);
      li.dataset.i = i;
      li.querySelector('button').addEventListener('click', () => {
        closeToc();
        unlockAudio();
        goTo(i, i >= idx ? 1 : -1);
      });
      list.appendChild(li);
    });
  }
  function closeToc() { $('tocBg').classList.add('hidden'); }
  $('tocBtn').addEventListener('click', () => { if (pages.length > 1) $('tocBg').classList.remove('hidden'); });
  $('tocClose').addEventListener('click', closeToc);
  $('tocBg').addEventListener('click', (e) => { if (e.target.id === 'tocBg') closeToc(); });

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.remove('show'), 2600);
  }
})();
