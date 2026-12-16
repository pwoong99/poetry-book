/**
 * 우리 반 문집 — Google Apps Script 서버 (여러 권 문집)
 * 만든이: 푸르이든
 *
 * 구성
 *  - '학생' 시트 : 번호, 이름, (아이디-안 씀), 비밀번호
 *  - '문집' 시트 : 문집마다 한 줄 (제목, 표지, 제출 열림/닫힘, 책장 보임/숨김, 폴더)
 *  - '작품' 시트 : 문집×학생마다 한 줄 (글 제목, 작품·낭독 파일, 상태, 순서)
 *  - '설정' 시트 : 학급 이름, 공유 코드, 교사 비밀번호, 드라이브 폴더ID
 *  - 구글 드라이브 : 문집마다 하위 폴더에 표지·작품·낭독 파일 (비공개 유지)
 *
 * 예전(한 권) 버전에서 쓰던 자료는 처음 요청이 올 때 '문집' 1권으로 자동으로 옮겨집니다.
 * 배포: 배포 관리 → 수정 → 새 버전 (주소 그대로)
 */

const SHEET_STUDENTS = '학생';
const SHEET_SETTINGS = '설정';
const SHEET_BOOKS = '문집';
const SHEET_WORKS = '작품';

// 학생 시트 (A~D만 사용)
const SCOL = { NO: 0, NAME: 1, ID: 2, PW: 3 };
// 예전 버전에서 학생 시트 E~K에 있던 작품 정보 (자동 옮기기용)
const LEGACY = { TITLE: 4, IMG: 5, AUDIO: 6, AUDIO_MIME: 7, STATUS: 8, UPDATED: 9, ORDER: 10 };

const B_HEADERS = ['문집ID', '제목', '표지 파일ID', '제출', '책장', '폴더ID', '만든 날짜', '표지 작은그림ID', '쪽 수'];
const BCOL = { ID: 0, TITLE: 1, COVER: 2, OPEN: 3, SHOW: 4, FOLDER: 5, CREATED: 6, THUMB: 7, PAGES: 8 };

// 작품 파일ID 칸에는 여러 쪽이면 파일ID를 쉼표로 이어 순서대로 저장
const W_HEADERS = ['문집ID', '번호', '이름', '글 제목', '작품 파일ID', '낭독 파일ID', '음성 형식', '상태', '제출 시각', '순서', '작품 형식'];
const WCOL = { BOOK: 0, NO: 1, NAME: 2, TITLE: 3, IMG: 4, AUDIO: 5, AUDIO_MIME: 6, STATUS: 7, UPDATED: 8, ORDER: 9, KIND: 10 };

const MAX_PAGES_LIMIT = 20; // 문집 한 권에서 학생 한 명이 올릴 수 있는 쪽 수의 최댓값

const STATUS = { NONE: '미제출', REVIEW: '검토중', PUBLIC: '공개', HIDDEN: '숨김' };
const OPEN = { YES: '열림', NO: '닫힘' };
const SHOW = { YES: '보임', NO: '숨김' };

const KEY = {
  OLD_TITLE: '시집 제목',      // 예전 버전 문집 제목 (옮길 때만 사용)
  CLASS: '학급 이름',
  CODE: '공유 코드',
  TEACHER_PW: '교사 비밀번호',
  FOLDER: '드라이브 폴더ID'
};

const TOKEN_TTL = 6 * 60 * 60; // 6시간

// 학생 비밀번호 규칙: 앞자리 + 번호 두 자리 (예: 1번 → 6301, 15번 → 6315)
const PW_PREFIX = '63';

/* ───────────────────────── 처음 설정 ───────────────────────── */

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let sh = ss.getSheetByName(SHEET_STUDENTS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_STUDENTS, 0);
    sh.getRange(1, 1, 1, 4).setValues([['번호', '이름', '아이디(안 씀)', '비밀번호']])
      .setFontWeight('bold').setBackground('#f3e8d2');
    sh.setFrozenRows(1);
  }
  sh.getRange('C:D').setNumberFormat('@'); // 0으로 시작하는 비밀번호 보호

  let st = ss.getSheetByName(SHEET_SETTINGS) || ss.insertSheet(SHEET_SETTINGS);
  st.getRange('A:C').setNumberFormat('@');
  st.getRange(1, 1, 1, 3).setValues([['항목', '값', '설명']]).setFontWeight('bold').setBackground('#f3e8d2');
  st.setFrozenRows(1);
  const cur = readSettings_();
  const want = [
    [KEY.CLASS, cur[KEY.CLASS] || '6학년 3반', '책장·표지에 표시되는 학급 이름'],
    [KEY.CODE, cur[KEY.CODE] || makeCode_(10), '학부모 공유 링크 코드 (바꾸면 이전 링크는 막혀요)'],
    [KEY.TEACHER_PW, cur[KEY.TEACHER_PW] || String(Math.floor(100000 + Math.random() * 900000)), '교사 화면 비밀번호 (직접 바꿔도 돼요)'],
    [KEY.FOLDER, cur[KEY.FOLDER] || DriveApp.createFolder('우리 반 문집 파일').getId(), '문집 파일이 저장되는 드라이브 폴더']
  ];
  want.forEach(function (r) { if (!cur[r[0]]) writeSetting_(r[0], r[1], r[2]); });

  ensureSchema_();
  const s = readSettings_();
  Logger.log('설정 완료!  교사 비밀번호: ' + s[KEY.TEACHER_PW] + '  /  공유 코드: ' + s[KEY.CODE]);
  Logger.log('학생 시트에 번호·이름을 입력한 뒤 fillPasswords를 실행하세요.');
}

