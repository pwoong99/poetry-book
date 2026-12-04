/**
 * 우리 반 시집 — Google Apps Script 서버
 * 만든이: 푸르이든
 *
 * 구성
 *  - 스프레드시트 '학생' 시트 : 학생 계정 + 작품 정보(한 학생 = 한 줄)
 *  - 스프레드시트 '설정' 시트 : 시집 제목, 학급 이름, 공유 코드, 교사 비밀번호, 드라이브 폴더ID
 *  - 구글 드라이브 폴더       : 시화 이미지(JPG)·낭독 음성(MP3) 실제 파일 (비공개 유지)
 *
 * 처음 한 번: 편집기에서 setup 함수를 실행하세요.
 * 배포: 배포 → 새 배포 → 웹 앱 / 실행: 나 / 액세스: 모든 사용자
 */

const SHEET_STUDENTS = '학생';
const SHEET_SETTINGS = '설정';

const HEADERS = ['번호', '이름', '아이디', '비밀번호', '시 제목', '시화 파일ID', '낭독 파일ID', '음성 형식', '상태', '제출 시각', '순서'];
const COL = { NO: 0, NAME: 1, ID: 2, PW: 3, TITLE: 4, IMG: 5, AUDIO: 6, AUDIO_MIME: 7, STATUS: 8, UPDATED: 9, ORDER: 10 };

const STATUS = { NONE: '미제출', REVIEW: '검토중', PUBLIC: '공개', HIDDEN: '숨김' };

const KEY = {
  TITLE: '시집 제목',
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

  // 학생 시트
  let sh = ss.getSheetByName(SHEET_STUDENTS) || ss.insertSheet(SHEET_STUDENTS, 0);
  sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS])
    .setFontWeight('bold').setBackground('#f3e8d2');
  sh.setFrozenRows(1);
  // 아이디·비밀번호·파일ID·형식 열은 일반 텍스트 서식 (0으로 시작하는 값 보호)
  sh.getRange('C:D').setNumberFormat('@');
  sh.getRange('E:J').setNumberFormat('@');
  sh.setColumnWidth(5, 180);

  // 설정 시트
  let st = ss.getSheetByName(SHEET_SETTINGS) || ss.insertSheet(SHEET_SETTINGS);
  st.getRange('A:C').setNumberFormat('@');
  st.getRange(1, 1, 1, 3).setValues([['항목', '값', '설명']]).setFontWeight('bold').setBackground('#f3e8d2');
  st.setFrozenRows(1);

  const cur = readSettings_();
  const defaults = [
    [KEY.TITLE, cur[KEY.TITLE] || '', '시집 제목 (교사 화면에서도 바꿀 수 있어요)'],
    [KEY.CLASS, cur[KEY.CLASS] || '6학년 3반', '표지에 표시되는 학급 이름'],
    [KEY.CODE, cur[KEY.CODE] || makeCode_(10), '학부모 공유 링크 코드 (바꾸면 이전 링크는 막혀요)'],
    [KEY.TEACHER_PW, cur[KEY.TEACHER_PW] || String(Math.floor(100000 + Math.random() * 900000)), '교사 화면 비밀번호 (직접 바꿔도 돼요)'],
    [KEY.FOLDER, cur[KEY.FOLDER] || DriveApp.createFolder('우리 반 시집 파일').getId(), '시화·음성 파일이 저장되는 드라이브 폴더'],
  ];
  st.getRange(2, 1, defaults.length, 3).setValues(defaults);
  st.setColumnWidth(1, 140); st.setColumnWidth(2, 260); st.setColumnWidth(3, 320);

  const s = readSettings_();
  Logger.log('설정 완료!');
  Logger.log('교사 비밀번호: ' + s[KEY.TEACHER_PW]);
  Logger.log('공유 코드: ' + s[KEY.CODE]);
  Logger.log('이제 학생 시트에 번호·이름을 입력한 뒤 fillPasswords를 실행하세요.');
}

/**
 * 학생 비밀번호 채우기 (번호·이름을 입력한 뒤 실행)
 * 비밀번호 칸이 비어 있는 학생만 PW_PREFIX + 번호 두 자리로 채웁니다. (예: 6301)
 * 이미 적힌 비밀번호는 바꾸지 않아요.
 */
