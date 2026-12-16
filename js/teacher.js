// 교사 화면: 문집 목록·새 문집 → 문집별 설정(표지·제출·책장)과 작품 확인·공개·순서, 학생 비밀번호
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN_KEY = 'poetry-teacher-token';
  const PALETTE = [['#b5543c', '#e7a77f'], ['#3f6b8f', '#9cc0dc'], ['#4f7d5a', '#a9cfa8'], ['#7a5a96', '#c7b1dd'], ['#a8842c', '#e6cf86'], ['#3e7d7a', '#9fd1cc']];
  const colorsOf = (id, i = 0) => PALETTE[(Number(String(id).replace(/\D/g, '')) || i) % PALETTE.length];

  let token = sessionStorage.getItem(TOKEN_KEY) || '';
  let home = null;          // { settings, books, students }
  let cur = null;           // { book, works }  지금 보고 있는 문집
  let order = [];
  let orderChanged = false;
  const coverCache = new Map(); // bookId -> Promise<url>

  $('maker').textContent = `만든이 ${APP_CONFIG.MAKER} · ${APP_CONFIG.VERSION}`;
  const base = location.href.replace(/[^/]*([?#].*)?$/, '');
  $('studentLink').href = base + 'student.html';
  $('studentUrl').value = base + 'student.html';
  $('studentCopy').addEventListener('click', async () => { await copy(base + 'student.html'); toast('학생 제출 화면 주소를 복사했어요'); });

  /* ───── 탭 (문집 · 공유 링크 · 학생) ───── */
  const TAB_KEY = 'poetry-teacher-tab';
  function setTab(name) {
    document.querySelectorAll('.tab').forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on);
    });
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
    try { sessionStorage.setItem(TAB_KEY, name); } catch (e) { /* 무시 */ }
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
  setTab((() => { try { return sessionStorage.getItem(TAB_KEY); } catch (e) { return null; } })() || 'books');

  function show(view) {
    ['loginView', 'homeView', 'bookView', 'bootMsg'].forEach((v) => $(v).classList.toggle('hidden', v !== view));
    window.scrollTo(0, 0);
  }
  function toast(t) {
    const el = $('toast'); el.textContent = t; el.classList.add('show');
    clearTimeout(el._h); el._h = setTimeout(() => el.classList.remove('show'), 2600);
  }
  function fail(e) {
    if (/로그인이 끝났/.test(e.message)) { sessionStorage.removeItem(TOKEN_KEY); token = ''; show('loginView'); }
    toast(e.message);
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); }
    catch (e) {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
      document.execCommand('copy'); t.remove();
    }
  }
  const shelfUrl = () => `${base}index.html?book=${encodeURIComponent(home.settings.code)}`;
  const bookUrl = (id) => `${shelfUrl()}&id=${encodeURIComponent(id)}`;

  function getCover(id) {
    if (!coverCache.has(id)) {
      const pr = API.call('teacherCover', { token, bookId: id }).then(API.fileToUrl);
      pr.catch(() => coverCache.delete(id));
      coverCache.set(id, pr);
    }
    return coverCache.get(id);
  }
  function paintCover(box, b, big) {
    const [c1, c2] = colorsOf(b.id);
    box.style.setProperty('--c1', c1);
    box.style.setProperty('--c2', c2);
    box.innerHTML = '❦';
    const turl = API.thumbUrl(b.thumb);
    if (turl) {
      const img = new Image(); img.alt = '표지'; img.src = turl;
      box.appendChild(img);
      if (!big) return; // 목록에서는 작은 그림이면 충분
    }
    if (b.hasCover) {
      getCover(b.id).then((url) => {
        const img = new Image(); img.alt = '표지'; img.src = url;
        box.appendChild(img);
      }).catch(() => {});
    }
  }

  /* ───── 로그인 ───── */
  if (token) { show('bootMsg'); loadHome().catch(() => { sessionStorage.removeItem(TOKEN_KEY); token = ''; show('loginView'); }); }
  else show('loginView');

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('loginBtn'); btn.disabled = true; btn.textContent = '확인 중…';
    $('loginMsg').innerHTML = '';
    try {
      const r = await API.call('teacherLogin', { pw: $('tpw').value.trim() });
      token = r.token; sessionStorage.setItem(TOKEN_KEY, token);
      show('bootMsg');
      await loadHome();
    } catch (err) {
      show('loginView');
      $('loginMsg').innerHTML = `<div class="msg error">${esc(err.message)}</div>`;
    } finally { btn.disabled = false; btn.textContent = '들어가기'; }
  });
  document.querySelectorAll('.logout').forEach((b) => b.addEventListener('click', () => { sessionStorage.removeItem(TOKEN_KEY); location.reload(); }));

  /* ───── 문집 목록 (처음) ───── */
  async function loadHome() {
    home = await API.call('teacherHome', { token, have: API.thumbKeys() });
    try { localStorage.setItem('poetry-book-code', home.settings.code); } catch (e) { /* 무시 */ }
    show('homeView');
    renderHome();
    fillMissingThumbs();
  }

  // 작은 그림 없이 올린 예전 표지가 있으면, 뒤에서 조용히 작은 그림을 만들어 올림 (한 번만)
  let filling = false;
  async function fillMissingThumbs() {
    if (filling) return;
    filling = true;
    try {
      for (const b of home.books.filter((x) => x.hasCover && !x.thumb)) {
        try {
          const url = await getCover(b.id);
          const blob = await (await fetch(url)).blob();
          const thumb = await Media.makeThumb(blob);
          await API.call('teacherUpdateBook', { token, bookId: b.id, thumb: { b64: await API.blobToBase64(thumb) } }, { retries: 0 });
        } catch (e) { /* 다음에 다시 시도 */ }
      }
    } finally { filling = false; }
  }

  // 표지 사진 → { cover, thumb } 보낼 꾸러미
  async function coverPayload(blob) {
    const thumb = await Media.makeThumb(blob);
    return { cover: { b64: await API.blobToBase64(blob), mime: 'image/jpeg' }, thumb: { b64: await API.blobToBase64(thumb) } };
  }
  $('refreshBtn').addEventListener('click', () => { coverCache.clear(); loadHome().then(() => toast('새로 불러왔어요')).catch(fail); });

  // 선생님이 '책장 열기'를 누르면 바로 보이도록, 가진 정보로 책장을 미리 채워 둠 (열리면 서버에서 다시 확인)
  function primeShelf() {
    try {
      const data = {
        className: home.settings.className,
        books: home.books.filter((b) => b.show).map((b) => ({
          id: b.id, title: b.title, hasCover: b.hasCover,
          thumb: b.thumb ? { key: b.thumb.key } : null, count: b.published
        }))
      };
      home.books.forEach((b) => b.thumb && API.thumbUrl(b.thumb)); // 그림도 보관
      localStorage.setItem('pbs:' + home.settings.code, JSON.stringify(data));
    } catch (e) { /* 무시 */ }
  }

  // 문집 한 권도 마찬가지로 미리 채워 둠 ('문집 열기')
  function primeBook() {
    try {
      const b = cur.book;
      const hb = home && home.books.find((x) => x.id === b.id);
      const data = {
        id: b.id, title: b.title, hasCover: b.hasCover,
        thumb: hb && hb.thumb ? { key: hb.thumb.key } : null,
        className: home ? home.settings.className : '',
        pages: cur.works.filter((w) => w.status === '공개').map((w) => ({
          no: w.no, name: w.name, title: w.title, hasImage: w.hasImage, pages: w.pages || 0, hasAudio: w.hasAudio
        }))
      };
      if (b.show) localStorage.setItem(`pbi:${home.settings.code}:${b.id}`, JSON.stringify(data));
    } catch (e) { /* 무시 */ }
  }

  function renderHome() {
    primeShelf();
    $('shareUrl').value = shelfUrl();
    $('openBtn').href = shelfUrl();
    $('sClass').value = home.settings.className;

    const box = $('tbooks');
    box.innerHTML = '';
    home.books.forEach((b) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'tbook';
      card.innerHTML = `
        <div class="tb-cover"></div>
        <div class="tb-info">
          <div class="tb-title">${esc(b.title)}</div>
          <div class="tb-badges">
            <span class="badge ${b.open ? 'on' : 'off'}">${b.open ? '제출 받는 중' : '제출 닫힘'}</span>
            <span class="badge ${b.show ? 'on' : 'off'}">${b.show ? '책장에 보임' : '책장에서 숨김'}</span>
            <span class="badge">${Number(b.maxPages) > 1 ? `여러 장 · ${b.maxPages}쪽` : '한 장'}</span>
          </div>
          <div class="tb-count">제출 ${b.submitted}/${b.total} · 확인 중 ${b.review} · 공개 ${b.published}</div>
        </div>`;
      paintCover(card.querySelector('.tb-cover'), b);
      card.addEventListener('click', () => openBook(b.id));
      box.appendChild(card);
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'tbook new-book';
    add.textContent = '＋ 새 문집 만들기';
    add.addEventListener('click', openNewModal);
    box.appendChild(add);

    renderPwTable();
    const review = home.books.reduce((n, b) => n + b.review, 0);
    const bt = document.querySelector('.tab[data-tab="books"]');
    bt.innerHTML = `📚 문집${review ? `<span class="tab-n" title="확인 중인 작품">${review}</span>` : ''}`;
  }

  $('copyBtn').addEventListener('click', async () => { await copy(shelfUrl()); toast('책장 링크를 복사했어요'); });
  $('newCodeBtn').addEventListener('click', async () => {
    if (!confirm('새 링크를 만들면 지금까지 보낸 링크로는 문집을 볼 수 없어요. 새로 만들까요?')) return;
    try {
      const r = await API.call('teacherNewCode', { token });
      home.settings.code = r.code;
      try { localStorage.setItem('poetry-book-code', r.code); } catch (e) { /* 무시 */ }
      renderHome();
      toast('새 링크를 만들었어요. 학부모께 다시 보내 주세요.');
    } catch (e) { fail(e); }
  });
  $('saveClassBtn').addEventListener('click', async () => {
    try {
      await API.call('teacherSaveSettings', { token, className: $('sClass').value });
      home.settings.className = $('sClass').value.trim();
      toast('학급 이름을 저장했어요');
    } catch (e) { fail(e); }
  });

  /* ───── 새 문집 만들기 ───── */
  let newCover = null;
  // 쪽 수 고르는 칸 채우기 (2~20쪽)
  for (let n = 2; n <= 20; n++) {
    const o = document.createElement('option');
    o.value = n; o.textContent = `여러 장 · 최대 ${n}쪽`;
    $('bPages').appendChild(o);
  }
  document.querySelectorAll('input[name="nPages"]').forEach((r) => r.addEventListener('change', () => {
    $('nMaxRow').classList.toggle('hidden', document.querySelector('input[name="nPages"]:checked').value !== 'many');
  }));

  function openNewModal() {
    $('newForm').reset();
    $('nMaxRow').classList.add('hidden');
    newCover = null;
    $('nCoverPrev').innerHTML = '❦';
    $('newMsg').innerHTML = '';
    $('newModal').classList.remove('hidden');
    setTimeout(() => $('nTitle').focus(), 50);
  }
  $('newBookBtn').addEventListener('click', openNewModal);
  $('newClose').addEventListener('click', () => $('newModal').classList.add('hidden'));
  $('nCoverFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      newCover = (await Media.prepareArtwork(f)).blob;
      $('nCoverPrev').innerHTML = `❦<img src="${URL.createObjectURL(newCover)}" alt="">`;
    } catch (err) { $('newMsg').innerHTML = `<div class="msg error">${esc(err.message)}</div>`; }
  });
  $('newForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('nTitle').value.trim();
    if (!title) return;
    const btn = $('nCreate'); btn.disabled = true; btn.textContent = '만드는 중…';
    try {
      const many = document.querySelector('input[name="nPages"]:checked').value === 'many';
      const maxPages = many ? Math.max(2, Math.min(20, Number($('nMax').value) || 10)) : 1;
      const body = { token, title, open: $('nOpen').checked, show: $('nShow').checked, maxPages };
      if (newCover) Object.assign(body, await coverPayload(newCover));
      const r = await API.call('teacherCreateBook', body, { retries: 0 });
      $('newModal').classList.add('hidden');
      toast(`'${title}' 문집을 만들었어요${body.open ? '. 학생들이 바로 글을 올릴 수 있어요' : ''}`);
      home = await API.call('teacherHome', { token, have: API.thumbKeys() });
      openBook(r.id);
    } catch (err) {
      $('newMsg').innerHTML = `<div class="msg error">${esc(err.message)}</div>`;
    } finally { btn.disabled = false; btn.textContent = '만들기'; }
  });

  /* ───── 학생 비밀번호 ───── */
  $('showPw').addEventListener('change', renderPwTable);
  function renderPwTable() {
    const tb = $('pwBody');
    tb.innerHTML = '';
    home.students.forEach((s) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${esc(s.no)}</td><td>${esc(s.name)}</td>
        <td class="pwc"><span class="pwv">${$('showPw').checked ? esc(s.pw) : '••••'}</span><button class="btn small">변경</button></td>`;
      tr.querySelector('button').addEventListener('click', () => editPw(s));
      tb.appendChild(tr);
    });
  }
  function editPw(s) {
    openModal(`${s.no}번 ${s.name} 비밀번호`, `
      <div class="pw-edit">
        <label class="field"><span>새 비밀번호 (숫자·영문 1~20자)</span>
          <input type="text" id="pwInput" inputmode="numeric" maxlength="20" autocomplete="off" value="${esc(s.pw)}"></label>
        <div class="row">
          <button class="btn primary" id="pwSave">저장</button>
          <button class="btn" id="pwDefault">규칙대로 (${esc(s.pwDefault)})</button>
        </div>
        <div id="pwMsg"></div>
      </div>`);
    const input = $('pwInput');
    input.focus(); input.select();
    const save = async (pw) => {
      pw = String(pw).trim();
      if (!/^[0-9A-Za-z]{1,20}$/.test(pw)) { $('pwMsg').innerHTML = '<div class="msg error">숫자·영문 1~20자로 정해 주세요.</div>'; return; }
      $('pwSave').disabled = true; $('pwDefault').disabled = true;
      try {
        const r = await API.call('teacherSetPassword', { token, no: s.no, pw });
        s.pw = r.pw;
        closeModal();
        renderPwTable();
        toast(`${s.name} 비밀번호를 ${r.pw}(으)로 바꿨어요`);
      } catch (e) {
        $('pwMsg').innerHTML = `<div class="msg error">${esc(e.message)}</div>`;
        $('pwSave').disabled = false; $('pwDefault').disabled = false;
      }
    };
    $('pwSave').addEventListener('click', () => save(input.value));
    $('pwDefault').addEventListener('click', () => save(s.pwDefault));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(input.value); });
  }

  /* ───── 문집 한 권 ───── */
  async function openBook(id) {
    show('bootMsg');
    try {
      cur = await API.call('teacherBook', { token, bookId: id });
      const hb = home && home.books.find((x) => x.id === id);
      if (hb) cur.book.thumb = hb.thumb; // 작은 그림을 먼저 보여 줌
      order = cur.works.map((w) => w.no);
      orderChanged = false;
      show('bookView');
      renderBook();
    } catch (e) { show('homeView'); fail(e); }
  }
  $('backBtn').addEventListener('click', () => {
    if (orderChanged && !confirm('저장하지 않은 순서가 있어요. 목록으로 갈까요?')) return;
    show('bootMsg');
    loadHome().catch((e) => { show('homeView'); fail(e); });
  });
  $('refreshBookBtn').addEventListener('click', () => openBook(cur.book.id).then(() => toast('새로 불러왔어요')));

  function renderBook() {
    const b = cur.book;
    $('bvTitle').textContent = b.title;
    $('bTitle').value = b.title;
    $('swOpen').checked = b.open;
    $('bPages').value = String(Number(b.maxPages) || 1);
    $('swShow').checked = b.show;
    $('bookUrl').value = bookUrl(b.id);
    $('bookOpen').href = bookUrl(b.id);
    $('coverRemove').disabled = !b.hasCover;
    paintCover($('coverPrev'), b, true);
    $('bookMsg').innerHTML = b.show ? '' : '<div class="msg info">지금은 책장에서 숨겨져 있어서 학부모가 이 문집을 볼 수 없어요.</div>';
    renderTable();
  }

  async function updateBook(patch, okMsg) {
    try {
      await API.call('teacherUpdateBook', { token, bookId: cur.book.id, ...patch }, { retries: 0 });
      toast(okMsg);
      return true;
    } catch (e) { fail(e); return false; }
  }

  $('bTitleSave').addEventListener('click', async () => {
    const t = $('bTitle').value.trim();
    if (!t) { toast('문집 제목을 써 주세요'); return; }
    if (await updateBook({ title: t }, '제목을 바꿨어요')) { cur.book.title = t; renderBook(); }
  });
  $('bPages').addEventListener('change', async (e) => {
    const v = Number(e.target.value) || 1;
    const before = Number(cur.book.maxPages) || 1;
    const fewer = cur.works.filter((w) => (w.pages || 0) > v).length;
    if (fewer && !confirm(`이미 ${v}쪽보다 많이 올린 학생이 ${fewer}명 있어요. 올린 쪽은 그대로 두고, 다음에 고칠 때부터 ${v}쪽까지만 올릴 수 있어요. 바꿀까요?`)) {
      e.target.value = String(before); return;
    }
    if (await updateBook({ maxPages: v }, v > 1 ? `학생 한 명이 ${v}쪽까지 올릴 수 있어요` : '한 장만 받도록 바꿨어요')) cur.book.maxPages = v;
    else e.target.value = String(before);
  });
  $('swOpen').addEventListener('change', async (e) => {
    const v = e.target.checked;
    if (await updateBook({ open: v }, v ? '학생 제출을 열었어요. 학생 화면에 이 문집이 나타나요' : '학생 제출을 닫았어요')) cur.book.open = v;
    else e.target.checked = !v;
  });
  $('swShow').addEventListener('change', async (e) => {
    const v = e.target.checked;
    if (await updateBook({ show: v }, v ? '책장에 보이게 했어요' : '책장에서 숨겼어요')) { cur.book.show = v; renderBook(); }
    else e.target.checked = !v;
  });
  $('coverFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    $('coverPrev').innerHTML = '<div class="spinner" style="width:26px;height:26px"></div>';
    try {
      const blob = (await Media.prepareArtwork(f)).blob;
      const ok = await updateBook(await coverPayload(blob), '표지 사진을 바꿨어요');
      if (ok) {
        cur.book.hasCover = true;
        cur.book.thumb = null;
        coverCache.set(cur.book.id, Promise.resolve(URL.createObjectURL(blob)));
      }
    } catch (err) { toast(err.message); }
    renderBook();
  });
  $('coverRemove').addEventListener('click', async () => {
    if (!confirm('표지 사진을 지울까요? 기본 표지로 바뀌어요.')) return;
    if (await updateBook({ removeCover: true }, '표지 사진을 지웠어요')) {
      cur.book.hasCover = false;
      cur.book.thumb = null;
      coverCache.delete(cur.book.id);
      renderBook();
    }
  });
  $('bookCopy').addEventListener('click', async () => { await copy(bookUrl(cur.book.id)); toast('이 문집 링크를 복사했어요'); });

  /* ───── 학생 작품 표 ───── */
  const byNo = (no) => cur.works.find((s) => String(s.no) === String(no));
  const STATUS_TEXT = { '검토중': '확인 중', '공개': '공개', '숨김': '숨김' };

  function renderTable() {
    primeBook();
    const list = order.map(byNo).filter(Boolean);
    const cnt = (st) => list.filter((s) => s.status === st).length;
    $('stats').innerHTML = `
      <div class="stat">전체<b>${list.length}</b></div>
      <div class="stat">제출<b>${list.length - cnt('미제출')}</b></div>
      <div class="stat">확인 중<b>${cnt('검토중')}</b></div>
      <div class="stat">공개<b>${cnt('공개')}</b></div>
      <div class="stat">낭독 있음<b>${list.filter((s) => s.hasAudio).length}</b></div>`;

    const tb = $('tbody');
    tb.innerHTML = '';
    list.forEach((s, i) => {
      const tr = document.createElement('tr');
      if (s.status === '미제출') tr.className = 'none';
      tr.innerHTML = `
        <td class="ord"><button class="arrow" data-up ${i === 0 ? 'disabled' : ''} aria-label="위로">▲</button>
            <button class="arrow" data-down ${i === list.length - 1 ? 'disabled' : ''} aria-label="아래로">▼</button></td>
        <td>${esc(s.no)}</td>
        <td>${esc(s.name)}</td>
        <td><span class="title">${esc(s.title) || '<span class="muted">-</span>'}</span></td>
        <td>${s.hasImage ? `<button class="btn small" data-img>보기${s.pages > 1 ? ` · ${s.pages}쪽` : ''}</button>` : '<span class="muted">없음</span>'}</td>
        <td>${s.hasAudio ? '<button class="btn small" data-aud>듣기</button>' : '<span class="muted">없음</span>'}</td>
        <td>${s.status !== '미제출'
          ? `<select data-status>${['검토중', '공개', '숨김'].map((v) => `<option value="${v}" ${s.status === v ? 'selected' : ''}>${STATUS_TEXT[v]}</option>`).join('')}</select>`
          : '<span class="badge">미제출</span>'}</td>
        <td class="hide-sm"><span class="muted">${esc(s.updated)}</span></td>`;
      tr.querySelector('[data-up]').addEventListener('click', () => move(i, -1));
      tr.querySelector('[data-down]').addEventListener('click', () => move(i, 1));
      tr.querySelector('[data-img]')?.addEventListener('click', () => preview(s, 'image'));
      tr.querySelector('[data-aud]')?.addEventListener('click', () => preview(s, 'audio'));
      tr.querySelector('[data-status]')?.addEventListener('change', (e) => setStatus([s.no], e.target.value, e.target));
      tb.appendChild(tr);
    });
    $('orderBar').classList.toggle('hidden', !orderChanged);
  }

  async function setStatus(nos, status, selectEl) {
    if (selectEl) selectEl.disabled = true;
    try {
      await API.call('teacherSetStatus', { token, bookId: cur.book.id, nos, status });
      nos.forEach((no) => { const s = byNo(no); if (s && s.status !== '미제출') s.status = status; });
      renderTable();
      toast(status === '공개' ? '문집에 공개했어요' : status === '숨김' ? '숨겼어요' : '확인 중으로 바꿨어요');
    } catch (e) { fail(e); renderTable(); }
  }

  $('publishAllBtn').addEventListener('click', () => {
    const nos = cur.works.filter((s) => s.status === '검토중').map((s) => s.no);
    if (!nos.length) { toast('확인 중인 작품이 없어요'); return; }
    if (!confirm(`확인 중인 작품 ${nos.length}개를 모두 공개할까요?`)) return;
    setStatus(nos, '공개');
  });
  $('unpublishAllBtn').addEventListener('click', () => {
    const nos = cur.works.filter((s) => s.status === '공개').map((s) => s.no);
    if (!nos.length) { toast('공개 중인 작품이 없어요'); return; }
    if (!confirm(`공개 중인 작품 ${nos.length}개를 모두 확인 중으로 바꿀까요?\n바꾸면 학부모 문집에서 잠시 보이지 않아요.`)) return;
    setStatus(nos, '검토중');
  });

  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    orderChanged = true;
    renderTable();
  }
  $('resetOrderBtn').addEventListener('click', () => {
    order = cur.works.map((s) => s.no).sort((a, b) => Number(a) - Number(b));
    orderChanged = true;
    renderTable();
  });
  $('cancelOrderBtn').addEventListener('click', () => {
    order = cur.works.map((s) => s.no);
    orderChanged = false;
    renderTable();
  });
  $('saveOrderBtn').addEventListener('click', async () => {
    try {
      await API.call('teacherSetOrder', { token, bookId: cur.book.id, nos: order });
      cur.works = order.map(byNo);
      orderChanged = false;
      renderTable();
      toast('순서를 저장했어요');
    } catch (e) { fail(e); }
  });

  /* ───── 미리보기 · 공용 창 ───── */
  function openModal(title, html) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = html;
    $('modalBg').classList.remove('hidden');
  }
  function closeModal() {
    $('modalBg').classList.add('hidden');
    $('modalBody').innerHTML = '';
  }
  async function preview(s, kind) {
    openModal(`${s.no}번 ${s.name} · ${s.title || '제목 없음'}`, '<div class="spinner" style="margin:30px auto"></div>');
    try {
      if (kind === 'image' && s.pages > 1) {
        const box = document.createElement('div');
        box.className = 'pv-pages';
        $('modalBody').innerHTML = `<div class="hint" style="margin:0 0 10px">${s.artKind ? s.artKind + ' · ' : ''}${s.pages}쪽</div>`;
        $('modalBody').appendChild(box);
        for (let i = 0; i < s.pages; i++) {
          const f = await API.call('teacherFile', { token, bookId: cur.book.id, no: s.no, kind, page: i });
          if ($('modalBg').classList.contains('hidden')) return; // 창을 닫았으면 그만
          box.insertAdjacentHTML('beforeend', `<div class="pv-label">${i + 1}쪽</div><img src="${API.fileToUrl(f)}" alt="${i + 1}쪽">`);
        }
        return;
      }
      const f = await API.call('teacherFile', { token, bookId: cur.book.id, no: s.no, kind });
      const url = API.fileToUrl(f);
      $('modalBody').innerHTML = kind === 'image' ? `<img src="${url}" alt="작품">` : `<audio controls autoplay src="${url}"></audio>`;
    } catch (e) {
      $('modalBody').innerHTML = `<div class="msg error">${esc(e.message)}</div>`;
    }
  }
  $('modalClose').addEventListener('click', closeModal);
  $('modalBg').addEventListener('click', (e) => { if (e.target.id === 'modalBg') closeModal(); });
  $('newModal').addEventListener('click', (e) => { if (e.target.id === 'newModal') $('newModal').classList.add('hidden'); });
})();