/** 비밀번호 칸이 빈 학생만 PW_PREFIX + 번호 두 자리로 채움 (예: 6301) */
function fillPasswords() {
  const sh = studentSheet_();
  sh.getRange('D:D').setNumberFormat('@');
  let count = 0;
  readStudents_().forEach(function (st) {
    if (!st.pw) {
      sh.getRange(st.row, SCOL.PW + 1).setNumberFormat('@').setValue(defaultPw_(st.no));
      count++;
    }
  });
  SpreadsheetApp.flush();
  Logger.log(count + '명의 비밀번호를 채웠어요. (예: 1번 → ' + defaultPw_(1) + ')');
}

/* '문집'·'작품' 시트가 없으면 만들고, 예전 한 권짜리 자료를 1권으로 옮김 */
function ensureSchema_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('schemaOk') === '1') return; // 이미 확인했으면 시트를 열지 않음
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss.getSheetByName(SHEET_BOOKS) && ss.getSheetByName(SHEET_WORKS)) { props.setProperty('schemaOk', '1'); return; }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (ss.getSheetByName(SHEET_BOOKS) && ss.getSheetByName(SHEET_WORKS)) return;

    const ws = ss.getSheetByName(SHEET_WORKS) || ss.insertSheet(SHEET_WORKS);
    ws.getRange('A:K').setNumberFormat('@');
    ws.getRange(1, 1, 1, W_HEADERS.length).setValues([W_HEADERS]).setFontWeight('bold').setBackground('#f3e8d2');
    ws.setFrozenRows(1);

    const bs = ss.getSheetByName(SHEET_BOOKS) || ss.insertSheet(SHEET_BOOKS);
    bs.getRange('A:I').setNumberFormat('@');
    bs.getRange(1, 1, 1, B_HEADERS.length).setValues([B_HEADERS]).setFontWeight('bold').setBackground('#f3e8d2');
    bs.setFrozenRows(1);
    bs.setColumnWidth(2, 200);

    // 예전 자료 옮기기
    const sh = ss.getSheetByName(SHEET_STUDENTS);
    if (!sh || sh.getLastRow() < 2 || sh.getLastColumn() < 5) return;
    const vals = sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(sh.getLastColumn(), 11)).getDisplayValues();
    const rows = [];
    vals.forEach(function (r) {
      const no = String(r[SCOL.NO]).trim(), name = String(r[SCOL.NAME]).trim();
      const title = String(r[LEGACY.TITLE]).trim(), img = String(r[LEGACY.IMG]).trim(), audio = String(r[LEGACY.AUDIO]).trim();
      if (!no || !name || !(title || img || audio)) return;
      rows.push(['b1', no, name, title, img, audio, String(r[LEGACY.AUDIO_MIME]).trim(),
        String(r[LEGACY.STATUS]).trim() || STATUS.REVIEW, String(r[LEGACY.UPDATED]).trim(), String(r[LEGACY.ORDER]).trim()]);
    });
    if (!rows.length) return;
    const s = readSettings_();
    bs.appendRow(['b1', s[KEY.OLD_TITLE] || '우리 반 문집', '', OPEN.YES, SHOW.YES, s[KEY.FOLDER] || '', today_()]);
    ws.getRange(2, 1, rows.length, W_HEADERS.length).setValues(rows);
    // 학생 시트의 예전 칸은 지우지 않고 '(옮김)' 표시만
    const hdr = sh.getRange(1, 5, 1, 7);
    hdr.setValues([hdr.getValues()[0].map(function (h) { return h ? String(h).replace(/\s*\(옮김\)$/, '') + ' (옮김)' : h; })]);
    SpreadsheetApp.flush();
  } finally {
    if (ss.getSheetByName(SHEET_BOOKS) && ss.getSheetByName(SHEET_WORKS)) props.setProperty('schemaOk', '1');
    lock.releaseLock();
  }
}

/* ───────────────────────── 웹 요청 처리 ───────────────────────── */

function doGet() {
  return ContentService.createTextOutput('우리 반 문집 서버가 동작 중입니다.');
}