function fillPasswords() {
  const sh = studentSheet_();
  sh.getRange(1, COL.ID + 1).setValue('아이디(안 씀)');
  sh.getRange('D:D').setNumberFormat('@'); // 일반 텍스트 서식 다시 확인
  let count = 0;
  readStudents_().forEach(function (st) {
    if (!st.pw) {
      sh.getRange(st.row, COL.PW + 1).setNumberFormat('@').setValue(defaultPw_(st.no));
      count++;
    }
  });
  SpreadsheetApp.flush();
  Logger.log(count + '명의 비밀번호를 채웠어요. (예: 1번 → ' + defaultPw_(1) + ')');
}

/* ───────────────────────── 웹 요청 처리 ───────────────────────── */

function doGet() {
  return ContentService.createTextOutput('우리 반 시집 서버가 동작 중입니다.');
}

function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents || '{}');
    const fn = ACTIONS[req.action];
    if (!fn) throw new Error('알 수 없는 요청입니다.');
    out = { ok: true, data: fn(req) };
  } catch (err) {
    out = { ok: false, error: (err && err.message) ? err.message : String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

const ACTIONS = {
  /* 공개 시집 (학부모) */
  bookInfo: function (req) {
    checkCode_(req.code);
    const s = readSettings_();
    const pages = readStudents_()
      .filter(isVisible_)
      .sort(byOrder_)
      .map(function (st) {
        return { no: st.no, name: st.name, title: st.title, hasImage: !!st.img, hasAudio: !!st.audio };
      });
    return { title: s[KEY.TITLE] || '', className: s[KEY.CLASS] || '', pages: pages };
  },

  bookFile: function (req) {
    checkCode_(req.code);
    const st = findByNo_(req.no);
    if (!st || !isVisible_(st)) throw new Error('볼 수 없는 작품입니다.');
    return fileOf_(st, req.kind);
  },

  /* 학생 */
  // 로그인 화면에 보여 줄 번호·이름 목록
  studentRoster: function () {
    return readStudents_()
      .sort(function (a, b) { return (Number(a.no) || 0) - (Number(b.no) || 0); })
      .map(function (st) { return { no: st.no, name: st.name }; });
  },

  studentLogin: function (req) {
    const pw = String(req.pw || '').trim();
    const st = findByNo_(req.no);
    if (!st) throw new Error('학생을 찾을 수 없어요.');
    const real = st.pw || defaultPw_(st.no); // 비밀번호 칸이 비어 있으면 규칙대로
    if (!pw || pw !== real) throw new Error('비밀번호가 맞지 않아요.');
    const token = Utilities.getUuid();
    CacheService.getScriptCache().put('s_' + token, String(st.no), TOKEN_TTL);
    return { token: token, student: publicStudent_(st) };
  },

  // 학생이 스스로 비밀번호 바꾸기
  studentChangePassword: function (req) {
    const st = studentByToken_(req.token);
    const oldPw = String(req.oldPw || '').trim();
    const newPw = String(req.newPw || '').trim();
    if (oldPw !== (st.pw || defaultPw_(st.no))) throw new Error('지금 비밀번호가 맞지 않아요.');
    if (!/^[0-9A-Za-z]{4,20}$/.test(newPw)) throw new Error('새 비밀번호는 숫자·영문 4~20자로 정해 주세요.');
    // 0으로 시작하는 비밀번호도 그대로 남도록 일반 텍스트 서식으로 저장
    studentSheet_().getRange(st.row, COL.PW + 1).setNumberFormat('@').setValue(newPw);
    SpreadsheetApp.flush();
    return true;
  },

  studentMe: function (req) {
    return publicStudent_(studentByToken_(req.token));
  },

  studentFile: function (req) {
    return fileOf_(studentByToken_(req.token), req.kind);
  },

  studentSave: function (req) {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      const st = studentByToken_(req.token);
      const folder = DriveApp.getFolderById(readSettings_()[KEY.FOLDER]);
      const sh = studentSheet_();
      const row = st.row;
      const base = pad2_(st.no) + '_' + st.name;

      if (typeof req.title === 'string') {
        sh.getRange(row, COL.TITLE + 1).setValue(req.title.trim().slice(0, 60));
      }
      if (req.image && req.image.b64) {
        const blob = Utilities.newBlob(Utilities.base64Decode(req.image.b64), req.image.mime || 'image/jpeg', base + '_시화.jpg');
        const f = folder.createFile(blob);
        trashQuietly_(st.img);
        sh.getRange(row, COL.IMG + 1).setValue(f.getId());
      }
      if (req.audio && req.audio.b64) {
        const mime = req.audio.mime || 'audio/mpeg';
        const ext = req.audio.ext || 'mp3';
        const blob = Utilities.newBlob(Utilities.base64Decode(req.audio.b64), mime, base + '_낭독.' + ext);
        const f = folder.createFile(blob);
        trashQuietly_(st.audio);
        sh.getRange(row, COL.AUDIO + 1).setValue(f.getId());
        sh.getRange(row, COL.AUDIO_MIME + 1).setValue(mime);
      }
      if (req.removeAudio) {
        trashQuietly_(st.audio);
        sh.getRange(row, COL.AUDIO + 1, 1, 2).setValues([['', '']]);
      }
      // 고친 내용은 선생님이 다시 확인한 뒤 공개
      sh.getRange(row, COL.STATUS + 1).setValue(STATUS.REVIEW);
      sh.getRange(row, COL.UPDATED + 1).setValue(now_());
      SpreadsheetApp.flush();
      return publicStudent_(findByNo_(st.no));
    } finally {
      lock.releaseLock();
    }
  },

  /* 교사 */
  teacherLogin: function (req) {
    const pw = String(req.pw || '').trim();
    if (!pw || pw !== String(readSettings_()[KEY.TEACHER_PW]).trim()) throw new Error('비밀번호가 맞지 않아요.');
    const token = Utilities.getUuid();
    CacheService.getScriptCache().put('t_' + token, '1', TOKEN_TTL);
    return { token: token };
  },

  teacherList: function (req) {
    checkTeacher_(req.token);
    const s = readSettings_();
    return {
      settings: { title: s[KEY.TITLE] || '', className: s[KEY.CLASS] || '', code: s[KEY.CODE] || '' },
      students: readStudents_().sort(byOrder_).map(function (st) {
        const o = publicStudent_(st);
        o.pw = st.pw || defaultPw_(st.no); // 교사 화면에서만 보내는 비밀번호
        o.pwDefault = defaultPw_(st.no);
        return o;
      })
    };
  },

  teacherSetPassword: function (req) {
    checkTeacher_(req.token);
    const st = findByNo_(req.no);
    if (!st) throw new Error('학생을 찾을 수 없어요.');
    const pw = String(req.pw || '').trim();
    if (!/^[0-9A-Za-z]{1,20}$/.test(pw)) throw new Error('비밀번호는 숫자·영문 1~20자로 정해 주세요.');
    // 0으로 시작하는 비밀번호도 그대로 남도록 일반 텍스트 서식으로 저장
    studentSheet_().getRange(st.row, COL.PW + 1).setNumberFormat('@').setValue(pw);
    SpreadsheetApp.flush();
    return { pw: pw };
  },

  teacherFile: function (req) {
    checkTeacher_(req.token);
    const st = findByNo_(req.no);
    if (!st) throw new Error('학생을 찾을 수 없어요.');
    return fileOf_(st, req.kind);
  },

  teacherSetStatus: function (req) {
    checkTeacher_(req.token);
    const allowed = [STATUS.REVIEW, STATUS.PUBLIC, STATUS.HIDDEN];
    const list = Array.isArray(req.nos) ? req.nos : [req.no];
    if (allowed.indexOf(req.status) < 0) throw new Error('상태 값이 올바르지 않아요.');
    const sh = studentSheet_();
    readStudents_().forEach(function (st) {
      if (list.map(String).indexOf(String(st.no)) >= 0 && hasWork_(st)) {
        sh.getRange(st.row, COL.STATUS + 1).setValue(req.status);
      }
    });
    SpreadsheetApp.flush();
    return true;
  },

  teacherSetOrder: function (req) {
    checkTeacher_(req.token);
    const order = (req.nos || []).map(String);
    const sh = studentSheet_();
    readStudents_().forEach(function (st) {
      const i = order.indexOf(String(st.no));
      sh.getRange(st.row, COL.ORDER + 1).setValue(i >= 0 ? i + 1 : '');
    });
    SpreadsheetApp.flush();
    return true;
  },

  teacherSaveSettings: function (req) {
    checkTeacher_(req.token);
    if (typeof req.title === 'string') writeSetting_(KEY.TITLE, req.title.trim().slice(0, 60));
    if (typeof req.className === 'string') writeSetting_(KEY.CLASS, req.className.trim().slice(0, 30));
    return true;
  },

  teacherNewCode: function (req) {
    checkTeacher_(req.token);
    const code = makeCode_(10);
    writeSetting_(KEY.CODE, code);
    return { code: code };
  }
};

/* ───────────────────────── 도우미 ───────────────────────── */

function studentSheet_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_STUDENTS);
  if (!sh) throw new Error('학생 시트가 없어요. setup을 먼저 실행하세요.');
  return sh;
}

