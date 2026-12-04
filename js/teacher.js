// 교사 화면: 제출 확인, 공개/숨김, 순서, 공유 링크
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN_KEY = 'poetry-teacher-token';

  let token = sessionStorage.getItem(TOKEN_KEY) || '';
  let data = null;          // { settings, students }
  let order = [];           // 화면에 보이는 번호 순서
  let orderChanged = false;

  $('maker').textContent = `만든이 ${APP_CONFIG.MAKER} · ${APP_CONFIG.VERSION}`;
  const base = location.href.replace(/[^/]*([?#].*)?$/, '');
  $('studentLink').href = base + 'student.html';
  $('studentLink').textContent = base + 'student.html';

  function show(view) {
    ['loginView', 'mainView', 'bootMsg'].forEach((v) => $(v).classList.toggle('hidden', v !== view));
  }
  function toast(t) {
    const el = $('toast'); el.textContent = t; el.classList.add('show');
    clearTimeout(el._h); el._h = setTimeout(() => el.classList.remove('show'), 2400);
  }
  function fail(e) {
    if (/로그인이 끝났/.test(e.message)) { sessionStorage.removeItem(TOKEN_KEY); token = ''; show('loginView'); }
    toast(e.message);
  }

  /* ───── 로그인 ───── */
  if (token) { show('bootMsg'); load().catch(() => { sessionStorage.removeItem(TOKEN_KEY); token = ''; show('loginView'); }); }
  else show('loginView');

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('loginBtn'); btn.disabled = true; btn.textContent = '확인 중…';
    $('loginMsg').innerHTML = '';
    try {
      const r = await API.call('teacherLogin', { pw: $('tpw').value.trim() });
      token = r.token; sessionStorage.setItem(TOKEN_KEY, token);
      show('bootMsg');
      await load();
    } catch (err) {
      show('loginView');
      $('loginMsg').innerHTML = `<div class="msg error">${esc(err.message)}</div>`;
    } finally { btn.disabled = false; btn.textContent = '들어가기'; }
  });
  $('logoutBtn').addEventListener('click', () => { sessionStorage.removeItem(TOKEN_KEY); location.reload(); });
  $('refreshBtn').addEventListener('click', () => load().then(() => toast('새로 불러왔어요')).catch(fail));

  async function load() {
    data = await API.call('teacherList', { token });
    order = data.students.map((s) => s.no);
    orderChanged = false;
    show('mainView');
    renderSettings();
    renderTable();
  }

  /* ───── 문집 정보 · 링크 ───── */
  function shareUrl() { return `${base}index.html?book=${encodeURIComponent(data.settings.code)}`; }

  function renderSettings() {
    $('sTitle').value = data.settings.title;
    $('sClass').value = data.settings.className;
    $('shareUrl').value = shareUrl();
    try { localStorage.setItem('poetry-book-code', data.settings.code); } catch (e) { /* 무시 */ }
    $('openBtn').href = shareUrl();
  }

  $('saveSettingsBtn').addEventListener('click', async () => {
    try {
      await API.call('teacherSaveSettings', { token, title: $('sTitle').value, className: $('sClass').value });
      data.settings.title = $('sTitle').value.trim();
      data.settings.className = $('sClass').value.trim();
      toast('저장했어요');
    } catch (e) { fail(e); }
  });

  $('copyBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(shareUrl()); }
    catch (e) { $('shareUrl').select(); document.execCommand('copy'); }
    toast('링크를 복사했어요');
  });

  $('newCodeBtn').addEventListener('click', async () => {
    if (!confirm('새 링크를 만들면 지금까지 보낸 링크로는 문집을 볼 수 없어요. 새로 만들까요?')) return;
    try {
      const r = await API.call('teacherNewCode', { token });
      data.settings.code = r.code;
      renderSettings();
      toast('새 링크를 만들었어요. 학부모께 다시 보내 주세요.');
    } catch (e) { fail(e); }
  });

  /* ───── 학생 작품 표 ───── */
  const byNo = (no) => data.students.find((s) => String(s.no) === String(no));

  function renderTable() {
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
        <td class="pwc"><span class="pwv">${$('showPw').checked ? esc(s.pw) : '••••'}</span><button class="btn small" data-pw>변경</button></td>
        <td><span class="title">${esc(s.title) || '<span class="muted">-</span>'}</span></td>
        <td>${s.hasImage ? '<button class="btn small" data-img>보기</button>' : '<span class="muted">없음</span>'}</td>
        <td>${s.hasAudio ? '<button class="btn small" data-aud>듣기</button>' : '<span class="muted">없음</span>'}</td>
        <td>${s.status !== '미제출'
          ? `<select data-status>
               ${['검토중', '공개', '숨김'].map((v) => `<option value="${v}" ${s.status === v ? 'selected' : ''}>${v === '검토중' ? '확인 중' : v}</option>`).join('')}
             </select>`
          : '<span class="badge">미제출</span>'}</td>
        <td class="hide-sm"><span class="muted">${esc(s.updated)}</span></td>`;
      tr.querySelector('[data-up]').addEventListener('click', () => move(i, -1));
      tr.querySelector('[data-down]').addEventListener('click', () => move(i, 1));
      tr.querySelector('[data-pw]').addEventListener('click', () => editPw(s));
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
      await API.call('teacherSetStatus', { token, nos, status });
      nos.forEach((no) => { const s = byNo(no); if (s && s.status !== '미제출') s.status = status; });
      renderTable();
      toast(status === '공개' ? '문집에 공개했어요' : status === '숨김' ? '숨겼어요' : '확인 중으로 바꿨어요');
    } catch (e) { fail(e); renderTable(); }
  }

  $('publishAllBtn').addEventListener('click', () => {
    const nos = data.students.filter((s) => s.status === '검토중').map((s) => s.no);
    if (!nos.length) { toast('확인 중인 작품이 없어요'); return; }
    if (!confirm(`확인 중인 작품 ${nos.length}개를 모두 공개할까요?`)) return;
    setStatus(nos, '공개');
  });

  $('unpublishAllBtn').addEventListener('click', () => {
    const nos = data.students.filter((s) => s.status === '공개').map((s) => s.no);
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
    order = data.students.map((s) => s.no).sort((a, b) => Number(a) - Number(b));
    orderChanged = true;
    renderTable();
  });
  $('cancelOrderBtn').addEventListener('click', () => {
    order = data.students.map((s) => s.no);
    orderChanged = false;
    renderTable();
  });
  $('saveOrderBtn').addEventListener('click', async () => {
    try {
      await API.call('teacherSetOrder', { token, nos: order });
      data.students = order.map(byNo);
      orderChanged = false;
      renderTable();
      toast('순서를 저장했어요');
    } catch (e) { fail(e); }
  });

  /* ───── 비밀번호 ───── */
  $('showPw').addEventListener('change', renderTable);

  function editPw(s) {
    $('modalTitle').textContent = `${s.no}번 ${s.name} 비밀번호`;
    $('modalBody').innerHTML = `
      <div class="pw-edit">
        <label class="field"><span>새 비밀번호 (숫자·영문 1~20자)</span>
          <input type="text" id="pwInput" inputmode="numeric" maxlength="20" autocomplete="off" value="${esc(s.pw)}"></label>
        <div class="row">
          <button class="btn primary" id="pwSave">저장</button>
          <button class="btn" id="pwDefault">규칙대로 (${esc(s.pwDefault)})</button>
        </div>
        <div id="pwMsg"></div>
      </div>`;
    $('modalBg').classList.remove('hidden');
    const input = $('pwInput');
    input.focus(); input.select();
    const save = async (pw) => {
      pw = String(pw).trim();
      if (!/^[0-9A-Za-z]{1,20}$/.test(pw)) {
        $('pwMsg').innerHTML = '<div class="msg error">숫자·영문 1~20자로 정해 주세요.</div>';
        return;
      }
      $('pwSave').disabled = true; $('pwDefault').disabled = true;
      try {
        const r = await API.call('teacherSetPassword', { token, no: s.no, pw });
        s.pw = r.pw;
        closeModal();
        renderTable();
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

  /* ───── 미리보기 ───── */
  async function preview(s, kind) {
    $('modalTitle').textContent = `${s.no}번 ${s.name} · ${s.title || '제목 없음'}`;
    $('modalBody').innerHTML = '<div class="spinner" style="margin:30px auto"></div>';
    $('modalBg').classList.remove('hidden');
    try {
      const f = await API.call('teacherFile', { token, no: s.no, kind });
      const url = API.fileToUrl(f);
      $('modalBody').innerHTML = kind === 'image'
        ? `<img src="${url}" alt="작품">`
        : `<audio controls autoplay src="${url}"></audio>`;
    } catch (e) {
      $('modalBody').innerHTML = `<div class="msg error">${esc(e.message)}</div>`;
    }
  }
  function closeModal() {
    $('modalBg').classList.add('hidden');
    $('modalBody').innerHTML = '';
  }
  $('modalClose').addEventListener('click', closeModal);
  $('modalBg').addEventListener('click', (e) => { if (e.target.id === 'modalBg') closeModal(); });
})();