function doPost(e) {
  let out;
  try {
    ensureSchema_();
    const req = JSON.parse(e.postData.contents || '{}');
    const fn = ACTIONS[req.action];
    if (!fn) throw new Error('알 수 없는 요청입니다.');
    out = { ok: true, data: fn(req) };
    if (WRITE_ACTIONS.indexOf(req.action) >= 0) bumpDataVersion_();
  } catch (err) {
    out = { ok: false, error: (err && err.message) ? err.message : String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

const ACTIONS = {
  /* ───── 공개 책장·문집 (학부모) ───── */
  shelf: function (req) {
    const snap = shelfSnap_();
    checkCodeWith_(snap.code, req.code);
    const thumbs = thumbsOf_(snap.books.map(function (b) { return { id: b.id, cover: b.hasCover, thumb: b.thumbId }; }), req.have);
    return {
      className: snap.className,
      books: snap.books.map(function (b) {
        return { id: b.id, title: b.title, hasCover: b.hasCover, thumb: thumbs[b.id] || null, count: b.count };
      })
    };
  },

  bookInfo: function (req) {
    const b = bookSnap_(req.bookId);
    checkCodeWith_(b.code, req.code);
    if (b.hidden) throw new Error('볼 수 없는 문집이에요.');
    return {
      id: b.id, title: b.title, hasCover: b.hasCover,
      thumb: thumbsOf_([{ id: b.id, cover: b.hasCover, thumb: b.thumbId }], req.have)[b.id] || null,
      className: b.className,
      pages: b.works.map(function (w) {
        return { no: w.no, name: w.name, title: w.title, hasImage: w.imgs.length > 0, pages: w.imgs.length, hasAudio: !!w.audio };
      })
    };
  },

  bookCover: function (req) {
    const b = bookSnap_(req.bookId);
    checkCodeWith_(b.code, req.code);
    if (b.hidden || !b.coverId) throw new Error('표지 사진이 없어요.');
    return coverOf_({ cover: b.coverId });
  },

  bookFile: function (req) {
    const b = bookSnap_(req.bookId);
    checkCodeWith_(b.code, req.code);
    if (b.hidden) throw new Error('볼 수 없는 문집이에요.');
    const w = b.works.filter(function (x) { return x.no === String(req.no); })[0];
    if (!w) throw new Error('볼 수 없는 작품입니다.');
    return fileOf_(w, req.kind, req.page);
  },

  /* ───── 학생 ───── */
  studentRoster: function () {
    return readStudents_()
      .sort(function (a, b) { return (Number(a.no) || 0) - (Number(b.no) || 0); })
      .map(function (st) { return { no: st.no, name: st.name }; });
  },

  studentLogin: function (req) {
    const pw = String(req.pw || '').trim();
    const st = findStudent_(req.no);
    if (!st) throw new Error('학생을 찾을 수 없어요.');
    if (!pw || pw !== (st.pw || defaultPw_(st.no))) throw new Error('비밀번호가 맞지 않아요.');
    const token = Utilities.getUuid();
    CacheService.getScriptCache().put('s_' + token, String(st.no), TOKEN_TTL);
    return { token: token, student: { no: st.no, name: st.name } };
  },

  studentMe: function (req) {
    const st = studentByToken_(req.token);
    return { no: st.no, name: st.name };
  },

  studentChangePassword: function (req) {
    const st = studentByToken_(req.token);
    const oldPw = String(req.oldPw || '').trim();
    const newPw = String(req.newPw || '').trim();
    if (oldPw !== (st.pw || defaultPw_(st.no))) throw new Error('지금 비밀번호가 맞지 않아요.');
    if (!/^[0-9A-Za-z]{4,20}$/.test(newPw)) throw new Error('새 비밀번호는 숫자·영문 4~20자로 정해 주세요.');
    studentSheet_().getRange(st.row, SCOL.PW + 1).setNumberFormat('@').setValue(newPw);
    SpreadsheetApp.flush();
    return true;
  },

  // 제출이 열린 문집 목록 (+ 내 제출 상태)
  studentBooks: function (req) {
    const st = studentByToken_(req.token);
    const works = readWorks_();
    const list = readBooks_().filter(function (b) { return b.open; }).sort(newestFirst_);
    const thumbs = thumbsOf_(list, req.have);
    return list.map(function (b) {
      const w = works.filter(function (x) { return x.book === b.id && x.no === st.no; })[0];
      return { id: b.id, title: b.title, hasCover: !!b.cover, thumb: thumbs[b.id] || null, maxPages: b.maxPages, my: publicWork_(w, st) };
    });
  },

  studentCover: function (req) {
    studentByToken_(req.token);
    return coverOf_(openBook_(req.bookId));
  },

  studentWork: function (req) {
    const st = studentByToken_(req.token);
    const b = openBook_(req.bookId);
    return { book: { id: b.id, title: b.title, maxPages: b.maxPages }, work: publicWork_(findWork_(b.id, st.no), st) };
  },

  studentFile: function (req) {
    const st = studentByToken_(req.token);
    const b = openBook_(req.bookId);
    const w = findWork_(b.id, st.no);
    if (!w) throw new Error('올린 파일이 없어요.');
    return fileOf_(w, req.kind, req.page);
  },

  studentSave: function (req) {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      const st = studentByToken_(req.token);
      const b = openBook_(req.bookId);
      const folder = bookFolder_(b);
      const ws = workSheet_();
      ensureWorkHeader_();
      const row = ensureWorkRow_(b.id, st);
      const w = findWork_(b.id, st.no);
      const base = pad2_(st.no) + '_' + st.name;

      ws.getRange(row, WCOL.NAME + 1).setValue(st.name);
      if (typeof req.title === 'string') ws.getRange(row, WCOL.TITLE + 1).setValue(req.title.trim().slice(0, 60));
      if (Array.isArray(req.pages)) {
        // 여러 쪽: [{keep: 기존 쪽 번호} | {b64}] 순서대로
        if (req.pages.length > b.maxPages) throw new Error('이 문집은 ' + b.maxPages + '쪽까지만 올릴 수 있어요.');
        const old = w.imgs;
        const ids = [];
        req.pages.forEach(function (p, i) {
          if (p && typeof p.keep === 'number' && old[p.keep]) { ids.push(old[p.keep]); return; }
          if (p && p.b64) {
            const f = folder.createFile(Utilities.newBlob(Utilities.base64Decode(p.b64), p.mime || 'image/jpeg', base + '_작품_' + pad2_(i + 1) + '.jpg'));
            ids.push(f.getId());
          }
        });
        old.forEach(function (id) { if (ids.indexOf(id) < 0) trashQuietly_(id); });
        ws.getRange(row, WCOL.IMG + 1).setValue(ids.join(','));
        ws.getRange(row, WCOL.KIND + 1).setValue(ids.length ? (req.artKind === 'pdf' ? 'PDF' : '사진') : '');
      } else if (req.image && req.image.b64) {
        // 한 장
        const f = folder.createFile(Utilities.newBlob(Utilities.base64Decode(req.image.b64), req.image.mime || 'image/jpeg', base + '_작품.jpg'));
        w.imgs.forEach(trashQuietly_);
        ws.getRange(row, WCOL.IMG + 1).setValue(f.getId());
        ws.getRange(row, WCOL.KIND + 1).setValue(req.artKind === 'pdf' ? 'PDF' : '사진');
      }
      if (req.audio && req.audio.b64) {
        const mime = req.audio.mime || 'audio/mpeg';
        const f = folder.createFile(Utilities.newBlob(Utilities.base64Decode(req.audio.b64), mime, base + '_낭독.' + (req.audio.ext || 'mp3')));
        trashQuietly_(w.audio);
        ws.getRange(row, WCOL.AUDIO + 1, 1, 2).setValues([[f.getId(), mime]]);
      } else if (req.removeAudio) {
        trashQuietly_(w.audio);
        ws.getRange(row, WCOL.AUDIO + 1, 1, 2).setValues([['', '']]);
      }
      // 고친 내용은 선생님이 다시 확인한 뒤 공개
      ws.getRange(row, WCOL.STATUS + 1, 1, 2).setValues([[STATUS.REVIEW, now_()]]);
      SpreadsheetApp.flush();
      return publicWork_(findWork_(b.id, st.no), st);
    } finally {
      lock.releaseLock();
    }
  },

  /* ───── 교사 ───── */
  teacherLogin: function (req) {
    const pw = String(req.pw || '').trim();
    if (!pw || pw !== String(readSettings_()[KEY.TEACHER_PW]).trim()) throw new Error('비밀번호가 맞지 않아요.');
    const token = Utilities.getUuid();
    CacheService.getScriptCache().put('t_' + token, '1', TOKEN_TTL);
    return { token: token };
  },

  teacherHome: function (req) {
    checkTeacher_(req.token);
    const s = readSettings_();
    const works = readWorks_();
    const students = readStudents_().sort(function (a, b) { return (Number(a.no) || 0) - (Number(b.no) || 0); });
    const list = readBooks_().sort(newestFirst_);
    const thumbs = thumbsOf_(list, req.have);
    return {
      settings: { className: s[KEY.CLASS] || '', code: s[KEY.CODE] || '' },
      books: list.map(function (b) {
        const ws = works.filter(function (w) { return w.book === b.id && hasWork_(w); });
        return {
          id: b.id, title: b.title, hasCover: !!b.cover, thumb: thumbs[b.id] || null,
          open: b.open, show: b.show, created: b.created, maxPages: b.maxPages,
          total: students.length,
          submitted: ws.length,
          review: ws.filter(function (w) { return w.status === STATUS.REVIEW; }).length,
          published: ws.filter(function (w) { return w.status === STATUS.PUBLIC; }).length
        };
      }),
      students: students.map(function (st) {
        return { no: st.no, name: st.name, pw: st.pw || defaultPw_(st.no), pwDefault: defaultPw_(st.no) };
      })
    };
  },

  teacherBook: function (req) {
    checkTeacher_(req.token);
    const b = findBook_(req.bookId);
    if (!b) throw new Error('문집을 찾을 수 없어요.');
    const works = readWorks_(b.id);
    const list = readStudents_().map(function (st) {
      const w = works.filter(function (x) { return x.no === st.no; })[0];
      const o = publicWork_(w, st);
      o.order = w ? w.order : 0;
      return o;
    }).sort(byOrder_);
    return { book: { id: b.id, title: b.title, hasCover: !!b.cover, open: b.open, show: b.show, created: b.created, maxPages: b.maxPages }, works: list };
  },

  teacherCreateBook: function (req) {
    checkTeacher_(req.token);
    const title = String(req.title || '').trim().slice(0, 60);
    if (!title) throw new Error('문집 제목을 써 주세요.');
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      const max = readBooks_().reduce(function (m, b) { return Math.max(m, Number(String(b.id).replace(/\D/g, '')) || 0); }, 0);
      const id = 'b' + (max + 1);
      const root = DriveApp.getFolderById(readSettings_()[KEY.FOLDER]);
      const folder = root.createFolder(id + ' ' + title);
      ensureBookHeader_(BCOL.PAGES);
      bookSheet_().appendRow([id, title, '', req.open === false ? OPEN.NO : OPEN.YES, req.show === false ? SHOW.NO : SHOW.YES, folder.getId(), today_(), '', String(clampPages_(req.maxPages))]);
      SpreadsheetApp.flush();
      if (req.cover && req.cover.b64) setCover_(findBook_(id), req.cover, req.thumb);
      return { id: id };
    } finally {
      lock.releaseLock();
    }
  },

  teacherUpdateBook: function (req) {
    checkTeacher_(req.token);
    const b = findBook_(req.bookId);
    if (!b) throw new Error('문집을 찾을 수 없어요.');
    const bs = bookSheet_();
    if (typeof req.title === 'string') {
      const t = req.title.trim().slice(0, 60);
      if (!t) throw new Error('문집 제목을 써 주세요.');
      bs.getRange(b.row, BCOL.TITLE + 1).setValue(t);
    }
    if (typeof req.open === 'boolean') bs.getRange(b.row, BCOL.OPEN + 1).setValue(req.open ? OPEN.YES : OPEN.NO);
    if (typeof req.show === 'boolean') bs.getRange(b.row, BCOL.SHOW + 1).setValue(req.show ? SHOW.YES : SHOW.NO);
    if (req.maxPages !== undefined) {
      ensureBookHeader_(BCOL.PAGES);
      bs.getRange(b.row, BCOL.PAGES + 1).setNumberFormat('@').setValue(String(clampPages_(req.maxPages)));
    }
    if (req.cover && req.cover.b64) setCover_(b, req.cover, req.thumb);
    else if (req.thumb && req.thumb.b64 && b.cover) setThumb_(b, req.thumb); // 예전 표지에 작은 그림만 채우기
    else if (req.removeCover) {
      trashQuietly_(b.cover);
      trashQuietly_(b.thumb);
      bs.getRange(b.row, BCOL.COVER + 1).setValue('');
      bs.getRange(b.row, BCOL.THUMB + 1).setValue('');
    }
    SpreadsheetApp.flush();
    return true;
  },

  teacherCover: function (req) {
    checkTeacher_(req.token);
    const b = findBook_(req.bookId);
    if (!b) throw new Error('문집을 찾을 수 없어요.');
    return coverOf_(b);
  },

  teacherFile: function (req) {
    checkTeacher_(req.token);
    const w = findWork_(req.bookId, req.no);
    if (!w) throw new Error('작품을 찾을 수 없어요.');
    return fileOf_(w, req.kind, req.page);
  },

  teacherSetStatus: function (req) {
    checkTeacher_(req.token);
    if ([STATUS.REVIEW, STATUS.PUBLIC, STATUS.HIDDEN].indexOf(req.status) < 0) throw new Error('상태 값이 올바르지 않아요.');
    const list = (Array.isArray(req.nos) ? req.nos : [req.no]).map(String);
    const ws = workSheet_();
    readWorks_(req.bookId).forEach(function (w) {
      if (list.indexOf(w.no) >= 0 && hasWork_(w)) ws.getRange(w.row, WCOL.STATUS + 1).setValue(req.status);
    });
    SpreadsheetApp.flush();
    return true;
  },

  teacherSetOrder: function (req) {
    checkTeacher_(req.token);
    const order = (req.nos || []).map(String);
    const ws = workSheet_();
    readWorks_(req.bookId).forEach(function (w) {
      const i = order.indexOf(w.no);
      ws.getRange(w.row, WCOL.ORDER + 1).setValue(i >= 0 ? String(i + 1) : '');
    });
    SpreadsheetApp.flush();
    return true;
  },

  teacherSaveSettings: function (req) {
    checkTeacher_(req.token);
    if (typeof req.className === 'string') writeSetting_(KEY.CLASS, req.className.trim().slice(0, 30));
    return true;
  },

  teacherNewCode: function (req) {
    checkTeacher_(req.token);
    const code = makeCode_(10);
    writeSetting_(KEY.CODE, code);
    return { code: code };
  },

  teacherSetPassword: function (req) {
    checkTeacher_(req.token);
    const st = findStudent_(req.no);
    if (!st) throw new Error('학생을 찾을 수 없어요.');
    const pw = String(req.pw || '').trim();
    if (!/^[0-9A-Za-z]{1,20}$/.test(pw)) throw new Error('비밀번호는 숫자·영문 1~20자로 정해 주세요.');
    studentSheet_().getRange(st.row, SCOL.PW + 1).setNumberFormat('@').setValue(pw);
    SpreadsheetApp.flush();
    return { pw: pw };
  }
};

/* ───────────────────────── 시트 읽기 ───────────────────────── */

function sheet_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error("'" + name + "' 시트가 없어요. setup을 먼저 실행하세요.");
  return sh;
}
function studentSheet_() { return sheet_(SHEET_STUDENTS); }
function bookSheet_() { return sheet_(SHEET_BOOKS); }
function workSheet_() { return sheet_(SHEET_WORKS); }