function readStudents_() {
  const sh = studentSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, HEADERS.length).getDisplayValues();
  const out = [];
  vals.forEach(function (r, i) {
    const no = String(r[COL.NO]).trim();
    const name = String(r[COL.NAME]).trim();
    if (!no || !name) return;
    out.push({
      row: i + 2,
      no: no,
      name: name,
      id: String(r[COL.ID]).trim(),
      pw: String(r[COL.PW]).trim(),
      title: String(r[COL.TITLE]).trim(),
      img: String(r[COL.IMG]).trim(),
      audio: String(r[COL.AUDIO]).trim(),
      audioMime: String(r[COL.AUDIO_MIME]).trim(),
      status: String(r[COL.STATUS]).trim() || STATUS.NONE,
      updated: String(r[COL.UPDATED]).trim(),
      order: Number(r[COL.ORDER]) || 0
    });
  });
  return out;
}

function findByNo_(no) {
  return readStudents_().filter(function (x) { return String(x.no) === String(no); })[0];
}

// 제목·시화·낭독 중 하나라도 있으면 작품으로 봄
function hasWork_(st) {
  return !!(st.img || st.audio || st.title);
}

function isVisible_(st) {
  return st.status === STATUS.PUBLIC && hasWork_(st);
}

function byOrder_(a, b) {
  const ao = a.order || 9999, bo = b.order || 9999;
  if (ao !== bo) return ao - bo;
  return (Number(a.no) || 0) - (Number(b.no) || 0);
}

