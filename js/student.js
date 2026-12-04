// 학생 화면: 로그인 → 제목·시화·낭독 → 제출
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN_KEY = 'poetry-student-token';

  let token = sessionStorage.getItem(TOKEN_KEY) || '';
  let me = null;
  let newArt = null;      // Blob (JPG)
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
    ['loginView', 'mainView', 'bootMsg'].forEach((v) => $(v).classList.toggle('hidden', v !== view));
  }

  /* ───── 로그인: 번호·이름 고르기 → 비밀번호 ───── */
  let picked = null;

  if (token) {
    show('bootMsg');
    API.call('studentMe', { token })
      .then((st) => { me = st; enterMain(); })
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
      token = r.token; me = r.student;
      sessionStorage.setItem(TOKEN_KEY, token);
      enterMain();
    } catch (err) {
      msg('loginMsg', esc(err.message), 'error');
    } finally {
      btn.disabled = false; btn.textContent = '들어가기';
    }
  });

  $('logoutBtn').addEventListener('click', () => {
    if (dirty() && !confirm('아직 제출하지 않은 내용이 있어요. 나갈까요?')) return;
    sessionStorage.removeItem(TOKEN_KEY);
    location.reload();
  });

  /* ───── 작업 화면 ───── */
  function enterMain() {
    show('mainView');
    $('whoName').textContent = `${me.no}번 ${me.name}`;
    renderStatus();
    $('title').value = me.title || '';
    newArt = null; newAudio = null; removeAudio = false;
    $('artPreview').innerHTML = ''; $('audioPreview').innerHTML = '';
    if (me.hasImage) loadExisting('image');
    if (me.hasAudio) loadExisting('audio');
    if (!Media.canRecord()) {
      $('recBox').innerHTML = '<span class="hint">이 기기에서는 바로 녹음이 안 돼요. 아래에서 음성 파일을 골라 주세요.</span>';
    }
    updateSaveBar();
  }

  // 제출 현황: 제목·시화·낭독 중 무엇이 들어갔는지
  function renderProgress() {
    const items = [
      ['제목', 'secTitle', !!me.title, $('title').value.trim() !== (me.title || '')],
      ['시화', 'secArt', me.hasImage, !!newArt],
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
    const label = { '미제출': '아직 제출 전', '검토중': '선생님 확인 중', '공개': '시집에 실렸어요', '숨김': '잠시 숨김' }[s] || s;
    const b = $('whoStatus');
    b.className = 'badge ' + s;
    b.textContent = label;
  }

  async function loadExisting(kind) {
    const box = kind === 'image' ? 'artPreview' : 'audioPreview';
    $(box).innerHTML = '<div class="hint">지금 올라가 있는 파일을 불러오는 중…</div>';
    try {
      const f = await API.call('studentFile', { token, kind });
      if ((kind === 'image' && newArt) || (kind === 'audio' && newAudio)) return; // 그새 새 파일을 골랐으면 무시
      const url = API.fileToUrl(f);
      $(box).innerHTML = kind === 'image'
        ? `<div class="hint" style="margin-bottom:8px">지금 올라가 있는 시화</div><img src="${url}" alt="내 시화">`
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
      $(box).innerHTML = `<div class="hint">올라간 파일을 불러오지 못했어요. (${esc(e.message)})</div>`;
    }
  }

  // 시화 고르기
  $('artFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    msg('artMsg', '시화를 준비하는 중…');
    try {
      const r = await Media.prepareArtwork(file);
      newArt = r.blob;
      const url = URL.createObjectURL(r.blob);
      $('artPreview').innerHTML = `<div class="hint" style="margin-bottom:8px">새로 올릴 시화</div><img src="${url}" alt="새 시화">`;
      msg('artMsg', r.pages > 1 ? `PDF가 ${r.pages}쪽이에요. 첫 쪽만 시집에 실려요.` : '', 'info');
    } catch (err) {
      msg('artMsg', esc(err.message || '시화를 열지 못했어요.'), 'error');
    }
    updateSaveBar();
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
        msg('audioMsg', '이 음성 파일은 시집에서 재생할 수 없는 형식이에요. ' +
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
    return !!(newArt || newAudio || removeAudio || ($('title').value.trim() !== (me?.title || '')));
  }

  function updateSaveBar() {
    const parts = [];
    if ($('title').value.trim() !== (me.title || '')) parts.push('제목');
    if (newArt) parts.push('시화');
    if (newAudio) parts.push('낭독');
    if (removeAudio) parts.push('낭독 지우기');
    const missing = [];
    if (!$('title').value.trim()) missing.push('제목');
    if (!(me.hasImage || newArt)) missing.push('시화');
    if (!((me.hasAudio && !removeAudio) || newAudio)) missing.push('낭독');
    const later = missing.length && missing.length < 3 ? ` · ${missing.join(', ')}은(는) 나중에 올려도 돼요` : '';
    $('saveInfo').textContent = parts.length
      ? `바꾼 내용: ${parts.join(', ')}${later}`
      : (me.status === '미제출' ? '제목, 시화, 낭독 중 준비된 것부터 올려도 돼요' : '바꾼 내용이 없어요');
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
      const body = { token, title: $('title').value.trim() };
      if (newArt) body.image = { b64: await API.blobToBase64(newArt), mime: 'image/jpeg' };
      if (newAudio) body.audio = { b64: await API.blobToBase64(newAudio.blob), mime: newAudio.mime, ext: newAudio.ext };
      else if (removeAudio) body.removeAudio = true;
      me = await API.call('studentSave', body, { retries: 0 });
      const hadNewAudio = !!newAudio;
      newArt = null; newAudio = null; removeAudio = false;
      renderStatus();
      if (!me.hasAudio) $('audioPreview').innerHTML = '';
      else if (hadNewAudio) loadExisting('audio');
      const later = !me.hasAudio ? ' 낭독은 나중에 다시 들어와서 녹음해도 돼요.' : '';
      msg('saveMsg', '제출했어요! 선생님이 확인하면 시집에 실려요. 🌱' + later, 'ok');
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
  $('pwBtn').addEventListener('click', () => {
    $('pwForm').reset(); msg('pwMsg', '');
    pwModal.classList.remove('hidden');
    setTimeout(() => $('pwOld').focus(), 50);
  });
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