function rows_(sh, width) {
  const last = sh.getLastRow();
  return last < 2 ? [] : sh.getRange(2, 1, last - 1, width).getDisplayValues();
}

function readStudents_() {
  const out = [];
  rows_(studentSheet_(), 4).forEach(function (r, i) {
    const no = String(r[SCOL.NO]).trim(), name = String(r[SCOL.NAME]).trim();
    if (no && name) out.push({ row: i + 2, no: no, name: name, pw: String(r[SCOL.PW]).trim() });
  });
  return out;
}

function findStudent_(no) {
  return readStudents_().filter(function (x) { return x.no === String(no); })[0];
}

function readBooks_() {
  const out = [];
  rows_(bookSheet_(), B_HEADERS.length).forEach(function (r, i) {
    const id = String(r[BCOL.ID]).trim();
    if (!id) return;
    out.push({
      row: i + 2, id: id, title: String(r[BCOL.TITLE]).trim() || '우리 반 문집',
      cover: String(r[BCOL.COVER]).trim(),
      open: String(r[BCOL.OPEN]).trim() !== OPEN.NO,
      show: String(r[BCOL.SHOW]).trim() !== SHOW.NO,
      folder: String(r[BCOL.FOLDER]).trim(),
      created: String(r[BCOL.CREATED]).trim(),
      thumb: String(r[BCOL.THUMB] || '').trim(),
      maxPages: clampPages_(r[BCOL.PAGES])
    });
  });
  return out;
}