function publicStudent_(st) {
  return {
    no: st.no,
    name: st.name,
    title: st.title,
    hasImage: !!st.img,
    hasAudio: !!st.audio,
    status: hasWork_(st) ? (st.status === STATUS.NONE ? STATUS.REVIEW : st.status) : STATUS.NONE,
    updated: st.updated
  };
}

function fileOf_(st, kind) {
  const id = kind === 'audio' ? st.audio : st.img;
  if (!id) throw new Error(kind === 'audio' ? '낭독 음성이 없어요.' : '시화가 없어요.');
  const blob = DriveApp.getFileById(id).getBlob();
  return {
    b64: Utilities.base64Encode(blob.getBytes()),
    mime: (kind === 'audio' && st.audioMime) ? st.audioMime : blob.getContentType()
  };
}

function studentByToken_(token) {
  const no = token ? CacheService.getScriptCache().get('s_' + token) : null;
  if (!no) throw new Error('로그인이 끝났어요. 다시 로그인해 주세요.');
  const st = findByNo_(no);
  if (!st) throw new Error('학생 정보를 찾을 수 없어요.');
  return st;
}

function checkTeacher_(token) {
  if (!token || !CacheService.getScriptCache().get('t_' + token)) {
    throw new Error('로그인이 끝났어요. 다시 로그인해 주세요.');
  }
}

function checkCode_(code) {
  const real = String(readSettings_()[KEY.CODE] || '').trim();
  if (!real || String(code || '').trim() !== real) throw new Error('시집 링크가 올바르지 않아요. 선생님께 받은 링크를 다시 확인해 주세요.');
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

function writeSetting_(key, value) {
  const st = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SETTINGS);
  const vals = st.getRange(2, 1, Math.max(st.getLastRow() - 1, 1), 1).getValues();
  for (let i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === key) {
      st.getRange(i + 2, 2).setNumberFormat('@').setValue(value);
      return;
    }
  }
  st.appendRow([key, value, '']);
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