function findBook_(id) {
  return readBooks_().filter(function (b) { return b.id === String(id); })[0];
}

function visibleBook_(id) {
  const b = findBook_(id);
  if (!b || !b.show) throw new Error('볼 수 없는 문집이에요.');
  return b;
}

function openBook_(id) {
  const b = findBook_(id);
  if (!b || !b.open) throw new Error('지금은 이 문집에 제출할 수 없어요. 선생님께 여쭤보세요.');
  return b;
}

function readWorks_(bookId) {
  const out = [];
  rows_(workSheet_(), W_HEADERS.length).forEach(function (r, i) {
    const book = String(r[WCOL.BOOK]).trim(), no = String(r[WCOL.NO]).trim();
    if (!book || !no) return;
    if (bookId && book !== String(bookId)) return;
    out.push({
      row: i + 2, book: book, no: no, name: String(r[WCOL.NAME]).trim(),
      title: String(r[WCOL.TITLE]).trim(),
      img: String(r[WCOL.IMG]).trim(),
      imgs: String(r[WCOL.IMG]).split(',').map(function (x) { return x.trim(); }).filter(String),
      kind: String(r[WCOL.KIND] || '').trim(),
      audio: String(r[WCOL.AUDIO]).trim(),
      audioMime: String(r[WCOL.AUDIO_MIME]).trim(),
      status: String(r[WCOL.STATUS]).trim() || STATUS.NONE,
      updated: String(r[WCOL.UPDATED]).trim(),
      order: Number(r[WCOL.ORDER]) || 0
    });
  });
  return out;
}

function findWork_(bookId, no) {
  return readWorks_(bookId).filter(function (w) { return w.no === String(no); })[0];
}

function ensureWorkRow_(bookId, st) {
  const w = findWork_(bookId, st.no);
  if (w) return w.row;
  const ws = workSheet_();
  ws.appendRow([bookId, st.no, st.name, '', '', '', '', STATUS.NONE, '', '', '']);
  return ws.getLastRow();
}

/* ───────────────────────── 도우미 ───────────────────────── */

// 제목·작품·낭독 중 하나라도 있으면 작품으로 봄
function hasWork_(w) {
  return !!(w && (w.img || w.audio || w.title));
}

function isVisible_(w) {
  return w.status === STATUS.PUBLIC && hasWork_(w);
}

function byOrder_(a, b) {
  const ao = a.order || 9999, bo = b.order || 9999;
  if (ao !== bo) return ao - bo;
  return (Number(a.no) || 0) - (Number(b.no) || 0);
}

function newestFirst_(a, b) {
  return (Number(String(b.id).replace(/\D/g, '')) || 0) - (Number(String(a.id).replace(/\D/g, '')) || 0);
}

function publicWork_(w, st) {
  return {
    no: st.no,
    name: st.name,
    title: w ? w.title : '',
    hasImage: !!(w && w.img),
    pages: w ? w.imgs.length : 0,
    artKind: w ? w.kind : '',
    hasAudio: !!(w && w.audio),
    status: hasWork_(w) ? (w.status === STATUS.NONE ? STATUS.REVIEW : w.status) : STATUS.NONE,
    updated: w ? w.updated : ''
  };
}

function fileOf_(w, kind, page) {
  const id = kind === 'audio' ? w.audio : w.imgs[Number(page) || 0];
  if (!id) throw new Error(kind === 'audio' ? '낭독 음성이 없어요.' : '작품이 없어요.');
  const blob = DriveApp.getFileById(id).getBlob();
  return {
    b64: Utilities.base64Encode(blob.getBytes()),
    mime: (kind === 'audio' && w.audioMime) ? w.audioMime : blob.getContentType()
  };
}

function coverOf_(b) {
  if (!b.cover) throw new Error('표지 사진이 없어요.');
  const blob = DriveApp.getFileById(b.cover).getBlob();
  return { b64: Utilities.base64Encode(blob.getBytes()), mime: blob.getContentType() };
}

function bookFolder_(b) {
  if (b.folder) {
    try { return DriveApp.getFolderById(b.folder); } catch (e) { /* 폴더가 지워졌으면 새로 */ }
  }
  const f = DriveApp.getFolderById(readSettings_()[KEY.FOLDER]).createFolder(b.id + ' ' + b.title);
  bookSheet_().getRange(b.row, BCOL.FOLDER + 1).setValue(f.getId());
  return f;
}

function setCover_(b, cover, thumb) {
  const f = bookFolder_(b).createFile(Utilities.newBlob(Utilities.base64Decode(cover.b64), cover.mime || 'image/jpeg', '표지.jpg'));
  trashQuietly_(b.cover);
  bookSheet_().getRange(b.row, BCOL.COVER + 1).setValue(f.getId());
  b.cover = f.getId();
  if (thumb && thumb.b64) setThumb_(b, thumb);
  else {
    trashQuietly_(b.thumb);
    bookSheet_().getRange(b.row, BCOL.THUMB + 1).setValue('');
  }
}

/* 책장용 작은 표지 그림 (가로 400px 안팎) — 드라이브에 저장하고 캐시에도 넣어 둠 */
function setThumb_(b, thumb) {
  const bs = bookSheet_();
  ensureBookHeader_(BCOL.THUMB);
  const f = bookFolder_(b).createFile(Utilities.newBlob(Utilities.base64Decode(thumb.b64), 'image/jpeg', '표지_작은그림.jpg'));
  trashQuietly_(b.thumb);
  bs.getRange(b.row, BCOL.THUMB + 1).setNumberFormat('@').setValue(f.getId());
  b.thumb = f.getId();
  try { CacheService.getScriptCache().put('th_' + f.getId(), thumb.b64, 21600); } catch (e) { /* 너무 크면 캐시 생략 */ }
}

/* 여러 문집의 작은 표지 그림을 한 번에: { 문집ID: { key, b64 } }
   have: 브라우저가 이미 가진 그림 key 목록 → 그건 key만 보냄 */
function thumbsOf_(books, have) {
  const known = {};
  (Array.isArray(have) ? have : []).forEach(function (k) { known[String(k)] = true; });
  const withThumb = books.filter(function (b) { return b.cover && b.thumb; });
  const need = withThumb.filter(function (b) { return !known[b.thumb]; });
  const cache = CacheService.getScriptCache();
  const hit = need.length ? cache.getAll(need.map(function (b) { return 'th_' + b.thumb; })) : {};
  const out = {};
  withThumb.forEach(function (b) {
    if (known[b.thumb]) { out[b.id] = { key: b.thumb }; return; }
    let b64 = hit['th_' + b.thumb];
    if (!b64) {
      try {
        b64 = Utilities.base64Encode(DriveApp.getFileById(b.thumb).getBlob().getBytes());
        try { cache.put('th_' + b.thumb, b64, 21600); } catch (e) { /* 캐시 생략 */ }
      } catch (e) { return; }
    }
    out[b.id] = { key: b.thumb, b64: b64 };
  });
  return out;
}

function studentByToken_(token) {
  const no = token ? CacheService.getScriptCache().get('s_' + token) : null;
  if (!no) throw new Error('로그인이 끝났어요. 다시 로그인해 주세요.');
  const st = findStudent_(no);
  if (!st) throw new Error('학생 정보를 찾을 수 없어요.');
  return st;
}

function checkTeacher_(token) {
  if (!token || !CacheService.getScriptCache().get('t_' + token)) {
    throw new Error('로그인이 끝났어요. 다시 로그인해 주세요.');
  }
}

/* ───────────────────────── 빠른 응답용 캐시 ─────────────────────────
   책장·문집 정보를 만들어 캐시에 넣어 두고, 무언가 바뀌면(제출·공개·설정 등) 버전을 올려 새로 만듦.
   시트를 직접 고친 경우에는 최대 10분 뒤에 반영돼요. */
const WRITE_ACTIONS = ['studentSave', 'teacherCreateBook', 'teacherUpdateBook', 'teacherSetStatus',
  'teacherSetOrder', 'teacherSaveSettings', 'teacherNewCode'];
const SNAP_TTL = 600; // 10분

function bumpDataVersion_() {
  PropertiesService.getScriptProperties().setProperty('dataVer', String(Date.now()));
}

function cachedJson_(name, build) {
  const ver = PropertiesService.getScriptProperties().getProperty('dataVer') || '0';
  const key = name + '@' + ver;
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const v = build();
  try { cache.put(key, JSON.stringify(v), SNAP_TTL); } catch (e) { /* 너무 크면 캐시 생략 */ }
  return v;
}

// 책장 정보 (공유 코드 포함, 브라우저에는 코드를 보내지 않음)
function shelfSnap_() {
  return cachedJson_('shelf', function () {
    ensureSchema_();
    const s = readSettings_();
    const works = readWorks_();
    return {
      code: s[KEY.CODE] || '',
      className: s[KEY.CLASS] || '',
      books: readBooks_().filter(function (b) { return b.show; }).sort(newestFirst_).map(function (b) {
        return {
          id: b.id, title: b.title, hasCover: !!b.cover, thumbId: b.cover ? b.thumb : '',
          count: works.filter(function (w) { return w.book === b.id && isVisible_(w); }).length
        };
      })
    };
  });
}

// 문집 한 권 정보 (공개된 작품과 그 파일ID까지 — 파일ID는 서버 안에서만 씀)
function bookSnap_(id) {
  return cachedJson_('book_' + String(id), function () {
    ensureSchema_();
    const s = readSettings_();
    const b = findBook_(id);
    const base = { code: s[KEY.CODE] || '', className: s[KEY.CLASS] || '' };
    if (!b || !b.show) { base.hidden = true; return base; }
    base.id = b.id; base.title = b.title; base.hasCover = !!b.cover;
    base.coverId = b.cover; base.thumbId = b.cover ? b.thumb : '';
    base.works = readWorks_(b.id).filter(isVisible_).sort(byOrder_).map(function (w) {
      return { no: w.no, name: w.name, title: w.title, imgs: w.imgs, audio: w.audio, audioMime: w.audioMime };
    });
    return base;
  });
}

function checkCodeWith_(real, code) {
  if (!real || String(code || '').trim() !== String(real).trim()) {
    throw new Error('문집 링크가 올바르지 않아요. 선생님께 받은 링크를 다시 확인해 주세요.');
  }
}

function checkCode_(code) {
  const real = String(readSettings_()[KEY.CODE] || '').trim();
  if (!real || String(code || '').trim() !== real) throw new Error('문집 링크가 올바르지 않아요. 선생님께 받은 링크를 다시 확인해 주세요.');
}

function readSettings_() {
  const st = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SETTINGS);
  const map = {};
  if (!st || st.getLastRow() < 2) return map;
  st.getRange(2, 1, st.getLastRow() - 1, 2).getDisplayValues().forEach(function (r) {
    if (r[0]) map[String(r[0]).trim()] = String(r[1]).trim();
  });
  return map;
}

function writeSetting_(key, value, note) {
  const st = sheet_(SHEET_SETTINGS);
  const last = st.getLastRow();
  if (last >= 2) {
    const vals = st.getRange(2, 1, last - 1, 1).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0]).trim() === key) {
        st.getRange(i + 2, 2).setNumberFormat('@').setValue(value);
        return;
      }
    }
  }
  st.appendRow([key, value, note || '']);
}

function trashQuietly_(id) {
  if (!id) return;
  try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* 이미 없는 파일 */ }
}

function makeCode_(len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
  return s;
}

function defaultPw_(no) {
  return PW_PREFIX + pad2_(no);
}

function pad2_(n) {
  const s = String(n);
  return s.length < 2 ? '0' + s : s;
}

function now_() {
  return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
}

// 쪽 수: 비어 있으면 1(한 장), 1~MAX_PAGES_LIMIT
function clampPages_(v) {
  const n = Math.floor(Number(v) || 1);
  return Math.max(1, Math.min(MAX_PAGES_LIMIT, n));
}

// 예전에 만든 시트에 새 칸 머리글이 없으면 채움
function ensureBookHeader_(col) {
  const bs = bookSheet_();
  if (!String(bs.getRange(1, col + 1).getValue())) {
    bs.getRange(1, col + 1).setValue(B_HEADERS[col]).setFontWeight('bold').setBackground('#f3e8d2');
  }
}

function ensureWorkHeader_() {
  const ws = workSheet_();
  if (!String(ws.getRange(1, WCOL.KIND + 1).getValue())) {
    ws.getRange(1, WCOL.KIND + 1).setValue(W_HEADERS[WCOL.KIND]).setFontWeight('bold').setBackground('#f3e8d2');
  }
}

function today_() {
  return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
}
