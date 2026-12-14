/**
 * backend.test.js — ทดสอบ Backend ทั้งระบบบน Apps Script simulator
 * รัน: node tests/backend.test.js
 * ผลการทดสอบถูกเขียนลง tests/results/backend-results.md
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { createGasEnv } = require('./gas-mock');
const vm = require('vm');
const { decode: decodeQR } = require('./qr-decode');

/** โหลดตัวสร้าง QR Code จากหน้า Admin (src หรือชุด 3 ไฟล์ตาม GAS_SRC) */
function loadQR() {
  const file = process.env.GAS_SRC === 'dist' ? path.join(__dirname, '..', 'dist', 'Admin.html') : path.join(__dirname, '..', 'src', 'AdminScript.html');
  const html = fs.readFileSync(file, 'utf8');
  const a = html.indexOf('/* QR-BEGIN'), b = html.indexOf('/* QR-END */');
  assert.ok(a >= 0 && b > a, 'QR module not found in ' + file);
  const ctx = { window: {}, TextEncoder };
  vm.createContext(ctx);
  vm.runInContext(html.slice(a, b), ctx);
  return ctx.window.WshQR;
}

const SCHOOL = { lat: 18.7883, lng: 98.9853 };
const INSIDE = { lat: SCHOOL.lat + 0.0004, lng: SCHOOL.lng, accuracy: 12 };      // ~45 m
const OUTSIDE = { lat: SCHOOL.lat + 0.0025, lng: SCHOOL.lng, accuracy: 10 };     // ~278 m
const ADMIN_PW = 'Adm1nStrong2026';
const ADMIN_PW2 = 'Adm1nChanged2026';

const tests = [];
function test(id, name, fn) { tests.push({ id, name, fn }); }

/* ------------------------------------------------------------------ helpers */
function newSystem(opts = {}) {
  const env = createGasEnv({ printErrors: !!process.env.DEBUG });
  const ss = env.SpreadsheetApp.create('DB');
  env.state.activeSpreadsheetId = ss.getId();
  env.state.props.PBKDF2_ITERATIONS = '20000';
  env.clock.setBkk(opts.now || '2026-11-09 07:00:00'); // จันทร์
  env.call('SetupSystem');
  // ข้ามวันในการทดสอบ Session จะหมดอายุจริง (CacheService เก็บได้สูงสุด 6 ชม.)
  // → สถานการณ์หลายวันจะเข้าสู่ระบบใหม่อัตโนมัติด้วยข้อมูลบัญชีเดิม
  const creds = {}, alias = {};
  const resolve = (tk) => { while (typeof tk === 'string' && alias[tk]) tk = alias[tk]; return tk; };
  const sys = {
    env,
    creds,
    api: (token, action, params) => {
      const cur = resolve(token);
      let r = env.call('api', cur, action, params || {});
      if (action === 'auth.logout' && r.ok) delete creds[cur];
      if (!opts.realSessions && r.code === 'AUTH' && creds[cur] && action !== 'auth.logout') {
        const l = env.call('login', creds[cur].u, creds[cur].p, { ua: 'test-relogin' });
        if (l.ok) {
          alias[cur] = l.data.token; creds[l.data.token] = creds[cur];
          r = env.call('api', l.data.token, action, params || {});
        }
      }
      return r;
    },
    login: (u, p) => {
      const r = env.call('login', u, p, { ua: 'test' });
      if (r.ok) creds[r.data.token] = { u, p };
      return r;
    },
    register: (f) => env.call('register', f),
    at: (s) => env.clock.setBkk(s)
  };
  if (opts.noAdmin) return sys;
  Object.assign(env.state.props, {
    BOOTSTRAP_ADMIN_USERNAME: 'admin.saohin', BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PW,
    BOOTSTRAP_ADMIN_FULLNAME: 'นายผู้ดูแล ระบบโรงเรียน', BOOTSTRAP_ADMIN_STAFFCODE: 'ADM001'
  });
  env.call('CreateFirstAdmin');
  let r = sys.login('admin.saohin', ADMIN_PW);
  assert.ok(r.ok, JSON.stringify(r));
  r = sys.api(r.data.token, 'auth.changePassword', { currentPassword: ADMIN_PW, newPassword: ADMIN_PW2, confirmPassword: ADMIN_PW2 });
  assert.ok(r.ok, JSON.stringify(r));
  sys.admin = r.data.token;
  creds[sys.admin] = { u: 'admin.saohin', p: ADMIN_PW2 };
  if (!opts.noGeo) {
    const s = sys.api(sys.admin, 'settings.save', { values: { SCHOOL_LAT: String(SCHOOL.lat), SCHOOL_LNG: String(SCHOOL.lng), SETTINGS_CONFIRMED: true } });
    assert.ok(s.ok, JSON.stringify(s));
  }
  if (!opts.realSessions) {
    // การทดสอบแบบสถานการณ์หลายวัน: ขยายอายุ Session (การหมดอายุจริงทดสอบใน L04)
    ok(sys.api(sys.admin, 'settings.save', { values: { SESSION_TIMEOUT_MIN: '360' } }));
    env.context.AUTH_.MAX_SESSION_HOURS = 24 * 400;
  }
  return sys;
}

function regForm(n, extra) {
  return Object.assign({
    fullName: 'นางสาวครู ทดสอบที่' + ['หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก'][n - 1],
    staffCode: 'T00' + n, position: 'ครู', username: 'teacher' + n,
    password: 'Teach3rPass' + n, confirmPassword: 'Teach3rPass' + n, acceptPrivacy: true
  }, extra || {});
}

/** สมัคร + อนุมัติ + เข้าสู่ระบบ → token */
function addTeacher(sys, n, role) {
  let r = sys.register(regForm(n));
  assert.ok(r.ok, JSON.stringify(r));
  const id = r.data.reference;
  r = sys.api(sys.admin, 'emp.approve', { employeeId: id, role: role || 'USER' });
  assert.ok(r.ok, JSON.stringify(r));
  r = sys.login('teacher' + n, 'Teach3rPass' + n);
  assert.ok(r.ok, JSON.stringify(r));
  return { token: r.data.token, id, username: 'teacher' + n };
}

function sheet(sys, name) { return sys.env.SpreadsheetApp.openById(sys.env.state.props.SPREADSHEET_ID).getSheetByName(name); }
function records(sys, name) { return sheet(sys, name)._records(); }
function expectErr(r, code) {
  assert.strictEqual(r.ok, false, 'expected error ' + code + ' got ' + JSON.stringify(r).slice(0, 300));
  if (code) assert.strictEqual(r.code, code, 'expected code ' + code + ' got ' + r.code + ': ' + r.error);
  return r;
}
function ok(r) { assert.strictEqual(r.ok, true, JSON.stringify(r).slice(0, 400)); return r.data; }

/* ================================================================== SETUP */
test('S01', 'SetupSystem สร้างชีตครบ 11 ชีตพร้อม Header, ค่าตั้งต้น, Pepper, โฟลเดอร์ Drive, Trigger', () => {
  const sys = newSystem({ noAdmin: true });
  const ss = sys.env.SpreadsheetApp.openById(sys.env.state.props.SPREADSHEET_ID);
  const names = ss.getSheets().map(s => s.getName()).filter(n => n !== 'เริ่มต้นใช้งาน').sort();
  assert.deepStrictEqual(names, ['AttendanceLogs', 'AuditLogs', 'CorrectionRequests', 'DailySummary', 'Employees', 'LeaveRequests', 'Sessions', 'Settings', 'SignOffs', 'Signatures', 'WorkCalendar'].sort());
  const emp = sheet(sys, 'Employees').getRange(1, 1, 1, 19).getValues()[0];
  assert.strictEqual(emp[0], 'EmployeeID');
  assert.ok(emp.includes('PasswordHash') && emp.includes('SessionVersion'));
  const settings = records(sys, 'Settings');
  assert.strictEqual(settings.find(s => s.Key === 'GEOFENCE_RADIUS_M').Value, '150');
  assert.strictEqual(settings.find(s => s.Key === 'MAX_GPS_ACCURACY_M').Value, '50');
  assert.ok(/^[a-f0-9]{64}$/.test(sys.env.state.props.PASSWORD_PEPPER));
  assert.ok(sys.env.state.props.ATTACHMENT_FOLDER_ID && sys.env.state.props.EXPORT_FOLDER_ID);
  assert.strictEqual(sys.env.state.triggers.filter(t => t.fn === 'DailyMaintenance').length, 1);
  // ยังไม่มีผู้ดูแลระบบ → มีรหัสติดตั้งในชีต "เริ่มต้นใช้งาน" (เห็นเฉพาะเจ้าของไฟล์)
  const code = sys.env.state.props.SETUP_CODE;
  assert.ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code), code);
  assert.ok(JSON.stringify(sheet(sys, 'เริ่มต้นใช้งาน').rows).includes(code));
});

test('S02', 'เรียก SetupSystem ซ้ำ: ไม่สร้างชีตซ้ำ ไม่ลบข้อมูลเดิม ไม่เปลี่ยน Pepper', () => {
  const sys = newSystem();
  const pepper = sys.env.state.props.PASSWORD_PEPPER;
  const before = records(sys, 'Employees').length;
  const settingsBefore = records(sys, 'Settings').length;
  sys.env.call('SetupSystem');
  sys.env.call('SetupSystem');
  assert.strictEqual(records(sys, 'Employees').length, before);
  assert.strictEqual(records(sys, 'Settings').length, settingsBefore);
  assert.strictEqual(sys.env.state.props.PASSWORD_PEPPER, pepper);
  assert.strictEqual(sys.env.state.triggers.length, 1);
  assert.ok(ok(sys.login('admin.saohin', ADMIN_PW2)).token);
});

test('S03', 'SetupSystem เพิ่มคอลัมน์ที่ขาด (อัปเกรด) โดยคงข้อมูลเดิม', () => {
  const sys = newSystem();
  const sh = sheet(sys, 'WorkCalendar');
  // จำลองชีตรุ่นเก่า: ลบคอลัมน์ CreatedAt (คอลัมน์สุดท้าย)
  sh.rows.forEach(r => { r.length = 4; });
  sh.write(2, 1, "'2026-12-25"); sh.write(2, 2, "'SPECIAL_HOLIDAY"); sh.write(2, 3, "'ทดสอบ"); sh.write(2, 4, "'x");
  const log = sys.env.call('SetupSystem');
  assert.ok(/WorkCalendar \(เพิ่มคอลัมน์: CreatedAt\)/.test(log), log);
  const rec = records(sys, 'WorkCalendar');
  assert.strictEqual(rec[0].Date, '2026-12-25');
  assert.strictEqual(rec[0].Title, 'ทดสอบ');
});

test('S04', 'ฟังก์ชันผู้พัฒนา (SetupSystem/CreateFirstAdmin/EmergencyResetAdmin/Benchmark) เรียกจากเว็บไม่ได้', () => {
  const sys = newSystem({ noAdmin: true });
  sys.env.state.activeEmail = ''; // ผู้ใช้ทั่วไปเปิดเว็บแอป (Execute as: Me)
  for (const fn of ['SetupSystem', 'CreateFirstAdmin', 'EmergencyResetAdmin', 'BenchmarkPasswordHashing']) {
    assert.throws(() => sys.env.call(fn), /Apps Script Editor/, fn);
  }
  sys.env.state.activeEmail = 'someone.else@example.com';
  assert.throws(() => sys.env.call('SetupSystem'), /Apps Script Editor/);
});

/* ================================================================== CRYPTO */
test('C01', 'PBKDF2-HMAC-SHA256 (JavaScript) ตรงกับ Node.js crypto ทุกกรณี', () => {
  const sys = newSystem({ noAdmin: true });
  const c = sys.env.context;
  for (const [pw, saltLen, it] of [['password', 16, 1], ['password', 16, 2], ['รหัสผ่านภาษาไทย123', 16, 1000], ['x'.repeat(100), 32, 777]]) {
    const pwb = [...Buffer.from(pw, 'utf8')], salt = [...crypto.randomBytes(saltLen)];
    const mine = Buffer.from(c.pbkdf2Sha256_(pwb, salt, it)).toString('hex');
    const ref = crypto.pbkdf2Sync(Buffer.from(pwb), Buffer.from(salt), it, 32, 'sha256').toString('hex');
    assert.strictEqual(mine, ref, `pw=${pw} it=${it}`);
  }
  // RFC 7914 §11 test vector: PBKDF2-HMAC-SHA256("passwd","salt",1,64) first 32 bytes
  const v = Buffer.from(c.pbkdf2Sha256_([...Buffer.from('passwd')], [...Buffer.from('salt')], 1)).toString('hex');
  assert.strictEqual(v, '55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc');
});

test('C02', 'รหัสผ่านเก็บเป็น Hash+Salt ไม่มีรหัสผ่านจริงในฐานข้อมูล/Audit/Sessions', () => {
  const sys = newSystem();
  addTeacher(sys, 1);
  const dump = JSON.stringify([...sys.env.state.spreadsheets.values()].map(s => s.sheets.map(x => x.rows)));
  for (const pw of [ADMIN_PW, ADMIN_PW2, 'Teach3rPass1']) assert.ok(!dump.includes(pw), 'plaintext found: ' + pw);
  const hashes = records(sys, 'Employees').map(e => e.PasswordHash);
  hashes.forEach(h => assert.ok(/^pbkdf2_sha256\$20000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(h), h));
  assert.notStrictEqual(hashes[0].split('$')[2], hashes[1].split('$')[2], 'salt must differ');
  assert.ok(!('BOOTSTRAP_ADMIN_PASSWORD' in sys.env.state.props), 'bootstrap password must be deleted');
});

test('C03', 'Pepper เป็นส่วนหนึ่งของ Hash: ถ้าไม่มี Pepper ที่ถูกต้อง Hash ใช้ตรวจรหัสผ่านไม่ได้', () => {
  const sys = newSystem();
  const c = sys.env.context;
  const h = c.hashPassword_('Secret123abc');
  assert.ok(c.verifyPassword_('Secret123abc', h).ok);
  assert.ok(!c.verifyPassword_('Secret123abd', h).ok);
  sys.env.state.props.PASSWORD_PEPPER = 'f'.repeat(64);
  c.resetMemo_();
  assert.ok(!c.verifyPassword_('Secret123abc', h).ok);
});

test('C04', 'รหัสผ่านชั่วคราวสุ่มใหม่ทุกครั้ง ยาว 12 ตัว มีตัวพิมพ์ใหญ่/เล็ก/ตัวเลข', () => {
  const sys = newSystem({ noAdmin: true });
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const p = sys.env.context.generateTempPassword_(12);
    assert.ok(p.length === 12 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /[2-9]/.test(p), p);
    assert.strictEqual(sys.env.context.passwordPolicyError_(p, 'user'), '');
    seen.add(p);
  }
  assert.strictEqual(seen.size, 200);
});

/* ================================================================== BOOTSTRAP */
test('B01', 'CreateFirstAdmin: ต้องตั้ง Script Properties, สร้าง ADMIN + บังคับเปลี่ยนรหัสผ่าน, รันซ้ำไม่ได้', () => {
  const sys = newSystem({ noAdmin: true });
  assert.throws(() => sys.env.call('CreateFirstAdmin'), /BOOTSTRAP_ADMIN_USERNAME/);
  Object.assign(sys.env.state.props, { BOOTSTRAP_ADMIN_USERNAME: 'boss', BOOTSTRAP_ADMIN_PASSWORD: 'weak', BOOTSTRAP_ADMIN_FULLNAME: 'นายหัวหน้า ทดสอบ', BOOTSTRAP_ADMIN_STAFFCODE: 'A1' });
  assert.throws(() => sys.env.call('CreateFirstAdmin'), /ไม่ถูกต้อง/);
  sys.env.state.props.BOOTSTRAP_ADMIN_PASSWORD = 'Chief2026Strong';
  sys.env.call('CreateFirstAdmin');
  const e = records(sys, 'Employees')[0];
  assert.strictEqual(e.Role, 'ADMIN'); assert.strictEqual(e.Status, 'ACTIVE'); assert.strictEqual(e.MustChangePassword, true);
  assert.ok(!('BOOTSTRAP_ADMIN_PASSWORD' in sys.env.state.props));
  assert.ok(!('SETUP_CODE' in sys.env.state.props) && !sheet(sys, 'เริ่มต้นใช้งาน'), 'setup code must be removed');
  sys.env.state.props.BOOTSTRAP_ADMIN_PASSWORD = 'Chief2026Strong';
  assert.throws(() => sys.env.call('CreateFirstAdmin'), /มีผู้ดูแลระบบที่ใช้งานอยู่แล้ว/);
});

test('B02', 'Admin เข้าสู่ระบบครั้งแรก: ถูกบังคับเปลี่ยนรหัสผ่านก่อนใช้งานฟังก์ชันอื่น', () => {
  const sys = newSystem({ noAdmin: true });
  Object.assign(sys.env.state.props, { BOOTSTRAP_ADMIN_USERNAME: 'boss', BOOTSTRAP_ADMIN_PASSWORD: 'Chief2026Strong', BOOTSTRAP_ADMIN_FULLNAME: 'นายหัวหน้า ทดสอบ', BOOTSTRAP_ADMIN_STAFFCODE: 'A1' });
  sys.env.call('CreateFirstAdmin');
  const d = ok(sys.login('boss', 'Chief2026Strong'));
  assert.strictEqual(d.mustChangePassword, true);
  expectErr(sys.api(d.token, 'emp.list', {}), 'MUST_CHANGE_PASSWORD');
  expectErr(sys.api(d.token, 'me.dashboard', {}), 'MUST_CHANGE_PASSWORD');
  ok(sys.api(d.token, 'auth.session', {}));
  expectErr(sys.api(d.token, 'auth.changePassword', { currentPassword: 'Chief2026Strong', newPassword: 'Chief2026Strong', confirmPassword: 'Chief2026Strong' }), 'VALIDATION');
  const c = ok(sys.api(d.token, 'auth.changePassword', { currentPassword: 'Chief2026Strong', newPassword: 'NewChief2026x', confirmPassword: 'NewChief2026x' }));
  expectErr(sys.api(d.token, 'auth.session', {}), 'AUTH'); // token เดิมใช้ไม่ได้
  assert.ok(Array.isArray(ok(sys.api(c.token, 'emp.list', {}))));
});

test('B03', 'EmergencyResetAdmin กู้คืนสิทธิ์ผู้ดูแลระบบจาก Editor ได้', () => {
  const sys = newSystem();
  Object.assign(sys.env.state.props, { BOOTSTRAP_ADMIN_USERNAME: 'admin.saohin', BOOTSTRAP_ADMIN_PASSWORD: 'Recover2026ok' });
  sys.env.call('EmergencyResetAdmin');
  expectErr(sys.api(sys.admin, 'emp.list', {}), 'AUTH');
  const d = ok(sys.login('admin.saohin', 'Recover2026ok'));
  assert.strictEqual(d.mustChangePassword, true);
  assert.ok(!('BOOTSTRAP_ADMIN_PASSWORD' in sys.env.state.props));
});

/* ================================================================== REGISTRATION */
test('R01', 'สมัครสมาชิก: ตรวจสอบข้อมูลไม่ถูกต้องทุกกรณี', () => {
  const sys = newSystem();
  const cases = [
    [{ password: 'short1', confirmPassword: 'short1' }, 'password'],
    [{ password: 'abcdefghij', confirmPassword: 'abcdefghij' }, 'password'],
    [{ password: '12345678', confirmPassword: '12345678' }, 'password'],
    [{ password: 'Password123', confirmPassword: 'Password123' }, 'password'],
    [{ password: 'teacher1Abc', confirmPassword: 'teacher1Abc' }, 'password'],
    [{ confirmPassword: 'Different99' }, 'confirmPassword'],
    [{ username: 'ab' }, 'username'],
    [{ username: '1abc' }, 'username'],
    [{ username: 'ครูไทย' }, 'username'],
    [{ fullName: 'สมชาย' }, 'fullName'],
    [{ fullName: '=HYPERLINK("x") ทดสอบ' }, 'fullName'],
    [{ staffCode: 'รหัส' }, 'staffCode'],
    [{ position: 'ภารโรง' }, 'position'],
    [{ acceptPrivacy: false }, 'acceptPrivacy']
  ];
  cases.forEach(([patch, field]) => {
    const r = expectErr(sys.register(regForm(1, patch)), 'VALIDATION');
    assert.strictEqual(r.data && r.data.field, field, JSON.stringify(patch) + ' → ' + r.error);
  });
  assert.strictEqual(records(sys, 'Employees').length, 1);
});

test('R02', 'สมัครสำเร็จ → PENDING; Username/รหัสบุคลากรซ้ำ (ไม่สนตัวพิมพ์) ถูกปฏิเสธ; รหัส 00123 ไม่ถูกแปลงเป็นตัวเลข', () => {
  const sys = newSystem();
  const d = ok(sys.register(regForm(1, { staffCode: '00123' })));
  assert.ok(/รอการอนุมัติ/.test(d.message));
  const e = records(sys, 'Employees').find(x => x.Username === 'teacher1');
  assert.strictEqual(e.Status, 'PENDING'); assert.strictEqual(e.Role, 'USER'); assert.strictEqual(e.StaffCode, '00123');
  expectErr(sys.register(regForm(2, { username: 'TEACHER1' })), 'DUPLICATE');
  expectErr(sys.register(regForm(2, { staffCode: '00123' })), 'DUPLICATE');
  ok(sys.register(regForm(2)));
});

test('R03', 'บัญชีรออนุมัติ/ไม่อนุมัติ เข้าสู่ระบบไม่ได้และได้รับข้อความชัดเจน', () => {
  const sys = newSystem();
  const id = ok(sys.register(regForm(1))).reference;
  expectErr(sys.login('teacher1', 'Teach3rPass1'), 'PENDING');
  ok(sys.api(sys.admin, 'emp.reject', { employeeId: id, note: 'ข้อมูลไม่ถูกต้อง' }));
  expectErr(sys.login('teacher1', 'Teach3rPass1'), 'REJECTED');
});

test('R04', 'ปิดรับสมัครสมาชิกจากหน้าตั้งค่าได้', () => {
  const sys = newSystem();
  ok(sys.api(sys.admin, 'settings.save', { values: { ALLOW_REGISTRATION: false } }));
  expectErr(sys.register(regForm(1)), 'CLOSED');
  assert.strictEqual(ok(sys.env.call('getPublicConfig')).allowRegistration, false);
});

/* ================================================================== LOGIN / SESSION */
test('R05', 'รหัสประจำตัวบุคลากรกำหนดให้อัตโนมัติ: สมัครโดยไม่กรอกรหัส → T001, T002, … (ต่อจากเลขที่มากที่สุด), ผู้ดูแลเพิ่มทีละคน/หลายคนเว้นว่างได้', () => {
  const sys = newSystem({ noAdmin: true });
  const reg = (n, extra) => ok(sys.register(Object.assign(regForm(n), { staffCode: '' }, extra || {})));
  const a = reg(1), b = reg(2);
  assert.strictEqual(a.staffCode, 'T001'); assert.strictEqual(b.staffCode, 'T002');
  const c = reg(3, { staffCode: undefined });
  assert.strictEqual(c.staffCode, 'T003');
  ok(sys.register(regForm(4, { staffCode: 'T010' }))); // กรอกเองได้ (ไม่บังคับ)
  assert.strictEqual(reg(5).staffCode, 'T011');
  ok(sys.register(regForm(6, { staffCode: '9999' })));  // รหัสรูปแบบอื่นไม่กระทบลำดับ
  const recs = records(sys, 'Employees');
  assert.deepStrictEqual(recs.map(e => e.StaffCode), ['T001', 'T002', 'T003', 'T010', 'T011', '9999']);
  // ผู้ดูแลระบบ
  const sys2 = newSystem();
  const adminCode = records(sys2, 'Employees')[0].StaffCode;
  assert.ok(adminCode, 'มีรหัสผู้ดูแล');
  const one = ok(sys2.api(sys2.admin, 'emp.create', { fullName: 'นายเพิ่ม ทีละคน', staffCode: '', position: 'ครู', username: 'add.one' }));
  assert.ok(/^T\d{3}$/.test(one.employee.staffCode), one.employee.staffCode);
  const bulk = ok(sys2.api(sys2.admin, 'emp.bulkCreate', { rows: [
    { fullName: 'นางสาวหนึ่ง ใจดี', position: 'ครู' }, { staffCode: '', fullName: 'นายสอง รักดี', position: 'ธุรการ' }, { staffCode: 'X77', fullName: 'นายสาม มีรหัส' }] }));
  const n0 = parseInt(one.employee.staffCode.slice(1), 10);
  assert.deepStrictEqual(bulk.created.map(x => x.staffCode), ['T' + String(n0 + 1).padStart(3, '0'), 'T' + String(n0 + 2).padStart(3, '0'), 'X77']);
  assert.deepStrictEqual(bulk.created.map(x => x.username), bulk.created.map(x => x.staffCode.toLowerCase().replace(/^x77$/, 'userx77')));
  expectErr(sys2.api(sys2.admin, 'emp.update', { employeeId: one.employee.employeeId, fullName: 'นายเพิ่ม ทีละคน', staffCode: '', position: 'ครู', username: 'add.one' }), 'VALIDATION'); // แก้ไขต้องมีรหัส
});

test('H03', 'ประวัติรายเดือนของฉันมีข้อมูลสำหรับพิมพ์ (ผู้รับรอง = ผู้อำนวยการจากการตั้งค่า, เวลาที่พิมพ์)', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1);
  ok(sys.api(sys.admin, 'settings.save', { values: { DIRECTOR_NAME: 'นายสมชาย ใจดี' } }));
  sys.at('2026-11-09 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  const h = ok(sys.api(t.token, 'me.history', { year: 2026, month: 11 }));
  assert.deepStrictEqual(h.signer, { name: 'นายสมชาย ใจดี', position: 'ผู้อำนวยการโรงเรียนวัดเสาหิน' });
  assert.ok(/9 พฤศจิกายน 2569 เวลา 07:50 น\./.test(h.printedAt), h.printedAt);
  assert.strictEqual(h.days[0].checkIn.substr(0, 5), '07:50');
});

test('H04', 'หน้าแรกแจ้ง "ผลการพิจารณา" ใบลา/คำร้องของตนเอง: อนุมัติ/ไม่อนุมัติ/ยกเลิกการอนุมัติพร้อมเหตุผล, ผู้บริหารบันทึกให้; ไม่รวมที่ยกเลิกเอง/อนุมัติอัตโนมัติ/ของคนอื่น; แสดงย้อนหลัง 14 วัน', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1);
  const t2 = addTeacher(sys, 2);
  const ex = addTeacher(sys, 3, 'EXECUTIVE');
  const decisions = (tk) => ok(sys.api(tk, 'me.dashboard', {})).decisions;
  assert.deepStrictEqual(decisions(t.token), []);
  sys.at('2026-11-10 07:30:00');
  const a = ok(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-10', endDate: '2026-11-10', reason: 'มีไข้' })).leave;
  const b = ok(sys.api(t.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-16', endDate: '2026-11-17', reason: 'ธุระที่บ้าน' })).leave;
  const c = ok(sys.api(t.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-19', endDate: '2026-11-19', reason: 'ไปธนาคาร' })).leave;
  ok(sys.api(t.token, 'leave.cancel', { leaveId: c.leaveId }));                  // ยกเลิกเอง → ไม่ต้องแจ้ง
  const o = ok(sys.api(t2.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-10', endDate: '2026-11-10', reason: 'ปวดศีรษะ' })).leave;
  assert.deepStrictEqual(decisions(t.token), []);                                 // ยังรอพิจารณา
  sys.at('2026-11-10 09:00:00');
  ok(sys.api(ex.token, 'leave.review', { leaveId: a.leaveId, decision: 'APPROVE', note: 'หายไว ๆ นะครับ' }));
  ok(sys.api(ex.token, 'leave.review', { leaveId: o.leaveId, decision: 'APPROVE' }));
  sys.at('2026-11-10 10:00:00');
  ok(sys.api(ex.token, 'leave.review', { leaveId: b.leaveId, decision: 'REJECT', note: 'ตรงกับวันสอบปลายภาค' }));
  sys.at('2026-11-11 08:00:00');
  ok(sys.api(ex.token, 'corr.adminCreate', { employeeId: t.id, date: '2026-11-10', type: 'IN', time: '07:40', reason: 'ครูแจ้งว่ามาถึงแล้วลืมกด' }));
  let d = decisions(t.token);
  assert.deepStrictEqual(d.map(x => [x.kind, x.status, x.outcome]), [
    ['correction', 'APPROVED', 'บันทึกเวลาให้ท่านแล้ว'], ['leave', 'REJECTED', 'ไม่อนุมัติ'], ['leave', 'APPROVED', 'อนุมัติแล้ว']]);
  assert.strictEqual(d[0].title, 'แก้ไขเวลาเข้างาน 10 พ.ย. 69 เป็น 07:40 น.');
  assert.strictEqual(d[0].note, '');                                              // บันทึกแทน: ไม่แสดงหมายเหตุของระบบ
  assert.strictEqual(d[1].title, 'ลากิจ 16 พ.ย. 69 – 17 พ.ย. 69');
  assert.strictEqual(d[1].note, 'ตรงกับวันสอบปลายภาค');
  assert.strictEqual(d[2].title, 'ลาป่วย 10 พ.ย. 69');
  assert.strictEqual(d[2].note, 'หายไว ๆ นะครับ');
  assert.ok(d.every(x => x.by === 'นางสาวครู ทดสอบที่สาม' && /พ\.ย\. 69/.test(x.atLabel) && x.at && x.id));
  assert.deepStrictEqual(decisions(t2.token).map(x => x.id), [o.leaveId]);         // เห็นเฉพาะของตนเอง
  assert.deepStrictEqual(decisions(ex.token), []);
  // ยกเลิกการอนุมัติ → แจ้งพร้อมเหตุผล (รายการเดิมแสดงสถานะล่าสุดเพียงรายการเดียว)
  sys.at('2026-11-12 08:00:00');
  ok(sys.api(sys.admin, 'leave.review', { leaveId: a.leaveId, decision: 'REVOKE', note: 'บันทึกผิดวัน' }));
  d = decisions(t.token);
  assert.deepStrictEqual([d.length, d[0].id, d[0].status, d[0].outcome, d[0].note], [3, a.leaveId, 'CANCELLED', 'ยกเลิกการอนุมัติ', 'บันทึกผิดวัน']);
  // โรงเรียนตั้งให้การลามีผลทันที (อนุมัติอัตโนมัติ) → ไม่ต้องแจ้ง
  ok(sys.api(sys.admin, 'settings.save', { values: { LEAVE_REQUIRES_APPROVAL: false } }));
  ok(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-12', endDate: '2026-11-12', reason: 'ไข้หวัด' }));
  assert.strictEqual(decisions(t.token).length, 3);
  // เกิน 14 วัน → ไม่แสดงอีก
  sys.at('2026-11-25 09:00:00');
  assert.deepStrictEqual(decisions(t.token).map(x => x.id), [a.leaveId]);
  sys.at('2026-11-27 09:00:00');
  assert.deepStrictEqual(decisions(t.token), []);
});

test('G01', 'เกณฑ์การเลื่อนเงินเดือน: ค่าเริ่มต้น 23 วัน, ตั้งค่า (เว้นว่าง = ไม่ใช้, ตรวจช่วงค่า), สถิติของฉันเทียบเกณฑ์รายรอบ, หน้าแรกเตือนเมื่อใกล้/ครบ/เกิน, บัญชีสรุปรายรอบแสดงผู้เกินเกณฑ์', () => {
  const sys = newSystem({ now: '2026-11-02 07:00:00' }); // จันทร์ รอบที่ 1 ปีงบประมาณ 2570
  const t = addTeacher(sys, 1);
  const t2 = addTeacher(sys, 2);
  let st = ok(sys.api(t.token, 'leave.myStats', {}));
  assert.strictEqual(st.criteriaText, 'ลาป่วย + ลากิจไม่เกิน 23 วัน');
  assert.deepStrictEqual(st.rounds[0].criteria.map(x => [x.key, x.value, x.max, x.level]), [['leaveDays', 0, 23, 'ok']]);
  assert.deepStrictEqual(st.rounds[2].criteria, []);                               // ทั้งปีไม่เทียบเกณฑ์ (เกณฑ์ใช้ต่อรอบ)
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).evalWarn, null);
  // ตั้งค่า: เว้นว่างได้ / ต้องเป็นจำนวนเต็ม 1–99
  expectErr(sys.api(sys.admin, 'settings.save', { values: { EVAL_LATE_MAX_TIMES: '0' } }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'settings.save', { values: { EVAL_LEAVE_MAX_TIMES: '2.5' } }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'settings.save', { values: { EVAL_LEAVE_MAX_DAYS: '100' } }), 'VALIDATION');
  ok(sys.api(sys.admin, 'settings.save', { values: { EVAL_LEAVE_MAX_TIMES: '3', EVAL_LATE_MAX_TIMES: '2', EVAL_LEAVE_MAX_DAYS: '' } }));
  const sg = ok(sys.api(sys.admin, 'settings.get', {})).values;
  assert.deepStrictEqual([sg.EVAL_LEAVE_MAX_TIMES, sg.EVAL_LEAVE_MAX_DAYS, sg.EVAL_LATE_MAX_TIMES], ['3', '', '2']);
  // มาสาย 2 ครั้ง + ลาป่วย 1 + ลากิจ 1 (ไปราชการไม่นับ)
  sys.at('2026-11-02 08:40:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-03 08:45:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-03 09:00:00');
  const lv = [['SICK', '2026-11-04', 'ไปพบแพทย์'], ['PERSONAL', '2026-11-05', 'ธุระที่บ้าน'], ['OFFICIAL', '2026-11-09', 'อบรมที่เขตพื้นที่']]
    .map(([type, d, reason]) => ok(sys.api(t.token, 'leave.submit', { type, startDate: d, endDate: d, reason })).leave);
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).evalWarn.items.map(x => x.key).join(), 'lateTimes'); // ใบลายังไม่อนุมัติ → ยังไม่นับ
  lv.forEach(l => ok(sys.api(sys.admin, 'leave.review', { leaveId: l.leaveId, decision: 'APPROVE' })));
  let w = ok(sys.api(t.token, 'me.dashboard', {})).evalWarn;
  assert.deepStrictEqual(w.items.map(x => [x.key, x.value, x.max, x.level]), [['leaveTimes', 2, 3, 'near'], ['lateTimes', 2, 2, 'limit']]);
  assert.deepStrictEqual([w.round, w.fiscalYear, w.label], [1, 2570, 'รอบที่ 1 ปีงบประมาณ 2570']);
  assert.strictEqual(ok(sys.api(t2.token, 'me.dashboard', {})).evalWarn, null);
  st = ok(sys.api(t.token, 'leave.myStats', {}));
  assert.strictEqual(st.criteriaText, 'ลาป่วย + ลากิจไม่เกิน 3 ครั้ง · มาสายไม่เกิน 2 ครั้ง');
  assert.deepStrictEqual(st.rounds[0].criteria.map(x => [x.key, x.value, x.level]), [['leaveTimes', 2, 'near'], ['lateTimes', 2, 'limit']]);
  assert.deepStrictEqual(st.rounds[1].criteria.map(x => x.level), ['ok', 'ok']);
  // มาสายครั้งที่ 3 → เกินเกณฑ์
  sys.at('2026-11-06 08:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  w = ok(sys.api(t.token, 'me.dashboard', {})).evalWarn;
  assert.deepStrictEqual(w.items.map(x => [x.key, x.level]), [['leaveTimes', 'near'], ['lateTimes', 'over']]);
  // บัญชีสรุปรายรอบ: คอลัมน์เกณฑ์ + จำนวนผู้เกินเกณฑ์; ทั้งปีงบประมาณไม่เทียบเกณฑ์
  sys.at('2026-11-06 12:00:00');
  const rep = ok(sys.api(sys.admin, 'report.leaveSummary', { fiscalYear: 2570, round: 1 }));
  const tb = rep.tables[0];
  assert.ok(tb.columns.some(c => c.key === 'evalNote') && / · เกณฑ์ต่อรอบ: ลาป่วย \+ ลากิจไม่เกิน 3 ครั้ง · มาสายไม่เกิน 2 ครั้ง$/.test(tb.title), tb.title);
  assert.strictEqual(tb.rows.find(r => r.employeeId === t.id).evalNote, 'เกินเกณฑ์: มาสาย 3/2 ครั้ง');
  assert.strictEqual(tb.rows.find(r => r.employeeId === t2.id).evalNote, '');
  assert.strictEqual(rep.summary.find(x => x.label === 'เกินเกณฑ์การเลื่อนเงินเดือน').value, 1);
  assert.ok(!ok(sys.api(sys.admin, 'report.leaveSummary', { fiscalYear: 2570, round: 0 })).tables[0].columns.some(c => c.key === 'evalNote'));
  // Export Excel มีคอลัมน์เกณฑ์ด้วย
  const ex = ok(sys.api(sys.admin, 'report.export', { reportType: 'leaveSummary', params: { fiscalYear: 2570, round: 1 }, format: 'xlsx' }));
  assert.strictEqual(ex.fileName, 'WatSaoHin_Attendance_LeaveSummary_FY2570_R1.xlsx');
  const xl = Buffer.from(ex.base64, 'base64').toString('utf8');
  assert.ok(xl.includes('เกณฑ์การเลื่อนเงินเดือน') && xl.includes('เกินเกณฑ์: มาสาย 3/2 ครั้ง'));
  // เว้นว่างทั้งหมด → ปิดเกณฑ์
  ok(sys.api(sys.admin, 'settings.save', { values: { EVAL_LEAVE_MAX_TIMES: '', EVAL_LATE_MAX_TIMES: '' } }));
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).evalWarn, null);
  st = ok(sys.api(t.token, 'leave.myStats', {}));
  assert.deepStrictEqual([st.criteriaText, st.rounds[0].criteria], ['', []]);
  assert.ok(!ok(sys.api(sys.admin, 'report.leaveSummary', { fiscalYear: 2570, round: 1 })).tables[0].columns.some(c => c.key === 'evalNote'));
});

test('L01', 'รหัสผ่านผิด/ไม่มีผู้ใช้ ได้ข้อความเดียวกัน (ไม่เปิดเผยว่ามีบัญชีหรือไม่)', () => {
  const sys = newSystem();
  const a = expectErr(sys.login('admin.saohin', 'WrongPass123'), 'INVALID_LOGIN');
  const b = expectErr(sys.login('nobody.here', 'WrongPass123'), 'INVALID_LOGIN');
  assert.strictEqual(a.error, b.error);
  assert.ok(/เหลือโอกาสอีก 4 ครั้ง/.test(a.error));
});

test('L02', 'ล็อกบัญชีชั่วคราวเมื่อใส่รหัสผิด 5 ครั้ง, ปลดล็อกเมื่อครบเวลา หรือ Admin ปลดล็อก', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  for (let i = 0; i < 4; i++) expectErr(sys.login('teacher1', 'Wrong' + i + 'abc'), 'INVALID_LOGIN');
  expectErr(sys.login('teacher1', 'Wrong9abc'), 'LOCKED');
  expectErr(sys.login('teacher1', 'Teach3rPass1'), 'LOCKED'); // รหัสถูกก็เข้าไม่ได้ขณะล็อก
  const list = ok(sys.api(sys.admin, 'emp.list', {}));
  assert.strictEqual(list.find(e => e.employeeId === t.id).locked, true);
  ok(sys.api(sys.admin, 'emp.unlock', { employeeId: t.id }));
  ok(sys.login('teacher1', 'Teach3rPass1'));
  for (let i = 0; i < 5; i++) sys.login('teacher1', 'Wrong' + i + 'abc');
  sys.env.clock.advanceMinutes(16);
  ok(sys.login('teacher1', 'Teach3rPass1'));
  assert.ok(records(sys, 'AuditLogs').some(l => l.Action === 'LOGIN_LOCKED'));
});

test('L07', 'ลืมรหัสผ่าน: ส่งคำขอด้วยชื่อผู้ใช้/รหัสบุคลากร → ผู้ดูแลเห็นคำขอ → รีเซ็ตแล้วคำขอหายไป; ไม่เปิดเผยว่ามีบัญชีหรือไม่', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1), u = addTeacher(sys, 2);
  const a = ok(sys.env.call('requestPasswordReset', { identifier: 'TEACHER1', note: 'โทร 081-xxx' }));
  const b = ok(sys.env.call('requestPasswordReset', { identifier: 'no.such.user' }));
  assert.strictEqual(a.message, b.message); // ข้อความเดียวกันทุกกรณี
  ok(sys.env.call('requestPasswordReset', { identifier: 't002' })); // รหัสบุคลากร (ไม่สนตัวพิมพ์)
  expectErr(sys.env.call('requestPasswordReset', { identifier: '' }), 'VALIDATION');
  const emp = records(sys, 'Employees').find(e => e.Username === 'teacher1');
  assert.ok(emp.ResetRequestedAt); assert.strictEqual(emp.ResetRequestNote, 'โทร 081-xxx');
  assert.strictEqual(emp.PasswordHash.length > 20, true);
  ok(sys.login('teacher1', 'Teach3rPass1')); // คำขอไม่เปลี่ยนรหัสผ่าน: ผู้ขอปลอมทำให้ใครเข้าไม่ได้ไม่ได้
  const list = ok(sys.api(sys.admin, 'emp.list', {}));
  assert.strictEqual(list.filter(e => e.resetRequested).length, 2);
  assert.strictEqual(ok(sys.api(sys.admin, 'admin.overview', {})).pending.passwordResets, 2);
  const rp = ok(sys.api(sys.admin, 'emp.resetPassword', { employeeId: t.id }));
  ok(sys.api(sys.admin, 'emp.dismissReset', { employeeId: u.id }));
  assert.strictEqual(ok(sys.api(sys.admin, 'emp.list', {})).filter(e => e.resetRequested).length, 0);
  const d = ok(sys.login('teacher1', rp.tempPassword));
  assert.strictEqual(d.mustChangePassword, true);
  assert.ok(records(sys, 'AuditLogs').some(l => l.Action === 'PASSWORD_RESET_REQUEST'));
  expectErr(sys.api(t.token, 'emp.dismissReset', { employeeId: u.id }), 'AUTH'); // token เดิมถูกยกเลิกหลังรีเซ็ต
  expectErr(sys.api(sys.login('teacher2', 'Teach3rPass2').data.token, 'emp.dismissReset', { employeeId: u.id }), 'FORBIDDEN');
});

test('L08', 'คำขอรีเซ็ตรหัสผ่านจำกัดความถี่ (บัญชีละ 1 ครั้ง/10 นาที, ทั้งระบบ 60 ครั้ง/ชม.) และไม่รับบัญชีที่ไม่ได้ใช้งาน', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  ok(sys.env.call('requestPasswordReset', { identifier: 'teacher1', note: 'ครั้งแรก' }));
  ok(sys.env.call('requestPasswordReset', { identifier: 'teacher1', note: 'ครั้งที่สอง' }));
  assert.strictEqual(records(sys, 'Employees').find(e => e.Username === 'teacher1').ResetRequestNote, 'ครั้งแรก');
  const pend = ok(sys.register(regForm(2))).reference;
  ok(sys.env.call('requestPasswordReset', { identifier: 'teacher2' }));
  assert.strictEqual(records(sys, 'Employees').find(e => e.EmployeeID === pend).ResetRequestedAt, '');
  for (let i = 0; i < 57; i++) sys.env.call('requestPasswordReset', { identifier: 'x' + i }); // รวม 60 คำขอในชั่วโมงนี้
  expectErr(sys.env.call('requestPasswordReset', { identifier: 'teacher1' }), 'BUSY');
  void t;
});

test('L09', 'จำการเข้าสู่ระบบบนเครื่องนี้: เปิดแอปแล้วเข้าได้ทันที, เก็บเฉพาะค่าแฮช, รหัสเครื่องผิดใช้ไม่ได้, ออกจากระบบแล้วเลิกจำ', () => {
  const sys = newSystem({ realSessions: true });
  addTeacher(sys, 1);
  const plain = ok(sys.env.call('login', 'teacher1', 'Teach3rPass1', { ua: 'phone' }));
  assert.strictEqual(plain.device, null); // ไม่เลือกจำ → ไม่มีรหัสเครื่อง
  const r = ok(sys.env.call('login', 'teacher1', 'Teach3rPass1', { ua: 'phone', remember: true }));
  assert.ok(/^[a-f0-9]{16}\.[a-f0-9]{64}$/.test(r.device), r.device);
  const secret = r.device.split('.')[1];
  const row = records(sys, 'Sessions').find(x => x.SessionRef === r.device.split('.')[0]);
  assert.ok(row.DeviceKeyHash && row.DeviceKeyHash !== secret && row.RememberUntil, JSON.stringify(row));
  const ss = sys.env.SpreadsheetApp.openById(sys.env.state.props.SPREADSHEET_ID);
  ss.getSheets().forEach(sh => assert.ok(!JSON.stringify(sh.getDataRange().getValues()).includes(secret), 'secret stored in ' + sh.getName()));
  // พ้นอายุ Session ปกติ (12 ชม.) → เปิดแอปอีกครั้งเข้าได้โดยไม่ต้องใส่รหัสผ่าน
  sys.env.clock.advanceMinutes(13 * 60);
  expectErr(sys.api(r.token, 'auth.ping', {}), 'AUTH');
  const res = ok(sys.env.call('resumeSession', r.device, { ua: 'phone' }));
  assert.strictEqual(res.user.username, 'teacher1');
  ok(sys.api(res.token, 'me.dashboard', {}));
  assert.ok(records(sys, 'AuditLogs').some(a => a.Action === 'LOGIN_REMEMBERED'));
  // รหัสเครื่องปลอม/ผิดรูปแบบ
  expectErr(sys.env.call('resumeSession', r.device.slice(0, -1) + (r.device.slice(-1) === 'a' ? 'b' : 'a'), {}), 'AUTH');
  for (const bad of ['', null, 'abc', { x: 1 }, 'f'.repeat(16) + '.' + 'f'.repeat(64)]) expectErr(sys.env.call('resumeSession', bad, {}), 'AUTH');
  // ออกจากระบบ → เครื่องนี้เลิกจำ
  ok(sys.api(res.token, 'auth.logout', {}));
  expectErr(sys.env.call('resumeSession', r.device, {}), 'AUTH');
});

test('L10', 'การจำเครื่องสิ้นสุดเมื่อ: เปลี่ยน/รีเซ็ตรหัสผ่าน, ออกจากระบบทุกเครื่อง, ปิดบัญชี, ไม่ใช้งานเกินกำหนด, ครบ 180 วัน, ผู้ดูแลปิดฟีเจอร์', () => {
  const sys = newSystem({ realSessions: true });
  const t = addTeacher(sys, 1);
  const remember = () => ok(sys.env.call('login', 'teacher1', 'Teach3rPass1', { remember: true }));
  // เปลี่ยนรหัสผ่าน → เครื่องเดิมใช้ไม่ได้ แต่จำเครื่องนี้ใหม่ได้ด้วย auth.rememberDevice
  let a = remember();
  const ch = ok(sys.api(a.token, 'auth.changePassword', { currentPassword: 'Teach3rPass1', newPassword: 'NewTeach3rPw', confirmPassword: 'NewTeach3rPw' }));
  expectErr(sys.env.call('resumeSession', a.device, {}), 'AUTH');
  const again = ok(sys.api(ch.token, 'auth.rememberDevice', {}));
  assert.strictEqual(again.days, 30);
  ok(sys.env.call('resumeSession', again.device, {}));
  // ผู้ดูแลรีเซ็ตรหัสผ่าน → ใช้ไม่ได้
  ok(sys.api(sys.admin, 'emp.resetPassword', { employeeId: t.id }));
  expectErr(sys.env.call('resumeSession', again.device, {}), 'AUTH');
  addTeacher(sys, 2);
  const remember2 = () => ok(sys.env.call('login', 'teacher2', 'Teach3rPass2', { remember: true }));
  // ออกจากระบบทุกเครื่อง
  a = remember2(); const b = remember2();
  const out = ok(sys.api(a.token, 'auth.logoutAll', {}));
  assert.ok(out.loggedOut);
  expectErr(sys.api(b.token, 'auth.ping', {}), 'AUTH');
  expectErr(sys.env.call('resumeSession', a.device, {}), 'AUTH');
  expectErr(sys.env.call('resumeSession', b.device, {}), 'AUTH');
  assert.ok(records(sys, 'AuditLogs').some(x => x.Action === 'LOGOUT_ALL'));
  // ไม่ใช้งานเกิน 30 วัน → หมดอายุ; ใช้งานทุก 25 วันต่ออายุได้ แต่ไม่เกิน 180 วันนับจากใส่รหัสผ่าน
  a = remember2();
  sys.env.clock.advanceMinutes(31 * 1440);
  expectErr(sys.env.call('resumeSession', a.device, {}), 'AUTH');
  a = remember2();
  for (let i = 1; i <= 8; i++) {
    sys.env.clock.advanceMinutes(25 * 1440);
    const r = sys.env.call('resumeSession', a.device, {});
    if (i <= 7) assert.ok(r.ok, 'day ' + i * 25 + ' ' + r.error); else expectErr(r, 'AUTH'); // วันที่ 200 > 180
  }
  // ปิดบัญชี (เวลาผ่านไปกว่า 200 วัน ผู้ดูแลเข้าสู่ระบบใหม่)
  const adm = ok(sys.login('admin.saohin', ADMIN_PW2)).token;
  a = remember2();
  const id2 = records(sys, 'Employees').find(e => e.Username === 'teacher2').EmployeeID;
  ok(sys.api(adm, 'emp.setStatus', { employeeId: id2, status: 'INACTIVE' }));
  expectErr(sys.env.call('resumeSession', a.device, {}), 'AUTH');
  ok(sys.api(adm, 'emp.setStatus', { employeeId: id2, status: 'ACTIVE' }));
  // ผู้ดูแลปิดฟีเจอร์ (0 วัน) → login ไม่ออกรหัสเครื่อง และรหัสเดิมใช้ไม่ได้
  a = remember2();
  ok(sys.api(adm, 'settings.save', { values: { REMEMBER_DEVICE_DAYS: '0' } }));
  expectErr(sys.env.call('resumeSession', a.device, {}), 'AUTH');
  assert.strictEqual(remember2().device, null);
  assert.strictEqual(ok(sys.env.call('getPublicConfig')).rememberDays, 0);
  expectErr(sys.api(adm, 'settings.save', { values: { REMEMBER_DEVICE_DAYS: '91' } }), 'VALIDATION');
});

test('L12', 'เปิดแอปในคำขอเดียว (bootstrap): ค่าระบบ + Session เดิม หรือเข้าสู่ระบบอัตโนมัติด้วยเครื่องที่จำไว้ + ข้อมูลหน้าแรก; Session/เครื่องใช้ไม่ได้ → ให้เข้าสู่ระบบใหม่; ต้องเปลี่ยนรหัสก่อน → ไม่ส่งข้อมูลหน้าแรก', () => {
  const sys = newSystem({ realSessions: true });
  const t = addTeacher(sys, 1);
  const call = (tk, dev) => ok(sys.env.call('bootstrap', tk || '', dev || '', { ua: 'test' }));
  // ไม่มี Session/เครื่องที่จำไว้ → ค่าระบบอย่างเดียว
  let b = call();
  assert.ok(b.config && b.config.setupComplete && !b.config.needsFirstAdmin);
  assert.deepStrictEqual([b.session, b.dashboard], [null, null]);
  // Session เดิมยังใช้ได้ → ได้ข้อมูลผู้ใช้ + หน้าแรกในคำขอเดียว
  b = call(t.token);
  assert.strictEqual(b.session.user.employeeId, t.id);
  assert.ok(b.dashboard && b.dashboard.today && b.dashboard.month);
  // เครื่องที่จำไว้ (Session เดิมหมดอายุ/ไม่มี) → เข้าสู่ระบบอัตโนมัติ + หน้าแรก
  const rem = ok(sys.env.call('login', 'teacher1', 'Teach3rPass1', { ua: 'phone', remember: true }));
  assert.ok(rem.device);
  b = call('not-a-valid-token', rem.device);
  assert.ok(b.session.token && b.session.token !== rem.token, 'ได้ Session ใหม่');
  assert.deepStrictEqual([b.resume.ok, b.session.user.employeeId], [true, t.id]);
  assert.ok(b.dashboard.today);
  assert.ok(records(sys, 'AuditLogs').some(a => a.Action === 'LOGIN_REMEMBERED'));
  ok(sys.api(b.session.token, 'me.dashboard', {}));                  // Session ใหม่ใช้งานต่อได้
  // เครื่องที่จำไว้ใช้ไม่ได้ → ไม่มี Session, บอกให้เข้าสู่ระบบใหม่
  b = call('', 'deadbeefdeadbeef.' + 'a'.repeat(64));
  assert.deepStrictEqual([b.session, b.resume.ok, b.resume.code], [null, false, 'AUTH']);
  // บัญชีที่ต้องเปลี่ยนรหัสผ่านก่อน → ได้ Session แต่ไม่ส่งข้อมูลหน้าแรก
  const nu = ok(sys.api(sys.admin, 'emp.create', { fullName: 'นายใหม่ ต้องเปลี่ยนรหัส', position: 'ครู', username: 'new.user', role: 'USER' }));
  const lg = ok(sys.login('new.user', nu.tempPassword));
  b = call(lg.token);
  assert.deepStrictEqual([b.session.mustChangePassword, b.dashboard], [true, null]);
});

test('P09', 'อ่านสรุปรายวันเฉพาะช่วงวันที่ (เร็วขึ้นเมื่อข้อมูลสะสม): ผลตรงกับการอ่านทั้งตาราง แม้แถวไม่เรียงตามวันที่ (บันทึกเวลาย้อนหลัง/สร้างสรุปใหม่)', () => {
  const sys = newSystem({ now: '2026-11-02 07:00:00' });
  const t = addTeacher(sys, 1), t2 = addTeacher(sys, 2);
  ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].forEach(d => {
    sys.at(d + ' 07:45:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
    if (d !== '2026-11-04') { sys.at(d + ' 07:50:00'); ok(sys.api(t2.token, 'att.checkIn', INSIDE)); }
  });
  // วันที่ 4 ผู้บริหารบันทึกเวลาแทนภายหลัง → แถวสรุปของวันที่ 4 ไปอยู่ท้ายตาราง (ไม่เรียงวันที่)
  sys.at('2026-11-09 08:00:00');
  ok(sys.api(sys.admin, 'corr.adminCreate', { employeeId: t2.id, date: '2026-11-04', type: 'IN', time: '07:40', reason: 'ลืมกดลงเวลาเข้า' }));
  const ctx = sys.env.context;
  const keys = rows => rows.map(r => r.Key).sort();
  const same = () => [['2026-11-01', '2026-11-30'], ['2026-11-04', '2026-11-04'], ['2026-11-03', '2026-11-05'], ['2026-12-01', '2026-12-31'], ['2026-11-06', '2026-11-09']].forEach(([a, b]) => {
    ctx.resetMemo_(); const part = keys(ctx.summariesBetween_(a, b));
    ctx.resetMemo_(); const all = keys(ctx.readAll_('DailySummary').filter(r => r.Date >= a && r.Date <= b));
    assert.deepStrictEqual(part, all, a + '..' + b);
  });
  same();
  const sumsOf = (id) => { ctx.resetMemo_(); return ctx.summariesBetween_('2026-11-01', '2026-11-30').filter(r => r.EmployeeID === id).length; };
  assert.deepStrictEqual([sumsOf(t.id), sumsOf(t2.id)], [5, 5]);
  // อ่านช่วงที่ซ้อนกันในรอบเดียว ไม่อ่านแถวซ้ำ และยังได้ผลถูกต้อง
  ctx.resetMemo_();
  assert.strictEqual(ctx.summariesBetween_('2026-11-02', '2026-11-03').length, 4);
  assert.strictEqual(ctx.summariesBetween_('2026-11-01', '2026-11-30').length, 10);
  // สร้างสรุปรายวันใหม่ (เขียนทั้งเดือนใหม่) → ยังตรงกับการอ่านทั้งตาราง
  ok(sys.api(sys.admin, 'sys.rebuildSummary', { year: 2026, month: 11 }));
  same();
  const m = ok(sys.api(sys.admin, 'report.monthly', { year: 2026, month: 11 }));
  assert.strictEqual(m.tables[0].rows.find(r => r.employeeId === t2.id).present, 5);
});

test('L11', 'เข้าสู่ระบบด้วยรหัสครู (รหัสประจำตัวบุคลากร) แทนชื่อผู้ใช้ได้ ไม่สนตัวพิมพ์; ใส่ผิดนับรวมกับบัญชีเดียวกัน (ล็อกเหมือนเดิม)', () => {
  const sys = newSystem({ realSessions: true });
  const r = ok(sys.register(Object.assign(regForm(1), { staffCode: '' })));
  ok(sys.api(sys.admin, 'emp.approve', { employeeId: r.reference, role: 'USER' }));
  const code = r.staffCode;
  const a = ok(sys.env.call('login', code, 'Teach3rPass1', {}));
  assert.strictEqual(a.user.username, 'teacher1');
  ok(sys.env.call('login', code.toLowerCase(), 'Teach3rPass1', {}));
  // ผิดด้วยรหัสครู 2 ครั้ง + ชื่อผู้ใช้ 3 ครั้ง = 5 ครั้ง → ล็อก
  for (let i = 0; i < 2; i++) expectErr(sys.env.call('login', code, 'wrong-pass-1', {}), 'INVALID_LOGIN');
  for (let i = 0; i < 2; i++) expectErr(sys.env.call('login', 'teacher1', 'wrong-pass-1', {}), 'INVALID_LOGIN');
  expectErr(sys.env.call('login', 'teacher1', 'wrong-pass-1', {}), 'LOCKED');
  expectErr(sys.env.call('login', code, 'Teach3rPass1', {}), 'LOCKED');
  const unknown = expectErr(sys.env.call('login', 'T999', 'Teach3rPass1', {}), 'INVALID_LOGIN');
  assert.ok(/ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง/.test(unknown.error));
});

test('L03', 'Token ปลอม/ว่าง/รูปแบบผิด ถูกปฏิเสธ', () => {
  const sys = newSystem();
  for (const tk of ['', null, 'abc', 'a'.repeat(64), sys.admin.slice(0, 63) + 'x', { x: 1 }]) {
    expectErr(sys.api(tk, 'me.dashboard', {}), 'AUTH');
  }
});

test('L04', 'Session หมดอายุเมื่อไม่ใช้งานเกิน 30 นาที (sliding) และไม่เกิน 12 ชั่วโมง', () => {
  const sys = newSystem({ realSessions: true });
  const t = addTeacher(sys, 1);
  for (let i = 0; i < 3; i++) { sys.env.clock.advanceMinutes(25); ok(sys.api(t.token, 'auth.ping', {})); }
  sys.env.clock.advanceMinutes(31);
  expectErr(sys.api(t.token, 'auth.ping', {}), 'AUTH');
  const t2 = ok(sys.login('teacher1', 'Teach3rPass1')).token;
  for (let i = 0; i < 26; i++) { sys.env.clock.advanceMinutes(28); if (i < 25) ok(sys.api(t2, 'auth.ping', {})); }
  expectErr(sys.api(t2, 'auth.ping', {}), 'AUTH'); // > 12 ชม.
});

test('L05', 'ออกจากระบบแล้ว Token เดิมใช้ไม่ได้ และบันทึกเวลาออกใน Sessions', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  ok(sys.api(t.token, 'auth.logout', {}));
  expectErr(sys.api(t.token, 'me.dashboard', {}), 'AUTH');
  const s = records(sys, 'Sessions').filter(x => x.Username === 'teacher1');
  assert.ok(s.some(x => x.EndReason === 'LOGOUT' && x.LogoutAt));
});

test('L06', 'ปิดใช้งานบัญชี/รีเซ็ตรหัสผ่าน มีผลทันทีกับ Session ที่ค้างอยู่', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  ok(sys.api(t.token, 'me.dashboard', {}));
  ok(sys.api(sys.admin, 'emp.setStatus', { employeeId: t.id, status: 'INACTIVE' }));
  expectErr(sys.api(t.token, 'me.dashboard', {}), 'AUTH');
  expectErr(sys.login('teacher1', 'Teach3rPass1'), 'INACTIVE');
  ok(sys.api(sys.admin, 'emp.setStatus', { employeeId: t.id, status: 'ACTIVE' }));
  const tok = ok(sys.login('teacher1', 'Teach3rPass1')).token;
  const rp = ok(sys.api(sys.admin, 'emp.resetPassword', { employeeId: t.id }));
  expectErr(sys.api(tok, 'me.dashboard', {}), 'AUTH');
  expectErr(sys.login('teacher1', 'Teach3rPass1'), 'INVALID_LOGIN');
  const d = ok(sys.login('teacher1', rp.tempPassword));
  assert.strictEqual(d.mustChangePassword, true);
});

/* ================================================================== AUTHORIZATION */
test('A01', 'บุคลากรทั่วไปเรียกคำสั่ง Admin/ผู้บริหารทุกคำสั่ง → FORBIDDEN และบันทึก ACCESS_DENIED', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const routes = sys.env.context.getRoutes_();
  const restricted = Object.keys(routes).filter(k => routes[k].roles);
  assert.ok(restricted.length >= 30);
  restricted.forEach(a => expectErr(sys.api(t.token, a, {}), 'FORBIDDEN'));
  const denied = records(sys, 'AuditLogs').filter(l => l.Action === 'ACCESS_DENIED').length;
  assert.strictEqual(denied, restricted.length);
});

test('A02', 'ผู้บริหาร (EXECUTIVE) ดูรายงาน/อนุมัติการลาได้ แต่จัดการสมาชิก/ตั้งค่า/Audit ไม่ได้', () => {
  const sys = newSystem();
  const ex = addTeacher(sys, 1, 'EXECUTIVE');
  ok(sys.api(ex.token, 'admin.overview', {}));
  ok(sys.api(ex.token, 'report.daily', { date: '2026-11-09' }));
  ok(sys.api(ex.token, 'leave.adminList', {}));
  ok(sys.api(ex.token, 'admin.view', {}));
  ['emp.list', 'emp.create', 'emp.resetPassword', 'settings.get', 'settings.save', 'audit.list', 'cal.add', 'sys.rebuildSummary']
    .forEach(a => expectErr(sys.api(ex.token, a, {}), 'FORBIDDEN'));
});

test('A03', 'ฟังก์ชันที่ Browser เรียกได้ (ไม่ลงท้าย _) มีเฉพาะรายการที่กำหนด', () => {
  const sys = newSystem({ noAdmin: true });
  const c = sys.env.context;
  const injected = ['Date', 'Intl']; // global ที่ simulator ใส่ให้ ไม่ใช่โค้ดของระบบ
  const publicFns = Object.keys(c).filter(k => typeof c[k] === 'function' && !k.endsWith('_') && !injected.includes(k)).sort();
  assert.deepStrictEqual(publicFns, ['BenchmarkPasswordHashing', 'CreateFirstAdmin', 'DailyMaintenance', 'EmergencyResetAdmin',
    'SetupSystem', 'api', 'bootstrap', 'doGet', 'doPost', 'firstRunSetup', 'getPublicConfig', 'include', 'login', 'register', 'requestPasswordReset',
    'resumeSession'].sort()); // bootstrap = เปิดแอปในคำขอเดียว (เรียก getPublicConfig/api/resumeSession ภายใน — ตรวจสิทธิ์เหมือนเดิม)
  assert.throws(() => sys.env.call('recordAttendance_'), /Private/);
});

test('A04', 'คำสั่งที่ไม่รู้จัก/พารามิเตอร์ผิดรูปแบบ ถูกปฏิเสธ', () => {
  const sys = newSystem();
  expectErr(sys.api(sys.admin, 'emp.dropTable', {}), 'BAD_REQUEST');
  expectErr(sys.api(sys.admin, '__proto__', {}), 'BAD_REQUEST');
  expectErr(sys.api(sys.admin, 'constructor', {}), 'BAD_REQUEST');
  expectErr(sys.env.call('api', sys.admin, 'me.dashboard', [1, 2]), 'BAD_REQUEST');
});

test('A05', 'include() คืนค่าเฉพาะไฟล์ที่อนุญาต (หน้า Admin โหลดผ่าน api ที่ตรวจสิทธิ์เท่านั้น)', () => {
  const sys = newSystem();
  assert.strictEqual(sys.env.call('include', 'AdminDashboard'), '');
  assert.strictEqual(sys.env.call('include', 'AdminScript'), '');
  if ((process.env.GAS_SRC || 'src') === 'src') assert.ok(sys.env.call('include', 'Styles').length > 100);
  const t = addTeacher(sys, 1);
  expectErr(sys.api(t.token, 'admin.view', {}), 'FORBIDDEN');
  const v = ok(sys.api(sys.admin, 'admin.view', {}));
  assert.ok(v.html.length > 500 && (v.script.length > 500 || v.html.includes('window.Admin = ')));
});

test('A06', 'บุคลากรไม่สามารถเข้าถึงข้อมูล/ไฟล์แนบ/ใบลาของผู้อื่น', () => {
  const sys = newSystem();
  sys.at('2026-11-09 07:30:00');
  const a = addTeacher(sys, 1), b = addTeacher(sys, 2);
  const pdf = Buffer.from('%PDF-1.4 test').toString('base64');
  const lv = ok(sys.api(a.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-10', endDate: '2026-11-10', reason: 'ไม่สบาย', attachment: { name: 'cert.pdf', mimeType: 'application/pdf', data: pdf } })).leave;
  expectErr(sys.api(b.token, 'file.get', { kind: 'leave', id: lv.leaveId }), 'FORBIDDEN');
  expectErr(sys.api(b.token, 'leave.cancel', { leaveId: lv.leaveId }), 'NOT_FOUND');
  assert.strictEqual(ok(sys.api(b.token, 'leave.my', {})).length, 0);
  assert.strictEqual(ok(sys.api(a.token, 'file.get', { kind: 'leave', id: lv.leaveId })).base64, pdf);
  assert.strictEqual(ok(sys.api(sys.admin, 'file.get', { kind: 'leave', id: lv.leaveId })).name, 'cert.pdf');
  const dashB = ok(sys.api(b.token, 'me.dashboard', {}));
  assert.strictEqual(dashB.profile.username, 'teacher2');
});

/* ================================================================== ATTENDANCE */
test('T01', 'ยังไม่ตั้งค่าพิกัดโรงเรียน → ลงเวลาไม่ได้', () => {
  const sys = newSystem({ noGeo: true });
  const t = addTeacher(sys, 1);
  expectErr(sys.api(t.token, 'att.checkIn', INSIDE), 'GEOFENCE_NOT_SET');
});

test('T02', 'ลงเวลาเข้างานในรัศมี: ใช้เวลา Server (ไม่สนเวลาจาก Browser), คำนวณระยะ Haversine, บันทึกครบทุก field', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:45:12');
  const d = ok(sys.api(t.token, 'att.checkIn', Object.assign({ time: '06:00:00', date: '2020-01-01', employeeId: 'EMP-FAKE', status: 'ON_TIME' }, INSIDE)));
  assert.strictEqual(d.time, '07:45:12'); assert.strictEqual(d.date, '2026-11-09'); assert.strictEqual(d.status, 'ON_TIME');
  assert.ok(d.distanceM >= 43 && d.distanceM <= 46, d.distanceM);
  assert.ok(/openstreetmap\.org/.test(d.maps.osm) && /google\.com\/maps/.test(d.maps.google));
  const log = records(sys, 'AttendanceLogs')[0];
  ['AttendanceID', 'EmployeeID', 'FullName', 'Type', 'Date', 'Time', 'Latitude', 'Longitude', 'Accuracy', 'DistanceM', 'Status'].forEach(k => assert.notStrictEqual(log[k], '', k));
  assert.strictEqual(log.EmployeeID, t.id); assert.strictEqual(log.Date, '2026-11-09'); assert.strictEqual(log.Type, 'IN');
  assert.strictEqual(typeof log.Latitude, 'number'); assert.strictEqual(log.Source, 'GPS'); assert.strictEqual(log.IsActive, true);
});

test('T03', 'ลงเวลาเข้าซ้ำในวันเดียวกัน → ปฏิเสธ (1 วัน เข้าได้ 1 ครั้ง)', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:45:00');
  ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 07:45:01');
  expectErr(sys.api(t.token, 'att.checkIn', INSIDE), 'DUPLICATE');
  assert.strictEqual(records(sys, 'AttendanceLogs').length, 1);
  sys.at('2026-11-10 07:40:00');
  ok(sys.api(t.token, 'att.checkIn', INSIDE)); // วันใหม่ลงได้
});

test('T04', 'ลงเวลาออกก่อนลงเวลาเข้า → ปฏิเสธ; ออกงานสำเร็จแล้วออกซ้ำ → ปฏิเสธ', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 16:40:00');
  expectErr(sys.api(t.token, 'att.checkOut', INSIDE), 'NO_CHECKIN');
  sys.at('2026-11-10 07:50:00');
  ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-10 16:45:00');
  const out = ok(sys.api(t.token, 'att.checkOut', INSIDE));
  assert.strictEqual(out.status, 'NORMAL');
  expectErr(sys.api(t.token, 'att.checkOut', INSIDE), 'DUPLICATE');
  const sum = records(sys, 'DailySummary').find(s => s.Date === '2026-11-10');
  assert.strictEqual(sum.CheckInTime, '07:50:00'); assert.strictEqual(sum.CheckOutTime, '16:45:00'); assert.strictEqual(sum.WorkMinutes, 535);
});

test('T05', 'อยู่นอกรัศมี → ไม่บันทึก แจ้งระยะห่าง และบันทึก Audit (ไม่เก็บพิกัด)', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:45:00');
  const r = expectErr(sys.api(t.token, 'att.checkIn', OUTSIDE), 'OUT_OF_ZONE');
  assert.ok(r.data.distanceM > 250 && r.data.distanceM < 300 && r.data.inZone === false);
  assert.ok(/นอกพื้นที่โรงเรียน/.test(r.error));
  assert.strictEqual(records(sys, 'AttendanceLogs').length, 0);
  const aud = records(sys, 'AuditLogs').find(l => l.Action === 'CHECKIN_REJECTED');
  assert.ok(aud && !/18\.79/.test(aud.Details));
});

test('T05b', 'เปิดตั้งค่า "ลงเวลาออกต้องตรวจ GPS": นอกรัศมีหรือสัญญาณไม่แม่นยำ → ไม่บันทึก', () => {
  const sys = newSystem();
  ok(sys.api(sys.admin, 'settings.save', { values: { CHECKOUT_REQUIRES_GPS: true } }));
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:45:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 16:40:00');
  const r = expectErr(sys.api(t.token, 'att.checkOut', OUTSIDE), 'OUT_OF_ZONE');
  assert.ok(r.data.distanceM > 250);
  expectErr(sys.api(t.token, 'att.checkOut', Object.assign({}, INSIDE, { accuracy: 200 })), 'GPS_ACCURACY');
  expectErr(sys.api(t.token, 'att.checkOut', {}), 'GPS_INVALID');
  assert.strictEqual(records(sys, 'AttendanceLogs').filter(l => l.Type === 'OUT').length, 0);
  assert.ok(records(sys, 'AuditLogs').some(l => l.Action === 'CHECKOUT_REJECTED'));
  const out = ok(sys.api(t.token, 'att.checkOut', INSIDE));
  assert.strictEqual(out.type, 'OUT'); assert.ok(out.distanceM >= 43 && out.distanceM <= 46);
});

test('T05c', 'ค่าเริ่มต้น: ลงเวลาออกไม่ต้องตรวจ GPS (ไม่ส่งพิกัด/อยู่นอกพื้นที่ก็ลงได้) แต่ลงเวลาเข้ายังตรวจ GPS', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1), u = addTeacher(sys, 2);
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).settings.checkoutRequiresGps, false);
  sys.at('2026-11-09 07:45:00');
  expectErr(sys.api(t.token, 'att.checkIn', OUTSIDE), 'OUT_OF_ZONE');
  expectErr(sys.api(t.token, 'att.checkIn', {}), 'GPS_INVALID');
  ok(sys.api(t.token, 'att.checkIn', INSIDE)); ok(sys.api(u.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 16:45:00');
  const out = ok(sys.api(t.token, 'att.checkOut', {}));
  assert.strictEqual(out.status, 'NORMAL'); assert.strictEqual(out.gpsChecked, false); assert.strictEqual(out.distanceM, null);
  const log = records(sys, 'AttendanceLogs').find(l => l.Type === 'OUT' && l.EmployeeID === t.id);
  assert.strictEqual(log.Source, 'NO_GPS'); assert.strictEqual(log.Latitude, ''); assert.strictEqual(log.Time, '16:45:00');
  const out2 = ok(sys.api(u.token, 'att.checkOut', OUTSIDE)); // หน้าเว็บรุ่นเก่าส่งพิกัดมา: บันทึกระยะไว้ แต่ไม่ปฏิเสธ
  assert.ok(out2.distanceM > 250 && out2.inZone === false);
  expectErr(sys.api(t.token, 'att.checkOut', {}), 'DUPLICATE');
  const rep = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' }));
  assert.strictEqual(rep.tables[0].rows.find(r => r.employeeId === t.id).checkOut, '16:45');
});

test('T06', 'ค่าความแม่นยำ GPS เกินเกณฑ์ (50 ม.) → ไม่บันทึก', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:45:00');
  const r = expectErr(sys.api(t.token, 'att.checkIn', Object.assign({}, INSIDE, { accuracy: 120 })), 'GPS_ACCURACY');
  assert.ok(/ไม่แม่นยำพอ/.test(r.error));
  ok(sys.api(t.token, 'att.checkIn', Object.assign({}, INSIDE, { accuracy: 50 })));
});

test('T07', 'ข้อมูลพิกัดปลอม/ผิดรูปแบบจาก Browser ถูกปฏิเสธ', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:45:00');
  [{}, { lat: 'abc', lng: 98, accuracy: 5 }, { lat: 91, lng: 98, accuracy: 5 }, { lat: 18, lng: 181, accuracy: 5 },
    { lat: 18.7, lng: 98.9, accuracy: 0 }, { lat: 18.7, lng: 98.9, accuracy: -3 }, { lat: 18.7, lng: 98.9 }, { lat: null, lng: null, accuracy: 5 }]
    .forEach(p => expectErr(sys.api(t.token, 'att.checkIn', p), 'GPS_INVALID'));
});

test('T08', 'คำนวณมาสายตามการตั้งค่า: 08:30:59 ตรงเวลา, 08:31:00 สาย 31 นาที; เปลี่ยนเวลาที่หน้า Admin มีผลทันที', () => {
  const sys = newSystem();
  const a = addTeacher(sys, 1), b = addTeacher(sys, 2), c = addTeacher(sys, 3);
  sys.at('2026-11-09 08:30:59'); assert.strictEqual(ok(sys.api(a.token, 'att.checkIn', INSIDE)).status, 'ON_TIME');
  sys.at('2026-11-09 08:31:00'); const late = ok(sys.api(b.token, 'att.checkIn', INSIDE));
  assert.strictEqual(late.status, 'LATE'); assert.strictEqual(late.lateMinutes, 31);
  ok(sys.api(sys.admin, 'settings.save', { values: { WORK_START_TIME: '07:30', LATE_AFTER_TIME: '07:45' } }));
  sys.at('2026-11-09 08:00:00'); const late2 = ok(sys.api(c.token, 'att.checkIn', INSIDE));
  assert.strictEqual(late2.status, 'LATE'); assert.strictEqual(late2.lateMinutes, 30);
});

test('T09', 'ออกก่อนเวลาเลิกงาน → บันทึกได้แต่สถานะ EARLY', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 15:00:00');
  assert.strictEqual(ok(sys.api(t.token, 'att.checkOut', INSIDE)).status, 'EARLY');
});

test('T15', 'วันเริ่มใช้ระบบจริง (STATS_START_DATE): ก่อนวันนั้นไม่นับขาด/สาย/ลงเวลาไม่ครบของทุกคน, ยื่นแก้ไขเวลาก่อนวันนั้นไม่ได้, เว้นว่าง = นับตามวันอนุมัติบัญชี', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' }); // จันทร์
  const t = addTeacher(sys, 1);
  // ช่วงทดลองระบบ: 9 พ.ย. ไม่ได้ลงเวลา, 10 พ.ย. ลงเวลาสาย — ใช้จริงตั้งแต่ 11 พ.ย.
  sys.at('2026-11-10 08:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-11 07:45:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-12 17:00:00');
  const month = () => ok(sys.api(sys.admin, 'report.monthly', { year: 2026, month: 11 })).tables[0].rows.find(r => r.employeeId === t.id);
  let m = month();
  assert.deepStrictEqual([m.workdays, m.absent, m.late], [4, 2, 1]);
  expectErr(sys.api(sys.admin, 'settings.save', { values: { STATS_START_DATE: '11/11/2026' } }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'settings.save', { values: { STATS_START_DATE: '2026-11-13' } }), 'VALIDATION'); // อนาคต
  ok(sys.api(sys.admin, 'settings.save', { values: { STATS_START_DATE: '2026-11-11' } }));
  assert.strictEqual(ok(sys.api(sys.admin, 'settings.get', {})).values.STATS_START_DATE, '2026-11-11');
  m = month();
  assert.deepStrictEqual([m.workdays, m.absent, m.late], [2, 1, 0]);
  const d = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.ok(d.issues.length && !d.issues.some(x => x.date < '2026-11-11'), JSON.stringify(d.issues));
  expectErr(sys.api(t.token, 'corr.submit', { date: '2026-11-10', type: 'OUT', time: '16:35', reason: 'ลืมกดลงเวลาออก' }), 'VALIDATION');
  ok(sys.api(t.token, 'corr.submit', { date: '2026-11-11', type: 'OUT', time: '16:35', reason: 'ลืมกดลงเวลาออก' }));
  const daily = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-10' }));
  assert.ok(!daily.tables[0].rows.some(r => r.employeeId === t.id), 'วันก่อนเริ่มใช้ระบบไม่แสดงในรายงาน');
  ok(sys.api(sys.admin, 'settings.save', { values: { STATS_START_DATE: '' } }));
  assert.strictEqual(month().workdays, 4);
  // ค่าในอนาคตที่แก้ในชีตเองยังไม่มีผลจนถึงวันนั้น (หน้า "วันนี้" ไม่ว่างระหว่างทดลองใช้)
  const setSheet = sys.env.SpreadsheetApp.openById(sys.env.state.props.SPREADSHEET_ID).getSheetByName('Settings');
  const keyRow = setSheet.getDataRange().getValues().findIndex(r => String(r[0]).replace(/^'/, '') === 'STATS_START_DATE') + 1;
  assert.ok(keyRow > 1);
  setSheet.getRange(keyRow, 2).setValue("'2026-11-20");
  sys.at('2026-11-12 17:20:00'); // แคชการตั้งค่าหมดอายุ
  assert.strictEqual(month().workdays, 4);
  assert.ok(ok(sys.api(t.token, 'me.dashboard', {})).today.row, 'วันนี้ยังแสดงการลงเวลา');
});

test('T10', 'LockService ไม่ว่าง (ผู้ใช้พร้อมกันมาก) → แจ้งให้ลองใหม่ ไม่บันทึกข้อมูลครึ่ง ๆ กลาง ๆ', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:45:00');
  sys.env.state.lockBusy = true;
  expectErr(sys.api(t.token, 'att.checkIn', INSIDE), 'BUSY');
  sys.env.state.lockBusy = false;
  assert.strictEqual(records(sys, 'AttendanceLogs').length, 0);
  ok(sys.api(t.token, 'att.checkIn', INSIDE));
});

test('T11', 'วันหยุด: ลงเวลาได้ (สถานะวันหยุด) และปิดได้จากการตั้งค่า; ก่อนเวลาเปิดระบบ → ปฏิเสธ', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-14 09:00:00'); // เสาร์
  assert.strictEqual(ok(sys.api(t.token, 'att.checkIn', INSIDE)).status, 'HOLIDAY');
  ok(sys.api(sys.admin, 'settings.save', { values: { ALLOW_HOLIDAY_CHECKIN: false } }));
  sys.at('2026-11-15 09:00:00');
  expectErr(sys.api(t.token, 'att.checkIn', INSIDE), 'HOLIDAY');
  sys.at('2026-11-16 04:59:00');
  expectErr(sys.api(t.token, 'att.checkIn', INSIDE), 'TOO_EARLY');
});

test('T12', 'สูตร Haversine แม่นยำ (เทียบระยะทางอ้างอิง)', () => {
  const sys = newSystem({ noAdmin: true });
  const h = sys.env.context.haversineM_;
  assert.ok(Math.abs(h(0, 0, 1, 0) - 111195) < 5);                       // 1 องศาละติจูด
  assert.ok(Math.abs(h(18.7883, 98.9853, 13.7563, 100.5018) - 580e3) < 5e3); // เชียงใหม่ → กรุงเทพฯ ~580 กม.
  assert.strictEqual(Math.round(h(18.7883, 98.9853, 18.7883, 98.9853)), 0);
});

test('T13', 'ตรวจสอบตำแหน่ง (preview) ไม่บันทึกข้อมูลใด ๆ', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const p = ok(sys.api(t.token, 'att.preview', INSIDE));
  assert.ok(p.inZone && p.accuracyOk && p.ok);
  const q = ok(sys.api(t.token, 'att.preview', OUTSIDE));
  assert.strictEqual(q.inZone, false);
  assert.strictEqual(records(sys, 'AttendanceLogs').length, 0);
});

test('T14', 'Dashboard บุคลากร: ข้อมูลวันนี้ สถิติเดือน ประวัติล่าสุด เวลา Server', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 08:40:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-10 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-10 10:00:00');
  const d = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.strictEqual(d.today.date, '2026-11-10');
  assert.strictEqual(d.today.row.checkIn, '07:50:00');
  assert.strictEqual(d.today.dateLabel, 'วันอังคารที่ 10 พฤศจิกายน พ.ศ. 2569');
  assert.strictEqual(d.month.totals.present, 2); assert.strictEqual(d.month.totals.late, 1);
  assert.strictEqual(d.month.totals.missingOut, 1); // 9 พ.ย. ไม่ลงเวลาออก
  assert.strictEqual(d.serverNow, sys.env.clock.now());
  const h = ok(sys.api(t.token, 'me.history', { year: 2026, month: 11 }));
  assert.strictEqual(h.days[0].date, '2026-11-10');
});

/* ================================================================== LEAVE */
/** ข้อมูลการลาสำหรับทดสอบสถิติ/ใบลา/รายงานรอบประเมิน (ปีงบประมาณ 2570 = 1 ต.ค. 69 – 30 ก.ย. 70) */
function leaveFixture() {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), t2 = addTeacher(sys, 2);
  const rec = (p) => ok(sys.api(sys.admin, 'leave.adminCreate', Object.assign({ employeeId: t.id }, p))).leave;
  const cross = rec({ type: 'SICK', startDate: '2026-09-29', endDate: '2026-10-02' });       // อ.–ศ. 4 วัน: ปีงบ 69 = 2, ปีงบ 70 = 2
  const sick = rec({ type: 'SICK', startDate: '2026-10-05', endDate: '2026-10-06' });        // 2 วัน
  const half = rec({ type: 'PERSONAL', startDate: '2026-11-10', endDate: '2026-11-10', period: 'MORNING' }); // 0.5 วัน
  const r2 = rec({ type: 'SICK', startDate: '2027-04-05', endDate: '2027-04-05' });          // รอบที่ 2
  const pend = ok(sys.api(t.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-12', endDate: '2026-11-12' })).leave;
  sys.at('2026-11-09 08:45:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));              // มาสาย
  sys.at('2026-11-09 08:10:00'); ok(sys.api(t2.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-11 18:00:00');                                                              // 11 พ.ย. ไม่มา = ขาดงาน
  return { sys, t, t2, cross, sick, half, r2, pend };
}

test('V08', 'สถิติการลาของฉัน: แยกรอบการประเมิน/ทั้งปีงบประมาณ, ใบลาคร่อมปีงบนับเฉพาะส่วนในปี, ไม่นับใบลารออนุมัติ, นับมาสาย/ขาดงาน', () => {
  const { sys, t } = leaveFixture();
  const st = ok(sys.api(t.token, 'leave.myStats', {}));
  assert.strictEqual(st.fiscalYear, 2570); assert.deepStrictEqual(st.options, [2570, 2569, 2568]);
  const [r1, r2, all] = st.rounds;
  assert.deepStrictEqual([r1.from, r1.to, r2.from, r2.to, all.from, all.to], ['2026-10-01', '2027-03-31', '2027-04-01', '2027-09-30', '2026-10-01', '2027-09-30']);
  assert.deepStrictEqual(r1.leaves.SICK, { times: 2, days: 4 });
  assert.deepStrictEqual(r1.leaves.PERSONAL, { times: 1, days: 0.5 });
  assert.deepStrictEqual(r2.leaves.SICK, { times: 1, days: 1 });
  assert.deepStrictEqual(all.leaves.SICK, { times: 3, days: 5 });
  assert.strictEqual(st.pending, 1);
  assert.strictEqual(r1.late, 1); assert.strictEqual(r1.absent, 1); assert.strictEqual(r2.late, 0);
  assert.ok(r1.current && !r2.started);
  const prev = ok(sys.api(t.token, 'leave.myStats', { fiscalYear: 2569 }));
  assert.deepStrictEqual(prev.rounds[2].leaves.SICK, { times: 1, days: 2 }); // 29–30 ก.ย. 69
  assert.strictEqual(ok(sys.api(t.token, 'leave.myStats', { fiscalYear: 'x' })).fiscalYear, 2570);
});

test('V09', 'ลาคลอดบุตรนับวันต่อเนื่อง (รวมวันหยุด) และไม่มีลาครึ่งวัน; ลาป่วยยังนับเฉพาะวันทำการ', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const m = ok(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t.id, type: 'MATERNITY', startDate: '2026-11-14', endDate: '2026-11-15' })).leave; // ส.–อา.
  assert.strictEqual(m.days, 2); assert.strictEqual(m.period, 'FULL');
  const h = ok(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t.id, type: 'MATERNITY', startDate: '2026-11-20', endDate: '2026-11-20', period: 'MORNING' })).leave;
  assert.strictEqual(h.period, 'FULL'); assert.strictEqual(h.days, 1);
  expectErr(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t.id, type: 'SICK', startDate: '2026-11-21', endDate: '2026-11-22' }), 'VALIDATION'); // ส.–อา. ล้วน
});

test('V10', 'พิมพ์ใบลา: ข้อมูลตามแบบราชการ (ลามาแล้ว/ครั้งนี้/รวม, ครั้งสุดท้าย, ผู้ลงนาม), แบบลาพักผ่อน, สิทธิ์การเข้าถึง', () => {
  const { sys, t, t2, half } = leaveFixture();
  ok(sys.api(sys.admin, 'settings.save', { values: { DIRECTOR_NAME: 'นายสมชาย ใจดี', SCHOOL_AFFILIATION: 'สพป.เชียงใหม่ เขต 1' } }));
  const lv = ok(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-16', endDate: '2026-11-16', reason: 'ไข้หวัด' })).leave;
  assert.strictEqual(lv.printable, true);
  const f = ok(sys.api(t.token, 'leave.form', { leaveId: lv.leaveId }));
  assert.strictEqual(f.form, 'GENERAL'); assert.strictEqual(f.title, 'แบบใบลาป่วย ลาคลอดบุตร ลากิจส่วนตัว');
  assert.strictEqual(f.subject, 'ขอลาป่วย'); assert.strictEqual(f.to, 'ผู้อำนวยการโรงเรียนวัดเสาหิน');
  assert.strictEqual(f.fullName, 'นางสาวครู ทดสอบที่หนึ่ง'); assert.strictEqual(f.position, 'ครู');
  assert.strictEqual(f.affiliation, 'โรงเรียนวัดเสาหิน สพป.เชียงใหม่ เขต 1');
  assert.strictEqual(f.reason, 'ไข้หวัด'); assert.strictEqual(f.startLabel, '16 พฤศจิกายน 2569'); assert.strictEqual(f.days, 1);
  assert.strictEqual(f.fiscalYear, 2570);
  assert.deepStrictEqual(f.stats.map(x => [x.type, x.before, x.now, x.total]), [['SICK', 4, 1, 5], ['PERSONAL', 0.5, null, 0.5], ['MATERNITY', 0, null, 0]]);
  assert.strictEqual(f.last.type, 'PERSONAL'); assert.strictEqual(f.last.days, 0.5); assert.strictEqual(f.last.startLabel, '10 พฤศจิกายน 2569');
  assert.deepStrictEqual(f.director, { name: 'นายสมชาย ใจดี', position: 'ผู้อำนวยการโรงเรียนวัดเสาหิน' });
  assert.strictEqual(f.writtenYear, 2569); assert.strictEqual(f.writtenMonth, 'พฤศจิกายน');
  // ใบลาพักผ่อน
  const vac = ok(sys.api(t.token, 'leave.submit', { type: 'VACATION', startDate: '2026-12-14', endDate: '2026-12-15' })).leave;
  const fv = ok(sys.api(t.token, 'leave.form', { leaveId: vac.leaveId }));
  assert.strictEqual(fv.form, 'VACATION'); assert.strictEqual(fv.subject, 'ขอลาพักผ่อน');
  assert.deepStrictEqual(fv.stats.map(x => [x.type, x.before, x.now, x.total]), [['VACATION', 0, 2, 2]]);
  // ผู้ดูแลพิมพ์ให้ได้ / ผู้อื่นไม่ได้
  ok(sys.api(sys.admin, 'leave.form', { leaveId: lv.leaveId }));
  expectErr(sys.api(t2.token, 'leave.form', { leaveId: lv.leaveId }), 'FORBIDDEN');
  assert.ok(records(sys, 'AuditLogs').some(a => a.Action === 'ACCESS_DENIED' && a.TargetID === lv.leaveId));
  expectErr(sys.api(t.token, 'leave.form', { leaveId: 'LV-NOPE' }), 'NOT_FOUND');
  // ไปราชการ/ใบลาที่ยกเลิก พิมพ์ไม่ได้
  const off = ok(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t.id, type: 'OFFICIAL', startDate: '2026-11-18', endDate: '2026-11-18' })).leave;
  assert.strictEqual(off.printable, false);
  expectErr(sys.api(t.token, 'leave.form', { leaveId: off.leaveId }), 'VALIDATION');
  ok(sys.api(t.token, 'leave.cancel', { leaveId: lv.leaveId }));
  expectErr(sys.api(t.token, 'leave.form', { leaveId: lv.leaveId }), 'VALIDATION');
  void half;
});

test('V12', 'บันทึกไปราชการ/อบรมให้หลายคนพร้อมกัน: บันทึกทีละคนตามขั้นตอนปกติ (Audit ครบ), ข้ามคนที่มีใบลาซ้อน/ปิดบัญชีพร้อมเหตุผล, ของตนเองรออนุมัติ, ข้อมูลผิดแจ้งทันที', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t1 = addTeacher(sys, 1), t2 = addTeacher(sys, 2), t3 = addTeacher(sys, 3), t4 = addTeacher(sys, 4), ex = addTeacher(sys, 5, 'EXECUTIVE');
  ok(sys.api(t3.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-12', endDate: '2026-11-12' }));   // ซ้อนช่วง
  ok(sys.api(sys.admin, 'emp.setStatus', { employeeId: t4.id, status: 'INACTIVE' }));                        // ปิดบัญชี
  const base = { type: 'OFFICIAL', startDate: '2026-11-12', endDate: '2026-11-13', reason: 'อบรมเชิงปฏิบัติการ ณ สพป.' };
  const r = ok(sys.api(ex.token, 'leave.adminCreateMany', Object.assign({ employeeIds: [t1.id, t2.id, t3.id, t4.id, ex.id, t1.id] }, base)));
  assert.deepStrictEqual(r.created.map(c => [c.employeeId, c.status, c.days]), [[t1.id, 'APPROVED', 2], [t2.id, 'APPROVED', 2], [ex.id, 'PENDING', 2]]);
  assert.deepStrictEqual(r.skipped.map(x => x.employeeId), [t3.id, t4.id]);
  assert.ok(/ใบลาในช่วงวันที่นี้อยู่แล้ว/.test(r.skipped[0].reason) && /ไม่ได้อยู่ในสถานะใช้งาน/.test(r.skipped[1].reason), JSON.stringify(r.skipped));
  assert.ok(/บันทึกแล้ว 3 คน/.test(r.message) && /รออนุมัติ 1 คน/.test(r.message) && /ข้าม 2 คน/.test(r.message), r.message);
  assert.strictEqual(records(sys, 'AuditLogs').filter(a => a.Action === 'LEAVE_RECORD_BY_ADMIN').length, 3);
  assert.strictEqual(records(sys, 'LeaveRequests').filter(l => l.LeaveType === 'OFFICIAL' && l.Reason === base.reason).length, 3);
  // ข้อมูลที่ผิดเหมือนกันทุกคน → แจ้งทันที ไม่ข้ามทีละคน
  const bad = expectErr(sys.api(ex.token, 'leave.adminCreateMany', { employeeIds: [t2.id], type: 'OFFICIAL', startDate: '2026-11-14', endDate: '2026-11-15' }), 'VALIDATION');
  assert.ok(/วันหยุดทั้งหมด/.test(bad.error), bad.error);
  expectErr(sys.api(ex.token, 'leave.adminCreateMany', Object.assign({ employeeIds: [] }, base)), 'VALIDATION');
  expectErr(sys.api(ex.token, 'leave.adminCreateMany', Object.assign({ employeeIds: Array.from({ length: 61 }, (_, i) => 'EMP-' + i) }, base)), 'VALIDATION');
  expectErr(sys.api(t1.token, 'leave.adminCreateMany', Object.assign({ employeeIds: [t2.id] }, base)), 'FORBIDDEN');
});

test('V01', 'ยื่นใบลา: ตรวจสอบข้อมูล (วันที่, ครึ่งวัน, เหตุผล, วันหยุดล้วน, ไฟล์ปลอม)', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const base = { type: 'PERSONAL', startDate: '2026-11-11', endDate: '2026-11-11', reason: 'ธุระส่วนตัว' };
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { type: 'XXX' })), 'VALIDATION');
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { endDate: '2026-11-10' })), 'VALIDATION');
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { endDate: '2026-11-12', period: 'MORNING' })), 'VALIDATION');
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { type: 'OTHER' })), 'VALIDATION'); // อื่น ๆ ต้องพิมพ์ประเภท
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { startDate: '2028-12-01', endDate: '2028-12-01' })), 'VALIDATION'); // ล่วงหน้าเกิน 2 ปี
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { reason: 'x'.repeat(501) })), 'VALIDATION');
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { startDate: '2026-11-14', endDate: '2026-11-15' })), 'VALIDATION');
  const fake = { name: 'a.pdf', mimeType: 'application/pdf', data: Buffer.from('MZ-not-a-pdf').toString('base64') };
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { attachment: fake })), 'VALIDATION');
  const exe = { name: 'a.exe', mimeType: 'application/x-msdownload', data: 'TVo=' };
  expectErr(sys.api(t.token, 'leave.submit', Object.assign({}, base, { attachment: exe })), 'VALIDATION');
  assert.strictEqual(records(sys, 'LeaveRequests').length, 0);
});

test('V02', 'ยื่นใบลาสำเร็จ: นับเฉพาะวันทำการ, ลาซ้อนช่วงเดิมไม่ได้, ยกเลิกเองได้เมื่อรออนุมัติ', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const lv = ok(sys.api(t.token, 'leave.submit', { type: 'VACATION', startDate: '2026-11-12', endDate: '2026-11-17', reason: 'พักผ่อนประจำปี' })).leave;
  assert.strictEqual(lv.days, 4); // พฤ ศ จ อ (เว้น ส-อา)
  expectErr(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-16', endDate: '2026-11-16', reason: 'ป่วย' }), 'DUPLICATE');
  const half = ok(sys.api(t.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-18', endDate: '2026-11-18', period: 'MORNING', reason: 'ไปธนาคาร' })).leave;
  assert.strictEqual(half.days, 0.5);
  ok(sys.api(t.token, 'leave.cancel', { leaveId: lv.leaveId }));
  expectErr(sys.api(t.token, 'leave.cancel', { leaveId: lv.leaveId }), 'VALIDATION');
});

test('V03', 'อนุมัติใบลา: อนุมัติของตนเองไม่ได้, ผู้บริหารอนุมัติได้, แสดงในรายงานเป็น "ลา", ยกเลิกการอนุมัติได้', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const ex = addTeacher(sys, 2, 'EXECUTIVE');
  const own = ok(sys.api(ex.token, 'leave.submit', { type: 'OFFICIAL', startDate: '2026-11-09', endDate: '2026-11-09', reason: 'ประชุมเขตพื้นที่' })).leave;
  expectErr(sys.api(ex.token, 'leave.review', { leaveId: own.leaveId, decision: 'APPROVE' }), 'FORBIDDEN');
  ok(sys.api(sys.admin, 'leave.review', { leaveId: own.leaveId, decision: 'APPROVE' }));
  const lv = ok(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-09', endDate: '2026-11-09', reason: 'มีไข้' })).leave;
  expectErr(sys.api(ex.token, 'leave.review', { leaveId: lv.leaveId, decision: 'REJECT' }), 'VALIDATION'); // ต้องมีเหตุผล
  ok(sys.api(ex.token, 'leave.review', { leaveId: lv.leaveId, decision: 'APPROVE', note: 'อนุญาต' }));
  expectErr(sys.api(ex.token, 'leave.review', { leaveId: lv.leaveId, decision: 'APPROVE' }), 'VALIDATION');
  sys.at('2026-11-09 17:00:00');
  const rep = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' }));
  const row = rep.tables[0].rows.find(r => r.employeeId === t.id);
  assert.strictEqual(row.statusCode, 'LEAVE'); assert.ok(/ลาป่วย/.test(row.note));
  ok(sys.api(sys.admin, 'leave.review', { leaveId: lv.leaveId, decision: 'REVOKE', note: 'บันทึกผิดวัน' }));
  const rep2 = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' }));
  assert.strictEqual(rep2.tables[0].rows.find(r => r.employeeId === t.id).statusCode, 'ABSENT');
  assert.ok(records(sys, 'AuditLogs').some(l => l.Action === 'LEAVE_REVOKE'));
});

test('V04', 'ลาครึ่งวันเช้า: มาสายไม่นับสาย', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const lv = ok(sys.api(t.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-09', endDate: '2026-11-09', period: 'MORNING', reason: 'ไปราชการส่วนตัว' })).leave;
  ok(sys.api(sys.admin, 'leave.review', { leaveId: lv.leaveId, decision: 'APPROVE' }));
  sys.at('2026-11-09 12:30:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  const d = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.strictEqual(d.today.row.status, 'PRESENT'); assert.strictEqual(d.month.totals.late, 0); assert.strictEqual(d.month.totals.leaveDays, 0.5);
});

test('V05', 'ลาแบบง่าย: ย้อนหลังนานได้, ไม่ต้องใส่เหตุผล, ลาคลอด 90 วัน, "อื่น ๆ" พิมพ์ประเภทเองและแสดงในรายงาน', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), m = addTeacher(sys, 2);
  const old = ok(sys.api(t.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-03-02', endDate: '2026-03-02' })).leave; // ย้อนหลัง ~8 เดือน ไม่มีเหตุผล
  assert.strictEqual(old.status, 'PENDING'); assert.strictEqual(old.reason, '');
  const mat = ok(sys.api(m.token, 'leave.submit', { type: 'MATERNITY', startDate: '2026-12-01', endDate: '2027-02-28' })).leave;
  assert.strictEqual(mat.typeLabel, 'ลาคลอดบุตร'); assert.strictEqual(mat.days, 90); // ลาคลอดบุตรนับวันต่อเนื่อง (รวมวันหยุด)
  const other = ok(sys.api(t.token, 'leave.submit', { type: 'OTHER', typeDetail: 'ลาอุปสมบท', startDate: '2026-11-09', endDate: '2026-11-09' })).leave;
  assert.strictEqual(other.typeLabel, 'ลาอุปสมบท');
  ok(sys.api(sys.admin, 'leave.review', { leaveId: other.leaveId, decision: 'APPROVE' }));
  sys.at('2026-11-09 17:00:00');
  const row = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' })).tables[0].rows.find(r => r.employeeId === t.id);
  assert.strictEqual(row.statusCode, 'LEAVE'); assert.ok(row.note.includes('ลาอุปสมบท'), row.note);
  assert.strictEqual(records(sys, 'LeaveRequests').find(r => r.LeaveID === other.leaveId).TypeDetail, 'ลาอุปสมบท');
});

test('V06', 'ผู้ดูแล/ผู้บริหารบันทึกการลาให้บุคลากร → อนุมัติทันที; บันทึกให้ตนเอง → รอผู้อื่นอนุมัติ; บุคลากรทั่วไปทำไม่ได้', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1), ex = addTeacher(sys, 2, 'EXECUTIVE');
  const r = ok(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t.id, type: 'SICK', startDate: '2026-11-09', endDate: '2026-11-09' }));
  assert.strictEqual(r.leave.status, 'APPROVED'); assert.ok(/อนุมัติแล้ว/.test(r.message));
  const rec = records(sys, 'LeaveRequests')[0];
  assert.strictEqual(rec.RecordedBy, 'นายผู้ดูแล ระบบโรงเรียน'); assert.strictEqual(rec.ReviewedByName, 'นายผู้ดูแล ระบบโรงเรียน');
  assert.strictEqual(ok(sys.api(t.token, 'leave.my', {}))[0].cancellable, false); // ครูยกเลิกใบลาที่อนุมัติแล้วเองไม่ได้
  expectErr(sys.api(t.token, 'leave.cancel', { leaveId: r.leave.leaveId }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t.id, type: 'PERSONAL', startDate: '2026-11-09', endDate: '2026-11-09' }), 'DUPLICATE');
  ok(sys.api(ex.token, 'leave.adminCreate', { employeeId: t.id, type: 'OFFICIAL', startDate: '2026-11-10', endDate: '2026-11-11' }));
  const selfRec = ok(sys.api(ex.token, 'leave.adminCreate', { employeeId: ex.id, type: 'PERSONAL', startDate: '2026-11-12', endDate: '2026-11-12' }));
  assert.strictEqual(selfRec.leave.status, 'PENDING');
  expectErr(sys.api(t.token, 'leave.adminCreate', { employeeId: t.id, type: 'SICK', startDate: '2026-11-13', endDate: '2026-11-13' }), 'FORBIDDEN');
  assert.ok(records(sys, 'AuditLogs').some(l => l.Action === 'LEAVE_RECORD_BY_ADMIN'));
  sys.at('2026-11-09 17:00:00');
  assert.strictEqual(ok(sys.api(sys.admin, 'admin.overview', {})).counts.leave, 1);
});

test('V07', 'ตั้งค่า "การลาไม่ต้องรออนุมัติ": ครูกดยืนยันแล้วมีผลทันที และยกเลิกเองได้', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  ok(sys.api(sys.admin, 'settings.save', { values: { LEAVE_REQUIRES_APPROVAL: false } }));
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).settings.leaveRequiresApproval, false);
  const r = ok(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-09', endDate: '2026-11-09' }));
  assert.strictEqual(r.leave.status, 'APPROVED'); assert.strictEqual(r.leave.reviewedByName, 'อนุมัติอัตโนมัติ'); assert.strictEqual(r.leave.cancellable, true);
  assert.ok(/บันทึกการลาเรียบร้อย/.test(r.message));
  sys.at('2026-11-09 17:00:00');
  assert.strictEqual(ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' })).tables[0].rows.find(x => x.employeeId === t.id).statusCode, 'LEAVE');
  ok(sys.api(t.token, 'leave.cancel', { leaveId: r.leave.leaveId }));
  assert.strictEqual(ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' })).tables[0].rows.find(x => x.employeeId === t.id).statusCode, 'ABSENT');
});

test('D02', 'แจ้งเตือนเมื่อพื้นที่ Google Drive ใกล้เต็ม (≥ 85%) — ระบบจำค่าพื้นที่ไว้ 30 นาที (เรียก Drive ช้า) แต่หน้าสถานะระบบ/การสำรองข้อมูลตรวจค่าล่าสุดเสมอ', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  assert.ok(!ok(sys.api(sys.admin, 'admin.overview', {})).warnings.some(w => /Google Drive/.test(w)));
  sys.env.state.storageUsed = 14 * 1024 ** 3;
  assert.strictEqual(ok(sys.api(sys.admin, 'sys.status', {})).storage.percent, 93);            // ตรวจค่าล่าสุด
  sys.at('2026-11-09 07:31:00');                                                                // พ้น 30 นาที
  const w = ok(sys.api(sys.admin, 'admin.overview', {})).warnings.find(x => /Google Drive/.test(x));
  assert.ok(w && /93%/.test(w), w);
  assert.strictEqual(ok(sys.api(sys.admin, 'settings.get', {})).storage.percent, 93);
});

/* ================================================================== CORRECTION */
test('K01', 'คำร้องแก้ไขเวลา: ตรวจสอบวันที่อนาคต/ย้อนหลังเกินกำหนด/เวลาผิด/ซ้ำ', () => {
  const sys = newSystem({ now: '2026-11-12 07:00:00' });
  const t = addTeacher(sys, 1);
  sys.at('2026-11-20 10:00:00');
  const base = { date: '2026-11-19', type: 'IN', time: '07:45', reason: 'โทรศัพท์แบตหมด' };
  expectErr(sys.api(t.token, 'corr.submit', Object.assign({}, base, { date: '2026-11-21' })), 'VALIDATION');
  expectErr(sys.api(t.token, 'corr.submit', Object.assign({}, base, { date: '2026-11-11' })), 'VALIDATION'); // ก่อนวันอนุมัติบัญชี
  ok(sys.api(sys.admin, 'settings.save', { values: { CORRECTION_MAX_DAYS: '3' } }));
  expectErr(sys.api(t.token, 'corr.submit', Object.assign({}, base, { date: '2026-11-16' })), 'VALIDATION'); // ย้อนหลังเกิน 3 วัน
  expectErr(sys.api(t.token, 'corr.submit', Object.assign({}, base, { time: '25:00' })), 'VALIDATION');
  expectErr(sys.api(t.token, 'corr.submit', Object.assign({}, base, { type: 'MID' })), 'VALIDATION');
  expectErr(sys.api(t.token, 'corr.submit', Object.assign({}, base, { date: '2026-11-20', time: '11:00' })), 'VALIDATION');
  expectErr(sys.api(t.token, 'corr.submit', Object.assign({}, base, { reason: 'ลืม' })), 'VALIDATION');
  ok(sys.api(t.token, 'corr.submit', base));
  expectErr(sys.api(t.token, 'corr.submit', base), 'DUPLICATE');
});

test('K02', 'อนุมัติคำร้อง (ไม่มีรายการเดิม): สร้างรายการ CORRECTION + ปรับสรุปรายวัน + คำนวณสาย', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-10 09:00:00');
  const rq = ok(sys.api(t.token, 'corr.submit', { date: '2026-11-09', type: 'IN', time: '08:45', reason: 'ลืมกดลงเวลา มีพยาน' })).request;
  expectErr(sys.api(t.token, 'corr.review', { requestId: rq.requestId, decision: 'APPROVE' }), 'FORBIDDEN');
  ok(sys.api(sys.admin, 'corr.review', { requestId: rq.requestId, decision: 'APPROVE', note: 'ตรวจสอบแล้ว' }));
  const log = records(sys, 'AttendanceLogs')[0];
  assert.strictEqual(log.Source, 'CORRECTION'); assert.strictEqual(log.RefID, rq.requestId); assert.strictEqual(log.Status, 'LATE');
  const sum = records(sys, 'DailySummary')[0];
  assert.strictEqual(sum.CheckInTime, '08:45:00'); assert.strictEqual(sum.Corrected, true); assert.strictEqual(sum.LateMinutes, 45);
});

test('K03', 'อนุมัติคำร้องแทนที่รายการเดิม: รายการเดิมไม่ถูกลบ (IsActive=FALSE + SupersededBy) และ Audit Log เก็บข้อมูลก่อน/หลัง', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:50:00'); const orig = ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 12:00:00'); ok(sys.api(t.token, 'att.checkOut', INSIDE));
  sys.at('2026-11-09 18:00:00');
  const rq = ok(sys.api(t.token, 'corr.submit', { date: '2026-11-09', type: 'OUT', time: '16:35', reason: 'กดออกงานผิดเวลา ออกจริง 16:35' })).request;
  const list = ok(sys.api(sys.admin, 'corr.adminList', {}));
  assert.strictEqual(list[0].currentOut, '12:00');
  ok(sys.api(sys.admin, 'corr.review', { requestId: rq.requestId, decision: 'APPROVE' }));
  const logs = records(sys, 'AttendanceLogs');
  assert.strictEqual(logs.length, 3);
  const oldOut = logs.find(l => l.Type === 'OUT' && l.Source === 'GPS');
  const newOut = logs.find(l => l.Type === 'OUT' && l.Source === 'CORRECTION');
  assert.strictEqual(oldOut.IsActive, false); assert.strictEqual(oldOut.SupersededBy, newOut.AttendanceID);
  assert.strictEqual(logs.find(l => l.AttendanceID === orig.attendanceId).IsActive, true);
  const sum = records(sys, 'DailySummary')[0];
  assert.strictEqual(sum.CheckOutTime, '16:35:00'); assert.strictEqual(sum.EarlyLeave, false);
  const aud = records(sys, 'AuditLogs').find(l => l.Action === 'CORRECTION_APPROVE');
  const det = JSON.parse(aud.Details);
  assert.strictEqual(det.oldRecord.time, '12:00:00'); assert.strictEqual(det.newRecord.time, '16:35:00');
  const cr = records(sys, 'CorrectionRequests')[0];
  assert.strictEqual(cr.OldAttendanceID, oldOut.AttendanceID); assert.strictEqual(cr.NewAttendanceID, newOut.AttendanceID);
});

test('K05', 'ลืมลงเวลาเข้าวันนี้ → ยื่นคำร้อง → ลงเวลาออกได้ (ไม่มีเวลาเข้า) → อนุมัติเวลาเข้า → วันนั้น "มาปฏิบัติงาน" ไม่สาย', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 10:05:00');
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).pending.todayIn, false);
  expectErr(sys.api(t.token, 'att.checkOut', {}), 'NO_CHECKIN'); // ยังไม่ได้ยื่นคำร้อง → ลงเวลาออกไม่ได้
  ok(sys.api(t.token, 'corr.submit', { date: '2026-11-09', type: 'IN', time: '07:45', reason: 'มาถึงแล้วลืมกดลงเวลา' }));
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).pending.todayIn, true);
  sys.at('2026-11-09 16:40:00');
  ok(sys.api(t.token, 'att.checkOut', {}));
  let row = records(sys, 'DailySummary').find(r => r.EmployeeID === t.id && r.Date === '2026-11-09');
  assert.ok(!row.CheckInTime && row.CheckOutTime.startsWith('16:40'));
  const cr = ok(sys.api(sys.admin, 'corr.adminList', { status: 'PENDING' }))[0];
  ok(sys.api(sys.admin, 'corr.review', { requestId: cr.requestId, decision: 'APPROVE' }));
  row = records(sys, 'DailySummary').find(r => r.EmployeeID === t.id && r.Date === '2026-11-09');
  assert.ok(row.CheckInTime.startsWith('07:45') && row.CheckOutTime.startsWith('16:40') && row.IsLate === false, JSON.stringify(row));
  sys.at('2026-11-09 18:00:00');
  const rep = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' })).tables[0].rows.find(r => r.employeeId === t.id);
  assert.strictEqual(rep.statusCode, 'PRESENT');
});

test('K06', 'ผู้บริหาร/ผู้ดูแล "บันทึกเวลาแทน" ครูที่ลืมลงเวลา: มีผลทันที, เก็บรายการเดิม, บันทึก Audit; บันทึกให้ตนเอง/บุคลากรทั่วไป/วันอนาคต/คำร้องซ้ำ ไม่ได้', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), ex = addTeacher(sys, 2, 'EXECUTIVE'), t3 = addTeacher(sys, 3);
  sys.at('2026-11-09 09:10:00');
  ok(sys.api(t.token, 'att.checkIn', INSIDE)); // สาย 09:10 (จริง ๆ มาถึง 07:40 แต่ลืมกด)
  sys.at('2026-11-09 17:30:00');
  let ov = ok(sys.api(sys.admin, 'admin.overview', {}));
  assert.strictEqual(ov.today.find(r => r.employeeId === t.id).missingOut, true);
  const r1 = ok(sys.api(ex.token, 'corr.adminCreate', { employeeId: t.id, date: '2026-11-09', type: 'IN', time: '07:40', reason: 'ครูแจ้งว่ามาถึงแล้วลืมกด' }));
  assert.ok(/เรียบร้อย/.test(r1.message));
  assert.strictEqual(r1.request.status, 'APPROVED'); assert.ok(r1.request.recordedBy);
  ok(sys.api(sys.admin, 'corr.adminCreate', { employeeId: t.id, date: '2026-11-09', type: 'OUT', time: '16:35', reason: 'ลืมกดลงเวลาออก' }));
  const row = records(sys, 'DailySummary').find(r => r.EmployeeID === t.id && r.Date === '2026-11-09');
  assert.ok(row.CheckInTime.startsWith('07:40') && row.CheckOutTime.startsWith('16:35') && row.IsLate === false && row.Corrected === true, JSON.stringify(row));
  const logs = records(sys, 'AttendanceLogs').filter(l => l.EmployeeID === t.id);
  assert.ok(logs.some(l => l.Time.startsWith('09:10') && l.IsActive === false && l.SupersededBy), 'รายการเดิมเก็บไว้ (ไม่ลบ)');
  assert.strictEqual(logs.filter(l => l.Source === 'CORRECTION' && l.IsActive).length, 2);
  const crs = records(sys, 'CorrectionRequests');
  assert.ok(crs.every(c => c.Status === 'APPROVED' && c.RecordedBy && c.RecordedBy !== 'SELF'));
  assert.strictEqual(records(sys, 'AuditLogs').filter(a => a.Action === 'CORRECTION_RECORD_BY_ADMIN').length, 2);
  const mine = ok(sys.api(t.token, 'corr.my', {}));
  assert.ok(mine.length === 2 && mine.every(c => c.recordedBy));
  // ข้อห้าม
  expectErr(sys.api(sys.admin, 'corr.adminCreate', { employeeId: records(sys, 'Employees').find(e => e.Username === 'admin.saohin').EmployeeID, date: '2026-11-09', type: 'IN', time: '07:30', reason: 'ทดสอบ' }), 'FORBIDDEN');
  expectErr(sys.api(t3.token, 'corr.adminCreate', { employeeId: t.id, date: '2026-11-09', type: 'IN', time: '07:30', reason: 'ทดสอบ' }), 'FORBIDDEN');
  expectErr(sys.api(sys.admin, 'corr.adminCreate', { employeeId: t3.id, date: '2026-11-10', type: 'IN', time: '07:30', reason: 'ทดสอบ' }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'corr.adminCreate', { employeeId: t3.id, date: '2026-11-09', type: 'IN', time: '07:30', reason: '' }), 'VALIDATION');
  ok(sys.api(t3.token, 'corr.submit', { date: '2026-11-09', type: 'IN', time: '07:50', reason: 'ลืมกดลงเวลาเข้า' }));
  expectErr(sys.api(sys.admin, 'corr.adminCreate', { employeeId: t3.id, date: '2026-11-09', type: 'IN', time: '07:50', reason: 'ครูแจ้ง' }), 'DUPLICATE');
});

test('K04', 'คำร้องเวลาออกก่อนเวลาเข้า → อนุมัติไม่ได้; ไม่อนุมัติต้องระบุเหตุผล', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 08:00:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 20:00:00');
  const rq = ok(sys.api(t.token, 'corr.submit', { date: '2026-11-09', type: 'OUT', time: '07:30', reason: 'ทดสอบเวลาออกก่อนเข้า' })).request;
  expectErr(sys.api(sys.admin, 'corr.review', { requestId: rq.requestId, decision: 'APPROVE' }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'corr.review', { requestId: rq.requestId, decision: 'REJECT' }), 'VALIDATION');
  ok(sys.api(sys.admin, 'corr.review', { requestId: rq.requestId, decision: 'REJECT', note: 'เวลาไม่ถูกต้อง' }));
  assert.strictEqual(records(sys, 'CorrectionRequests')[0].Status, 'REJECTED');
});

/* ================================================================== ADMIN */
test('M01', 'Admin เพิ่มสมาชิกเอง: รหัสผ่านชั่วคราวสุ่ม, บังคับเปลี่ยน, ตรวจข้อมูลซ้ำ', () => {
  const sys = newSystem();
  const r = ok(sys.api(sys.admin, 'emp.create', { fullName: 'นายภารโรง ใจดี', staffCode: 'S100', position: 'เจ้าหน้าที่อื่น ๆ', username: 'janitor', role: 'USER' }));
  assert.ok(r.tempPassword.length === 12);
  expectErr(sys.api(sys.admin, 'emp.create', { fullName: 'นายอื่น ทดสอบ', staffCode: 's100', position: 'ครู', username: 'other' }), 'DUPLICATE');
  const d = ok(sys.login('janitor', r.tempPassword));
  assert.strictEqual(d.mustChangePassword, true);
  const r2 = ok(sys.api(sys.admin, 'emp.create', { fullName: 'นายสอง ทดสอบ', staffCode: 'S101', position: 'ครู', username: 'teacher.two' }));
  assert.notStrictEqual(r.tempPassword, r2.tempPassword);
});

test('M02', 'แก้ไขข้อมูล/เปลี่ยนประเภทผู้ใช้/ป้องกันแก้ไขตนเองและต้องเหลือ Admin อย่างน้อย 1 คน', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const me = records(sys, 'Employees').find(e => e.Username === 'admin.saohin');
  expectErr(sys.api(sys.admin, 'emp.setStatus', { employeeId: me.EmployeeID, status: 'INACTIVE' }), 'FORBIDDEN');
  expectErr(sys.api(sys.admin, 'emp.setRole', { employeeId: me.EmployeeID, role: 'USER' }), 'FORBIDDEN');
  ok(sys.api(sys.admin, 'emp.update', { employeeId: t.id, fullName: 'นางสาวครู แก้ไขชื่อ', staffCode: 'T001', position: 'บุคลากรทางการศึกษา', username: 'teacher1' }));
  expectErr(sys.api(sys.admin, 'emp.update', { employeeId: t.id, fullName: 'นางสาวครู แก้ไขชื่อ', staffCode: 'ADM001', position: 'ครู', username: 'teacher1' }), 'DUPLICATE');
  ok(sys.api(sys.admin, 'emp.setRole', { employeeId: t.id, role: 'ADMIN' }));
  ok(sys.api(t.token, 'emp.list', {})); // สิทธิ์ใหม่มีผลทันที
  ok(sys.api(t.token, 'emp.setRole', { employeeId: me.EmployeeID, role: 'USER' }));
  expectErr(sys.api(t.token, 'emp.setRole', { employeeId: t.id, role: 'USER' }), 'FORBIDDEN');
  const aud = records(sys, 'AuditLogs').filter(l => l.Action === 'EMPLOYEE_ROLE_CHANGE');
  assert.strictEqual(aud.length, 2);
});

test('M03', 'ลบบัญชี: มีประวัติลงเวลาลบไม่ได้ (ให้ปิดใช้งาน), ไม่มีประวัติลบได้พร้อม Audit', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  expectErr(sys.api(sys.admin, 'emp.delete', { employeeId: t.id }), 'HAS_HISTORY');
  const id2 = ok(sys.register(regForm(2))).reference;
  ok(sys.api(sys.admin, 'emp.delete', { employeeId: id2 }));
  assert.ok(!records(sys, 'Employees').some(e => e.EmployeeID === id2));
  assert.ok(records(sys, 'AuditLogs').some(l => l.Action === 'EMPLOYEE_DELETE' && l.TargetID === id2));
});

test('M04', 'ตั้งค่า: ตรวจค่าผิด, บันทึก Audit ก่อน/หลัง, มีผลทันที (แคชถูกล้าง)', () => {
  const sys = newSystem();
  expectErr(sys.api(sys.admin, 'settings.save', { values: { SCHOOL_LAT: '95' } }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'settings.save', { values: { GEOFENCE_RADIUS_M: '5' } }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'settings.save', { values: { LATE_AFTER_TIME: '07:00' } }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'settings.save', { values: { WORK_DAYS: '' } }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'settings.save', { values: { WORK_END_TIME: '8:00pm' } }), 'VALIDATION');
  ok(sys.api(sys.admin, 'settings.save', { values: { GEOFENCE_RADIUS_M: '300', WORK_DAYS: '1,2,3,4,5,6' } }));
  const g = ok(sys.api(sys.admin, 'settings.get', {}));
  assert.strictEqual(g.values.GEOFENCE_RADIUS_M, '300'); assert.strictEqual(g.values.WORK_DAYS, '1,2,3,4,5,6');
  const aud = JSON.parse(records(sys, 'AuditLogs').filter(l => l.Action === 'SETTINGS_UPDATE').pop().Details);
  assert.deepStrictEqual(aud.changes.map(c => [c.key, c.from, c.to]), [['GEOFENCE_RADIUS_M', '150', '300'], ['WORK_DAYS', '1,2,3,4,5', '1,2,3,4,5,6']]);
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:50:00');
  ok(sys.api(t.token, 'att.checkIn', OUTSIDE)); // รัศมีใหม่ 300 ม. ครอบคลุม ~278 ม.
});

test('M05', 'ปฏิทิน: เพิ่มช่วงวันหยุด, วันหยุดราชการคงที่, ลบรายการ และมีผลกับการนับขาดงาน', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2026-11-11', endDate: '2026-11-12', type: 'SPECIAL_HOLIDAY', title: 'หยุดกีฬาสี' }));
  const fx = ok(sys.api(sys.admin, 'cal.addFixed', { year: 2027 }));
  assert.strictEqual(fx.added, 0, fx.message); // ระบบเพิ่มให้อัตโนมัติตอนติดตั้งแล้ว
  const cal = ok(sys.api(sys.admin, 'cal.list', { year: 2027 }));
  assert.strictEqual(cal.entries.length, 22);
  sys.at('2026-11-13 18:00:00');
  const m = ok(sys.api(sys.admin, 'report.monthly', { year: 2026, month: 11 }));
  const row = m.tables[0].rows.find(r => r.employeeId === t.id);
  assert.strictEqual(row.workdays, 3); assert.strictEqual(row.absent, 3); // 9,10,13 (11-12 หยุด)
  ok(sys.api(sys.admin, 'cal.remove', { date: '2026-11-12' }));
  const m2 = ok(sys.api(sys.admin, 'report.monthly', { year: 2026, month: 11 }));
  assert.strictEqual(m2.tables[0].rows.find(r => r.employeeId === t.id).absent, 4);
});

test('M08', 'วันหยุดราชการไทย: เพิ่มอัตโนมัติปีปัจจุบัน+ปีหน้า (รวมวันหยุดทางพุทธศาสนา/ชดเชย), ลบแล้วไม่เพิ่มกลับเอง, ปีอื่นคำนวณวันหยุดชดเชยให้', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const y26 = ok(sys.api(sys.admin, 'cal.list', { year: 2026 }));
  assert.strictEqual(y26.entries.length, 21); assert.strictEqual(y26.holidayDataComplete, true);
  const byDate = Object.fromEntries(y26.entries.map(e => [e.date, e.title]));
  assert.strictEqual(byDate['2026-03-03'], 'วันมาฆบูชา');
  assert.strictEqual(byDate['2026-06-01'], 'วันหยุดชดเชยวันวิสาขบูชา');
  assert.strictEqual(byDate['2026-07-30'], 'วันเข้าพรรษา');
  assert.strictEqual(byDate['2026-12-07'], 'วันหยุดชดเชยวันชาติและวันพ่อแห่งชาติ');
  const y27 = ok(sys.api(sys.admin, 'cal.list', { year: 2027 }));
  assert.ok(y27.entries.some(e => e.date === '2027-10-25' && /ชดเชยวันปิยมหาราช/.test(e.title)));
  assert.ok(/รอมติ ครม/.test(y27.holidayNote));
  // ผู้ดูแลลบวันหยุดออก (เช่น โรงเรียนเปิดสอน) → งานรายคืนไม่เพิ่มกลับมาเอง
  ok(sys.api(sys.admin, 'cal.remove', { date: '2026-12-31' }));
  ok(sys.api(sys.admin, 'sys.runMaintenance', {}));
  assert.ok(!ok(sys.api(sys.admin, 'cal.list', { year: 2026 })).entries.some(e => e.date === '2026-12-31'));
  // แต่กดปุ่มเพิ่มวันหยุดราชการไทยเองได้
  assert.strictEqual(ok(sys.api(sys.admin, 'cal.addFixed', { year: 2026 })).added, 1);
  // ปีที่ยังไม่มีข้อมูลครบ: วันที่คงที่ + วันหยุดชดเชยที่คำนวณ (2030: 6 และ 13 เม.ย. ตรงวันเสาร์)
  const r30 = ok(sys.api(sys.admin, 'cal.addFixed', { year: 2030 }));
  assert.strictEqual(r30.complete, false); assert.ok(/วันหยุดทางพุทธศาสนา/.test(r30.message));
  const d30 = Object.fromEntries(ok(sys.api(sys.admin, 'cal.list', { year: 2030 })).entries.map(e => [e.date, e.title]));
  assert.strictEqual(d30['2030-04-08'], 'วันหยุดชดเชยวันจักรี');
  assert.strictEqual(d30['2030-04-16'], 'วันหยุดชดเชยวันสงกรานต์');
  assert.strictEqual(d30['2030-04-17'], 'วันหยุดชดเชยวันสงกรานต์');
  // วันหยุดมีผลกับการนับวันทำงาน/ขาดงาน: 7 ธ.ค. 2569 (ชดเชยวันพ่อ) ไม่นับว่าขาดงาน
  sys.at('2026-12-07 17:00:00');
  const rep = ok(sys.api(sys.admin, 'report.daily', { date: '2026-12-07' }));
  assert.strictEqual(rep.tables[0].rows.find(r => r.employeeId === t.id).statusCode, 'HOLIDAY');
  // ผู้ดูแลเพิ่มวันหยุดของโรงเรียนเองเป็นช่วง และแก้ไขชื่อได้
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2026-12-28', endDate: '2026-12-30', type: 'SPECIAL_HOLIDAY', title: 'ปิดภาคเรียน' }));
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2026-12-30', endDate: '2026-12-30', type: 'SPECIAL_HOLIDAY', title: 'กิจกรรมส่งท้ายปี' }));
  const dec = Object.fromEntries(ok(sys.api(sys.admin, 'cal.list', { year: 2026 })).entries.map(e => [e.date, e.title]));
  assert.strictEqual(dec['2026-12-28'], 'ปิดภาคเรียน'); assert.strictEqual(dec['2026-12-30'], 'กิจกรรมส่งท้ายปี');
});

test('M06', 'Admin Overview: จำนวนรวม/มา/สาย/ลา/ขาด/ยังไม่ลงเวลา/ไม่ครบ/รออนุมัติ', () => {
  const sys = newSystem();
  const a = addTeacher(sys, 1), b = addTeacher(sys, 2), c = addTeacher(sys, 3), d = addTeacher(sys, 4);
  ok(sys.register(regForm(5)));
  const lv = ok(sys.api(c.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-09', endDate: '2026-11-09', reason: 'ป่วย' })).leave;
  ok(sys.api(sys.admin, 'leave.review', { leaveId: lv.leaveId, decision: 'APPROVE' }));
  sys.at('2026-11-09 07:55:00'); ok(sys.api(a.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 09:10:00'); ok(sys.api(b.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 10:00:00');
  let o = ok(sys.api(sys.admin, 'admin.overview', {}));
  assert.strictEqual(o.counts.total, 5); // admin + 4
  assert.strictEqual(o.counts.present, 2); assert.strictEqual(o.counts.late, 1); assert.strictEqual(o.counts.leave, 1);
  assert.strictEqual(o.counts.notYet, 2); assert.strictEqual(o.counts.absent, 0); assert.strictEqual(o.pending.registrations, 1);
  sys.at('2026-11-09 17:00:00');
  o = ok(sys.api(sys.admin, 'admin.overview', {}));
  assert.strictEqual(o.counts.absent, 2); assert.strictEqual(o.counts.incomplete, 2); assert.strictEqual(o.counts.notYet, 0);
  void d;
});

test('M07', 'Audit Log: ดูย้อนหลัง ค้นหา และกรองตามการกระทำ', () => {
  const sys = newSystem();
  addTeacher(sys, 1);
  const all = ok(sys.api(sys.admin, 'audit.list', {}));
  assert.ok(all.length >= 5);
  const reg = ok(sys.api(sys.admin, 'audit.list', { action: 'REGISTRATION_APPROVE' }));
  assert.strictEqual(reg.length, 1);
  assert.ok(ok(sys.api(sys.admin, 'audit.list', { q: 'teacher1' })).length >= 1);
});

/* ================================================================== REPORTS */
function buildMonthScenario(sys) {
  const a = addTeacher(sys, 1), b = addTeacher(sys, 2);
  // จ 9: a ตรงเวลา+ออก, b สาย ไม่ออก
  sys.at('2026-11-09 07:40:00'); ok(sys.api(a.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 08:50:00'); ok(sys.api(b.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 16:40:00'); ok(sys.api(a.token, 'att.checkOut', INSIDE));
  // อ 10: a ตรงเวลา+ออก, b ลา
  const lv = ok(sys.api(b.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-10', endDate: '2026-11-10', reason: 'ธุระ' })).leave;
  ok(sys.api(sys.admin, 'leave.review', { leaveId: lv.leaveId, decision: 'APPROVE' }));
  sys.at('2026-11-10 07:50:00'); ok(sys.api(a.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-10 16:50:00'); ok(sys.api(a.token, 'att.checkOut', INSIDE));
  // พ 11: a ขาด, b ตรงเวลา+ออก
  sys.at('2026-11-11 08:00:00'); ok(sys.api(b.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-11 16:30:00'); ok(sys.api(b.token, 'att.checkOut', INSIDE));
  sys.at('2026-11-12 10:00:00'); // พฤ 12 ยังไม่ถึงเวลาเลิกงาน
  return { a, b };
}

test('P01', 'รายงานรายวัน: มา/สาย/ลา/ขาด/ไม่ลงเวลาออก/ยังไม่ลงเวลา ถูกต้อง', () => {
  const sys = newSystem();
  const { a, b } = buildMonthScenario(sys);
  const r9 = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' }));
  const s = Object.fromEntries(r9.summary.map(x => [x.label, x.value]));
  assert.strictEqual(s['บุคลากรทั้งหมด'], 3); assert.strictEqual(s['มาปฏิบัติงาน'], 2); assert.strictEqual(s['มาสาย'], 1);
  assert.strictEqual(s['ขาดงาน'], 1); /* admin */ assert.strictEqual(s['ไม่ลงเวลาออก'], 1);
  const rb = r9.tables[0].rows.find(r => r.employeeId === b.id);
  assert.strictEqual(rb.statusCode, 'LATE'); assert.strictEqual(rb.lateMinutes, 50); assert.ok(/ไม่ลงเวลาออก/.test(rb.note));
  const ra = r9.tables[0].rows.find(r => r.employeeId === a.id);
  assert.strictEqual(ra.checkIn, '07:40'); assert.strictEqual(ra.checkOut, '16:40'); assert.ok(ra.inMaps.osm);
  const r12 = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-12' }));
  assert.strictEqual(Object.fromEntries(r12.summary.map(x => [x.label, x.value]))['ยังไม่ลงเวลา'], 3);
  expectErr(sys.api(sys.admin, 'report.daily', { date: '2026-12-25' }), 'VALIDATION');
});

test('P02', 'รายงานรายเดือน: สถิติรายบุคคล วันมา/สาย/ลา/ขาด/ไม่ครบ/เวลาเฉลี่ย/ร้อยละ', () => {
  const sys = newSystem();
  const { a, b } = buildMonthScenario(sys);
  const m = ok(sys.api(sys.admin, 'report.monthly', { year: 2026, month: 11 }));
  const ra = m.tables[0].rows.find(r => r.employeeId === a.id), rb = m.tables[0].rows.find(r => r.employeeId === b.id);
  if (process.env.DEBUG) console.log(JSON.stringify([ra, rb]));
  assert.deepStrictEqual([ra.workdays, ra.present, ra.late, ra.leaveDays, ra.absent, ra.incomplete, ra.avgIn, ra.avgOut, ra.rate],
    [3, 2, 0, 0, 1, 0, '07:45', '16:45', 66.7]);
  assert.deepStrictEqual([rb.workdays, rb.present, rb.late, rb.leaveDays, rb.absent, rb.incomplete, rb.avgIn, rb.rate],
    [3, 2, 1, 1, 0, 1, '08:25', 100]);
  assert.strictEqual(m.chart.kind, 'stackedBar');
  const i9 = m.chart.series.labels.indexOf('9'), i10 = m.chart.series.labels.indexOf('10');
  assert.deepStrictEqual([m.chart.series.onTime[i9], m.chart.series.late[i9], m.chart.series.absent[i9]], [1, 1, 1]);
  assert.deepStrictEqual([m.chart.series.onTime[i10], m.chart.series.leave[i10], m.chart.series.absent[i10]], [1, 1, 1]);
  assert.ok(!m.chart.series.labels.includes('7') && !m.chart.series.labels.includes('8')); // เสาร์-อาทิตย์ไม่อยู่ในกราฟ
});

test('P03', 'รายงานรายปี: เปรียบเทียบรายเดือน + สถิติรายบุคคลทั้งปี + ข้อมูลกราฟแนวโน้ม', () => {
  const sys = newSystem();
  buildMonthScenario(sys);
  const y = ok(sys.api(sys.admin, 'report.yearly', { year: 2026 }));
  const nov = y.tables[0].rows[10];
  assert.strictEqual(nov.month, 'พฤศจิกายน'); assert.strictEqual(nov.present, 4); assert.strictEqual(nov.late, 1); assert.strictEqual(nov.leave, 1);
  assert.strictEqual(y.tables[0].rows[0].present, 0);
  assert.strictEqual(y.chart.rate.length, 12);
  assert.strictEqual(y.tables[1].rows.length, 3);
});

test('P04', 'รายงานรายบุคคล: ประวัติรายวัน + รายการลา + สรุป', () => {
  const sys = newSystem();
  const { b } = buildMonthScenario(sys);
  const r = ok(sys.api(sys.admin, 'report.individual', { employeeId: b.id, from: '2026-11-01', to: '2026-11-30' }));
  assert.strictEqual(r.person.staffCode, 'T002');
  assert.strictEqual(r.tables[0].rows.length, 4); // 9–12 พ.ย.: เริ่มนับตั้งแต่วันอนุมัติบัญชี และตัดวันอนาคต
  assert.strictEqual(r.tables[1].rows.length, 1);
  expectErr(sys.api(sys.admin, 'report.individual', { employeeId: b.id, from: '2026-11-30', to: '2026-11-01' }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'report.individual', { employeeId: 'nope' }), 'VALIDATION');
});

test('P05', 'ส่งออก Excel/PDF: หัวกระดาษทางการครบ, ไฟล์ชั่วคราวถูกลบ (ถังขยะ), บันทึก Audit', () => {
  const sys = newSystem();
  buildMonthScenario(sys);
  for (const format of ['xlsx', 'pdf']) {
    const x = ok(sys.api(sys.admin, 'report.export', { reportType: 'monthly', params: { year: 2026, month: 11 }, format }));
    const content = Buffer.from(x.base64, 'base64').toString('utf8');
    assert.ok(format === 'pdf' ? content.startsWith('%PDF') : content.startsWith('PK'));
    ['โรงเรียนวัดเสาหิน จังหวัดเชียงใหม่', 'รายงานสรุปการปฏิบัติงานประจำเดือน', 'ช่วงวันที่: เดือนพฤศจิกายน 2569', 'วันที่จัดทำรายงาน', 'สรุปผล', 'ผู้อำนวยการโรงเรียน', 'นางสาวครู ทดสอบที่หนึ่ง']
      .forEach(t => assert.ok(content.includes(t), format + ' missing ' + t));
    assert.ok(x.fileName.endsWith('.' + format));
  }
  const temps = [...sys.env.state.driveFiles.values()].filter(f => f.name.startsWith('TEMP-'));
  assert.strictEqual(temps.length, 2); assert.ok(temps.every(f => f.trashed));
  assert.ok(/format=pdf.*portrait=false.*gridlines=false/.test(sys.env.state.fetchLog[1].url));
  assert.strictEqual(records(sys, 'AuditLogs').filter(l => l.Action === 'REPORT_EXPORT').length, 2);
  for (const type of ['daily', 'yearly']) ok(sys.api(sys.admin, 'report.export', { reportType: type, params: { date: '2026-11-09', year: 2026 }, format: 'xlsx' }));
});

test('P06', 'สร้างตารางสรุปรายวันใหม่ (Rebuild) ได้ผลตรงกับข้อมูลเดิม', () => {
  const sys = newSystem();
  buildMonthScenario(sys);
  const before = ok(sys.api(sys.admin, 'report.monthly', { year: 2026, month: 11 }));
  sheet(sys, 'DailySummary').getRange(2, 1, 1, 18).clearContent(); // ทำข้อมูลสรุปเสียหาย 1 แถว
  ok(sys.api(sys.admin, 'sys.rebuildSummary', { year: 2026, month: 11 }));
  const after = ok(sys.api(sys.admin, 'report.monthly', { year: 2026, month: 11 }));
  assert.deepStrictEqual(after.tables[0].rows, before.tables[0].rows);
  assert.strictEqual(records(sys, 'DailySummary').length, 4);
});

/* ================================================================== MAINTENANCE / PRIVACY */
test('P07', 'บัญชีสรุปวันลา มาสาย ขาดงาน รายรอบการประเมิน + ส่งออก Excel (ผู้ลงนามจากการตั้งค่า); บุคลากรทั่วไปเรียกไม่ได้', () => {
  const { sys, t, t2 } = leaveFixture();
  ok(sys.api(sys.admin, 'settings.save', { values: { DIRECTOR_NAME: 'นายสมชาย ใจดี' } }));
  const rep = ok(sys.api(sys.admin, 'report.leaveSummary', { fiscalYear: 2570, round: 1 }));
  assert.ok(rep.periodLabel.startsWith('รอบที่ 1 ปีงบประมาณ 2570'), rep.periodLabel);
  assert.ok(/รอบยังไม่สิ้นสุด/.test(rep.notice));
  assert.deepStrictEqual(rep.signer, { name: 'นายสมชาย ใจดี', position: 'ผู้อำนวยการโรงเรียนวัดเสาหิน' });
  const row = rep.tables[0].rows.find(r => r.employeeId === t.id);
  assert.deepStrictEqual([row.sickT, row.sickD, row.persT, row.persD, row.spT, row.spD, row.late, row.absent], [2, 4, 1, 0.5, 3, 4.5, 1, 1]);
  const row2 = rep.tables[0].rows.find(r => r.employeeId === t2.id);
  assert.deepStrictEqual([row2.spT, row2.late], [0, 0]);
  const r2 = ok(sys.api(sys.admin, 'report.leaveSummary', { fiscalYear: 2570, round: 2 }));
  assert.strictEqual(r2.tables[0].rows.find(r => r.employeeId === t.id).sickD, 1);
  assert.strictEqual(r2.notice, 'รอบนี้ยังไม่เริ่ม');
  const all = ok(sys.api(sys.admin, 'report.leaveSummary', { fiscalYear: 2570, round: 0 }));
  assert.strictEqual(all.tables[0].rows.find(r => r.employeeId === t.id).sickD, 5);
  const x = ok(sys.api(sys.admin, 'report.export', { reportType: 'leaveSummary', params: { fiscalYear: 2570, round: 1 }, format: 'xlsx' }));
  assert.strictEqual(x.fileName, 'WatSaoHin_Attendance_LeaveSummary_FY2570_R1.xlsx');
  const tmp = [...sys.env.state.driveFiles.values()].filter(f => /^TEMP-/.test(f.name || ''));
  assert.ok(tmp.length && tmp.every(f => f.trashed));
  expectErr(sys.api(t.token, 'report.leaveSummary', { fiscalYear: 2570, round: 1 }), 'FORBIDDEN');
});

test('M12', 'รายการตั้งค่าเริ่มต้นของผู้ดูแลระบบ: ตรวจจากข้อมูลจริง (พิกัด, ยืนยันเวลา, ชื่อ ผอ., วันปิดภาคเรียน, มีครู, ครูเริ่มลงเวลา) จนครบ 6/6', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  let set = ok(sys.api(sys.admin, 'admin.overview', {})).setup;
  const state = () => Object.fromEntries(set.items.map(i => [i.key, i.done]));
  assert.deepStrictEqual(state(), { geo: true, confirm: true, director: false, break: false, staff: false, firstUse: false });
  assert.strictEqual(set.done, 2); assert.strictEqual(set.complete, false);
  assert.ok(set.items.every(i => i.title && i.hint && ['settings', 'calendar', 'share'].includes(i.sec)));
  ok(sys.api(sys.admin, 'settings.save', { values: { DIRECTOR_NAME: 'นายสมชาย ใจดี' } }));
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2027-03-15', endDate: '2027-05-15', type: 'SPECIAL_HOLIDAY', title: 'ปิดภาคเรียนที่ 2' }));
  const t = addTeacher(sys, 1);
  set = ok(sys.api(sys.admin, 'admin.overview', {})).setup;
  assert.deepStrictEqual(state(), { geo: true, confirm: true, director: true, break: true, staff: true, firstUse: false });
  sys.at('2026-11-09 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  set = ok(sys.api(sys.admin, 'admin.overview', {})).setup;
  assert.strictEqual(set.complete, true); assert.strictEqual(set.done, 6);
  const ex = addTeacher(sys, 2, 'EXECUTIVE');
  assert.strictEqual(ok(sys.api(ex.token, 'admin.overview', {})).setup, null, 'ผู้บริหารไม่เห็นรายการตั้งค่า');
});

test('H02', 'หน้าแรกของผู้บริหาร/ผู้ดูแลแสดงงานรออนุมัติ (ไม่นับคำขอของตนเอง); บุคลากรทั่วไปไม่เห็น', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), ex = addTeacher(sys, 2, 'EXECUTIVE');
  ok(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-10', endDate: '2026-11-10' }));
  ok(sys.api(ex.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-11', endDate: '2026-11-11' }));
  sys.at('2026-11-09 10:00:00');
  ok(sys.api(t.token, 'corr.submit', { date: '2026-11-09', type: 'IN', time: '07:40', reason: 'ลืมกดลงเวลาเข้า' }));
  ok(sys.register(regForm(3)));
  ok(sys.env.call('requestPasswordReset', { identifier: 'teacher1' }));
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).approvals, null);
  const e = ok(sys.api(ex.token, 'me.dashboard', {})).approvals;
  assert.deepStrictEqual([e.leaves, e.corrections, e.registrations, e.passwordResets, e.total], [1, 1, 0, 0, 2]); // ใบลาของตนเองไม่นับ
  const a = ok(sys.api(sys.admin, 'me.dashboard', {})).approvals;
  assert.deepStrictEqual([a.leaves, a.corrections, a.registrations, a.passwordResets, a.total], [2, 1, 1, 1, 5]);
  assert.strictEqual(ok(sys.api(sys.admin, 'admin.overview', {})).approvals.total, 5);
});

test('V13', 'ไปราชการ/ประชุม/อบรม แยกจากการลา: สถานะ "ไปราชการ" ทุกรายงาน, ลักษณะงาน (ไปประชุม/ไปอบรม/สัมมนา), ครึ่งวันบ่ายไม่เตือนไม่ลงเวลาออก, ไม่ลดร้อยละการมา, ภาพรวม/หน้าแรกครูแยกนับ', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' }); // จันทร์
  const t = addTeacher(sys, 1), t2 = addTeacher(sys, 2), t3 = addTeacher(sys, 3);
  // ครูแจ้งเอง: ไปอบรม/สัมมนา 2 วัน; ลักษณะงานที่ไม่รู้จัก → "ไปราชการ"
  const a = ok(sys.api(t.token, 'leave.submit', { type: 'OFFICIAL', typeDetail: 'ไปอบรม/สัมมนา', startDate: '2026-11-10', endDate: '2026-11-11', reason: 'อบรมการจัดการเรียนรู้เชิงรุก' }));
  assert.strictEqual(a.leave.typeLabel, 'ไปอบรม/สัมมนา');
  assert.ok(/^ส่งการไปราชการเรียบร้อยแล้ว \(ไปอบรม\/สัมมนา 2 วัน\)/.test(a.message), a.message);
  const odd = ok(sys.api(t2.token, 'leave.submit', { type: 'OFFICIAL', typeDetail: 'เที่ยวทะเล', startDate: '2026-11-12', endDate: '2026-11-12' })).leave;
  assert.deepStrictEqual([odd.typeDetail, odd.typeLabel], ['', 'ไปราชการ']);
  [a.leave, odd].forEach(l => ok(sys.api(sys.admin, 'leave.review', { leaveId: l.leaveId, decision: 'APPROVE' })));
  // ผู้บริหารบันทึก "ไปประชุม" ครึ่งวันบ่ายให้ t3 → เช้ามาทำงานตามปกติ
  ok(sys.api(sys.admin, 'leave.adminCreateMany', { employeeIds: [t3.id], type: 'OFFICIAL', typeDetail: 'ไปประชุม', startDate: '2026-11-10', endDate: '2026-11-10', period: 'AFTERNOON', reason: 'ประชุมกลุ่มเครือข่าย' }));
  sys.at('2026-11-09 07:40:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-10 07:50:00'); ok(sys.api(t3.token, 'att.checkIn', INSIDE));
  // ภาพรวมวันนี้: แยกนับลา / ไปราชการ
  sys.at('2026-11-10 08:40:00');
  const o = ok(sys.api(sys.admin, 'admin.overview', {}));
  const ov = id => o.today.find(r => r.employeeId === id);
  assert.deepStrictEqual([o.counts.leave, o.counts.official], [0, 2]);
  assert.deepStrictEqual([ov(t.id).status, ov(t.id).leaveType, ov(t.id).leaveLabel], ['OFFICIAL', 'OFFICIAL', 'ไปอบรม/สัมมนา']);
  assert.strictEqual(ov(t3.id).leaveLabel, 'ไปประชุม ครึ่งวันบ่าย');
  assert.ok(Array.isArray(o.trend.official));
  const dash = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.deepStrictEqual([dash.today.row.status, dash.today.row.statusLabel], ['OFFICIAL', 'ไปราชการ']);
  // รายงานรายวัน (หลังเลิกงาน)
  sys.at('2026-11-10 17:00:00');
  const rep = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-10' }));
  const row = id => rep.tables[0].rows.find(r => r.employeeId === id);
  assert.deepStrictEqual([row(t.id).statusCode, row(t.id).status, row(t.id).note], ['OFFICIAL', 'ไปราชการ', 'ไปอบรม/สัมมนา']);
  assert.deepStrictEqual([row(t3.id).statusCode, row(t3.id).note], ['PRESENT', 'ไปประชุม (ครึ่งวันบ่าย)']); // ไม่เตือนไม่ลงเวลาออก
  const sv = label => rep.summary.find(x => x.label === label).value;
  assert.deepStrictEqual([sv('ไปราชการ/ประชุม/อบรม'), sv('ลา')], [2, 0]);
  assert.strictEqual(rep.chart.data[5], 1);
  // รายงานรายเดือน: แยกวันไปราชการ และไม่นำมาคิดร้อยละการมา
  sys.at('2026-11-12 17:00:00');
  const m = ok(sys.api(sys.admin, 'report.monthly', { year: 2026, month: 11 }));
  const mr = id => m.tables[0].rows.find(r => r.employeeId === id);
  assert.ok(m.tables[0].columns.some(c => c.key === 'officialDays' && c.label === 'ไปราชการ (วัน)'));
  assert.deepStrictEqual([mr(t.id).workdays, mr(t.id).present, mr(t.id).leaveDays, mr(t.id).officialDays, mr(t.id).absent, mr(t.id).rate], [4, 1, 0, 2, 1, 50]);
  assert.deepStrictEqual([mr(t3.id).officialDays, mr(t2.id).officialDays], [0.5, 1]);
  assert.strictEqual(m.summary.find(x => x.label === 'รวมวันไปราชการ/ประชุม/อบรม').value, 3.5);
  assert.ok(m.chart.series.official.some(v => v > 0));
  // หน้าแรกครู: การ์ดสรุปเดือน + ไม่เตือน "ลงเวลาไม่ครบ" ในวันไปราชการ
  const d2 = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.deepStrictEqual([d2.month.totals.officialDays, d2.month.totals.leaveDays], [2, 0]);
  assert.ok(!d2.issues.some(x => x.date === '2026-11-10' || x.date === '2026-11-11'), JSON.stringify(d2.issues));
  // รายปีและรายบุคคล
  const y = ok(sys.api(sys.admin, 'report.yearly', { year: 2026 }));
  assert.strictEqual(y.tables[0].rows[10].official, 3.5);
  assert.strictEqual(y.chart.official[10], 3.5);
  const ind = ok(sys.api(sys.admin, 'report.individual', { employeeId: t.id, from: '2026-11-09', to: '2026-11-12' }));
  assert.strictEqual(ind.summary.find(x => x.label === 'ไปราชการ/ประชุม/อบรม').value, 2);
  assert.deepStrictEqual(ind.tables.find(x => x.key === 'leaves').rows.map(r => r.type), ['ไปอบรม/สัมมนา']);
  // บัญชีสรุปรายรอบ: คอลัมน์ไปราชการ ไม่นับเป็นลาป่วย+ลากิจ
  const ls = ok(sys.api(sys.admin, 'report.leaveSummary', { fiscalYear: 2570, round: 1 })).tables[0];
  assert.deepStrictEqual([ls.rows.find(r => r.employeeId === t.id).offD, ls.rows.find(r => r.employeeId === t.id).spT], [2, 0]);
});

test('V11', 'อนุมัติใบลาทั้งหมดในครั้งเดียว: ข้ามใบลาของตนเองพร้อมเหตุผล, บันทึก Audit ทุกรายการ, จำกัด 50 รายการ, บุคลากรทั่วไปทำไม่ได้', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), t2 = addTeacher(sys, 2), ex = addTeacher(sys, 3, 'EXECUTIVE');
  const ids = [
    ok(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-10', endDate: '2026-11-10' })).leave.leaveId,
    ok(sys.api(t2.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-11', endDate: '2026-11-12' })).leave.leaveId,
    ok(sys.api(ex.token, 'leave.submit', { type: 'PERSONAL', startDate: '2026-11-13', endDate: '2026-11-13' })).leave.leaveId
  ];
  const r = ok(sys.api(ex.token, 'leave.approveMany', { ids: ids.concat([ids[0]]) }));
  assert.strictEqual(r.approved, 2); assert.strictEqual(r.skipped.length, 1);
  assert.strictEqual(r.skipped[0].id, ids[2]); assert.ok(/ตนเอง/.test(r.skipped[0].reason));
  const st = records(sys, 'LeaveRequests').map(l => l.Status);
  assert.deepStrictEqual(st, ['APPROVED', 'APPROVED', 'PENDING']);
  assert.strictEqual(records(sys, 'AuditLogs').filter(a => a.Action === 'LEAVE_APPROVE').length, 2);
  expectErr(sys.api(t.token, 'leave.approveMany', { ids: [ids[2]] }), 'FORBIDDEN');
  expectErr(sys.api(ex.token, 'leave.approveMany', { ids: [] }), 'VALIDATION');
  expectErr(sys.api(ex.token, 'leave.approveMany', { ids: Array.from({ length: 51 }, (_, i) => 'LV-' + i) }), 'VALIDATION');
});

test('K07', 'อนุมัติคำร้องแก้ไขเวลาทั้งหมด: ปรับเวลาทุกรายการที่ถูกต้อง, ข้ามรายการที่เวลาไม่สมเหตุสมผลพร้อมเหตุผล', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), t2 = addTeacher(sys, 2);
  sys.at('2026-11-09 07:50:00'); ok(sys.api(t2.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 18:00:00');
  ok(sys.api(t.token, 'corr.submit', { date: '2026-11-09', type: 'IN', time: '07:45', reason: 'ลืมกดลงเวลาเข้า' }));
  ok(sys.api(t.token, 'corr.submit', { date: '2026-11-09', type: 'OUT', time: '16:35', reason: 'ลืมกดลงเวลาออก' }));
  ok(sys.api(t2.token, 'corr.submit', { date: '2026-11-09', type: 'OUT', time: '07:30', reason: 'กดผิด แจ้งเวลาออก' })); // ก่อนเวลาเข้า → ข้าม
  const ids = ok(sys.api(sys.admin, 'corr.adminList', { status: 'PENDING' })).map(c => c.requestId);
  const r = ok(sys.api(sys.admin, 'corr.approveMany', { ids }));
  assert.strictEqual(r.approved, 2); assert.strictEqual(r.skipped.length, 1); assert.ok(/หลังเวลาเข้างาน/.test(r.skipped[0].reason), r.skipped[0].reason);
  const row = records(sys, 'DailySummary').find(x => x.EmployeeID === t.id);
  assert.ok(row.CheckInTime.startsWith('07:45') && row.CheckOutTime.startsWith('16:35'));
});

test('M13', 'ปฏิทิน: เพิ่มวันปิดภาคเรียนเป็นช่วง ไม่ทับวันหยุดราชการเดิมในช่วงนั้น (สงกรานต์/จักรี ยังอยู่); แก้ไขรายวันยังทำได้', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const before = records(sys, 'WorkCalendar').filter(c => c.Date >= '2027-04-01' && c.Date <= '2027-05-15' && c.Type === 'OFFICIAL_HOLIDAY');
  assert.ok(before.length >= 4, 'มีวันหยุดราชการในช่วง เม.ย.–พ.ค. 2570');
  const r = ok(sys.api(sys.admin, 'cal.add', { startDate: '2027-04-01', endDate: '2027-05-15', type: 'SPECIAL_HOLIDAY', title: 'ปิดภาคเรียนที่ 2 ปีการศึกษา 2569' }));
  assert.strictEqual(r.kept, before.length); assert.ok(/คงวันหยุดราชการเดิม/.test(r.message));
  const cal = records(sys, 'WorkCalendar');
  before.forEach(b => {
    const now = cal.find(c => c.Date === b.Date);
    assert.strictEqual(now.Type, 'OFFICIAL_HOLIDAY'); assert.strictEqual(now.Title, b.Title);
  });
  assert.strictEqual(cal.filter(c => c.Date >= '2027-04-01' && c.Date <= '2027-05-15').length, 45);
  assert.strictEqual(cal.find(c => c.Date === '2027-04-02').Type, 'SPECIAL_HOLIDAY');
  const one = before[0].Date;
  ok(sys.api(sys.admin, 'cal.add', { startDate: one, endDate: one, type: 'SPECIAL_HOLIDAY', title: 'แก้ไขรายวัน' }));
  assert.strictEqual(records(sys, 'WorkCalendar').find(c => c.Date === one).Title, 'แก้ไขรายวัน');
});

test('M15', 'ปฏิทิน: ช่วงวันที่ติดกันแสดงเป็นรายการเดียว (วันหยุดราชการที่คั่นไม่ทำให้ขาดตอน), แก้ไข/ลบทั้งช่วงในครั้งเดียว (วันหยุดราชการในช่วงคงไว้), เฉพาะผู้ดูแลระบบ', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const ex = addTeacher(sys, 1, 'EXECUTIVE');
  const title = 'ปิดภาคเรียนที่ 2';
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2027-04-01', endDate: '2027-05-16', type: 'SPECIAL_HOLIDAY', title }));
  let c = ok(sys.api(sys.admin, 'cal.list', { year: 2027 }));
  const officialIn = (cc) => cc.entries.filter(e => e.date >= '2027-04-01' && e.date <= '2027-05-16' && e.type === 'OFFICIAL_HOLIDAY').length;
  const kept = officialIn(c);
  assert.ok(kept > 0, 'มีวันหยุดราชการในช่วงปิดภาคเรียน');
  const brk = c.groups.filter(g => g.title === title);
  assert.strictEqual(brk.length, 1, JSON.stringify(brk));
  assert.deepStrictEqual([brk[0].start, brk[0].end, brk[0].days], ['2027-04-01', '2027-05-16', 46 - kept]);
  assert.strictEqual(brk[0].label, '1 เม.ย. – 16 พ.ค. 2570');
  assert.ok(c.groups.length < c.entries.length);
  // แก้ไขทั้งช่วง (เปลี่ยนวันสุดท้ายและชื่อ) — เฉพาะผู้ดูแลระบบ
  const upd = { oldStartDate: '2027-04-01', oldEndDate: '2027-05-16', oldType: 'SPECIAL_HOLIDAY', oldTitle: title,
    startDate: '2027-04-01', endDate: '2027-05-14', type: 'SPECIAL_HOLIDAY', title: title + ' ปีการศึกษา 2569' };
  expectErr(sys.api(ex.token, 'cal.updateRange', upd), 'FORBIDDEN');
  const r = ok(sys.api(sys.admin, 'cal.updateRange', upd));
  assert.ok(/^บันทึกปฏิทินแล้ว/.test(r.message), r.message);
  c = ok(sys.api(sys.admin, 'cal.list', { year: 2027 }));
  assert.ok(!c.entries.some(e => e.title === title));
  assert.ok(!c.entries.some(e => e.date > '2027-05-14' && /ปิดภาคเรียน/.test(e.title)));
  const g2 = c.groups.find(g => g.title === upd.title);
  assert.deepStrictEqual([g2.start, g2.end], ['2027-04-01', '2027-05-14']);
  assert.strictEqual(officialIn(c), kept, 'วันหยุดราชการในช่วงยังอยู่ครบ');
  // ลบทั้งช่วงในครั้งเดียว
  expectErr(sys.api(ex.token, 'cal.removeRange', { startDate: g2.start, endDate: g2.end, type: g2.type, title: g2.title }), 'FORBIDDEN');
  const rm = ok(sys.api(sys.admin, 'cal.removeRange', { startDate: g2.start, endDate: g2.end, type: g2.type, title: g2.title }));
  assert.strictEqual(rm.removed, g2.days);
  c = ok(sys.api(sys.admin, 'cal.list', { year: 2027 }));
  assert.ok(!c.entries.some(e => /ปิดภาคเรียน/.test(e.title)));
  assert.strictEqual(officialIn(c), kept);
  expectErr(sys.api(sys.admin, 'cal.removeRange', { startDate: g2.start, endDate: g2.end, type: g2.type, title: g2.title }), 'NOT_FOUND');
  expectErr(sys.api(sys.admin, 'cal.removeRange', { startDate: 'x', endDate: '2027-05-14', type: 'SPECIAL_HOLIDAY', title: 'ก' }), 'VALIDATION');
  assert.ok(records(sys, 'AuditLogs').some(a => a.Action === 'CALENDAR_UPDATE') && records(sys, 'AuditLogs').some(a => a.Action === 'CALENDAR_REMOVE'));
  // วันหยุดที่ไม่ติดกันแม้ชื่อเดียวกัน = คนละรายการ
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2027-06-07', endDate: '2027-06-07', type: 'SPECIAL_HOLIDAY', title: 'กีฬาสี' }));
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2027-06-09', endDate: '2027-06-09', type: 'SPECIAL_HOLIDAY', title: 'กีฬาสี' }));
  assert.strictEqual(ok(sys.api(sys.admin, 'cal.list', { year: 2027 })).groups.filter(g => g.title === 'กีฬาสี').length, 2);
});

test('M14', 'เตือนในหน้าภาพรวมเมื่อปฏิทินปีนี้/ปีหน้า (ตั้งแต่ ต.ค.) ยังไม่มีวันหยุดทางพุทธศาสนา และหายเมื่อผู้ดูแลเพิ่มแล้ว', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const warn = () => ok(sys.api(sys.admin, 'admin.overview', {})).warnings.filter(w => /วันหยุดทางพุทธศาสนา/.test(w));
  assert.deepStrictEqual(warn(), [], 'ปี 2569–2570 มีข้อมูลครบในระบบ');
  sys.at('2027-09-30 07:00:00');
  assert.deepStrictEqual(warn(), [], 'ยังไม่ถึงเดือนตุลาคม ไม่ต้องเตือนปีหน้า');
  sys.at('2027-10-01 07:00:00');
  const w = warn();
  assert.strictEqual(w.length, 1); assert.ok(/พ\.ศ\. 2571/.test(w[0]) && /ขาดงาน/.test(w[0]), w[0]);
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2028-02-10', endDate: '2028-02-10', type: 'OFFICIAL_HOLIDAY', title: 'วันมาฆบูชา' }));
  assert.deepStrictEqual(warn(), []);
  sys.at('2029-01-05 07:00:00');
  assert.ok(/พ\.ศ\. 2572/.test(warn()[0] || ''), 'ปีปัจจุบัน 2572 ยังไม่มีข้อมูล');
});

test('M09', 'ตั้งค่าชื่อผู้อำนวยการ/ตำแหน่ง/สังกัด: ตรวจความยาว, เก็บเป็นข้อความ (กันสูตร), แสดงในรายงานพิมพ์', () => {
  const sys = newSystem();
  expectErr(sys.api(sys.admin, 'settings.save', { values: { DIRECTOR_NAME: 'ก'.repeat(81) } }), 'VALIDATION');
  ok(sys.api(sys.admin, 'settings.save', { values: { DIRECTOR_NAME: '=HYPERLINK("x")', SCHOOL_AFFILIATION: '  สพป.  เชียงใหม่ ' } }));
  const v = ok(sys.api(sys.admin, 'settings.get', {})).values;
  assert.strictEqual(v.DIRECTOR_NAME, '=HYPERLINK("x")'); assert.strictEqual(v.SCHOOL_AFFILIATION, 'สพป. เชียงใหม่');
  assert.strictEqual(v.DIRECTOR_POSITION, 'ผู้อำนวยการโรงเรียนวัดเสาหิน');
  assert.strictEqual(records(sys, 'Settings').find(r => r.Key === 'DIRECTOR_NAME').Value, '=HYPERLINK("x")'); // เก็บเป็นข้อความ ไม่ใช่สูตร
});

test('P08', 'รายงานรายวันมีข้อมูลสำหรับพิมพ์บัญชีลงเวลา (แบบสมุด): วัน/เดือน/ปี พ.ศ., เวลาเริ่ม/สาย/เลิกงาน, ประเภทการลา/ไปราชการ', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), t2 = addTeacher(sys, 2);
  ok(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t2.id, type: 'OFFICIAL', startDate: '2026-11-09', endDate: '2026-11-09' }));
  sys.at('2026-11-09 08:45:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-09 17:00:00');
  const rep = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' }));
  assert.deepStrictEqual(rep.signBook, { dayName: 'จันทร์', day: 9, month: 'พฤศจิกายน', year: 2569, workStart: '08:00', lateAfter: '08:30', workEnd: '16:30' });
  const rows = rep.tables[0].rows;
  assert.strictEqual(rows.find(r => r.employeeId === t2.id).leaveType, 'OFFICIAL');
  assert.strictEqual(rows.find(r => r.employeeId === t2.id).leaveLabel, 'ไปราชการ');
  assert.strictEqual(rows.find(r => r.employeeId === t.id).statusCode, 'LATE');
});

test('N01', 'ประกาศถึงบุคลากร: ผู้บริหาร/ผู้ดูแลประกาศได้ (แทนประกาศเดิม) ทุกคนเห็นบนหน้าแรกจนถึงวันที่กำหนด; ตรวจข้อมูล; บุคลากรทั่วไปประกาศไม่ได้', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), ex = addTeacher(sys, 2, 'EXECUTIVE');
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).announcement, null);
  expectErr(sys.api(t.token, 'announce.save', { text: 'ทดสอบ', until: '2026-11-10' }), 'FORBIDDEN');
  expectErr(sys.api(ex.token, 'announce.save', { text: '', until: '2026-11-10' }), 'VALIDATION');
  expectErr(sys.api(ex.token, 'announce.save', { text: 'ก'.repeat(301), until: '2026-11-10' }), 'VALIDATION');
  expectErr(sys.api(ex.token, 'announce.save', { text: 'ทดสอบ', until: '2026-11-08' }), 'VALIDATION');
  expectErr(sys.api(ex.token, 'announce.save', { text: 'ทดสอบ', until: '2027-03-01' }), 'VALIDATION');
  const r = ok(sys.api(ex.token, 'announce.save', { text: 'วันศุกร์หยุดกีฬาสี\nประชุมครูวันพุธ 15.30 น. <b>ห้องประชุม</b>', until: '2026-11-13' }));
  assert.ok(/13 พฤศจิกายน 2569/.test(r.message));
  const a = ok(sys.api(t.token, 'me.dashboard', {})).announcement;
  assert.strictEqual(a.text, 'วันศุกร์หยุดกีฬาสี\nประชุมครูวันพุธ 15.30 น. <b>ห้องประชุม</b>'); // เก็บตามจริง หน้าเว็บแสดงเป็นข้อความ
  assert.strictEqual(a.by, 'นางสาวครู ทดสอบที่สอง'); assert.strictEqual(a.until, '2026-11-13');
  assert.strictEqual(ok(sys.api(sys.admin, 'admin.overview', {})).announcement.id, a.id);
  const b = ok(sys.api(sys.admin, 'announce.save', { text: 'ประกาศใหม่แทนของเดิม', until: '2026-11-20' })).announcement;
  assert.notStrictEqual(b.id, a.id);
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).announcement.text, 'ประกาศใหม่แทนของเดิม');
  sys.at('2026-11-21 07:00:00');
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).announcement, null, 'หมดอายุแล้วไม่แสดง');
  sys.at('2026-11-21 07:05:00');
  ok(sys.api(ex.token, 'announce.save', { text: 'ประกาศที่จะลบ', until: '2026-11-22' }));
  ok(sys.api(ex.token, 'announce.clear', {}));
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).announcement, null);
  const acts = records(sys, 'AuditLogs').map(x => x.Action);
  assert.strictEqual(acts.filter(x => x === 'ANNOUNCEMENT_SAVE').length, 3); assert.ok(acts.includes('ANNOUNCEMENT_CLEAR'));
});

test('B04', 'สำรองฐานข้อมูล: กดสำรองทันทีได้ (ผู้ดูแลระบบ), เก็บ 8 ชุดล่าสุด, สำรองอัตโนมัติทุก 7 วันในงานบำรุงรักษา, ไม่สำรองเมื่อ Drive ใกล้เต็ม', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const ex = addTeacher(sys, 1, 'EXECUTIVE');
  const backups = () => [...sys.env.state.driveFiles.values()].filter(f => f.copyOf === sys.env.state.props.SPREADSHEET_ID);
  assert.strictEqual(ok(sys.api(sys.admin, 'settings.get', {})).backup.last, '');
  const r = ok(sys.api(sys.admin, 'sys.backup', {}));
  assert.ok(/สำรองข้อมูลแล้ว/.test(r.message)); assert.ok(r.backup.lastLabel);
  assert.strictEqual(backups().length, 1);
  const folder = sys.env.state.props.BACKUP_FOLDER_ID;
  assert.ok(folder && backups()[0].parent === folder);
  assert.ok(/^สำรอง ฐานข้อมูลระบบลงเวลา โรงเรียนวัดเสาหิน 2026-11-09 0700$/.test(backups()[0].name), backups()[0].name);
  for (let i = 0; i < 9; i++) { sys.env.clock.advanceMinutes(1); ok(sys.api(sys.admin, 'sys.backup', {})); }
  const live = backups().filter(f => !f.trashed);
  assert.strictEqual(live.length, 8); assert.strictEqual(backups().filter(f => f.trashed).length, 2);
  assert.ok(!live.some(f => /0700$|0701$/.test(f.name)), 'ชุดเก่าสุดถูกย้ายไปถังขยะ');
  expectErr(sys.api(ex.token, 'sys.backup', {}), 'FORBIDDEN');
  // งานบำรุงรักษา: ยังไม่ครบ 7 วัน → ไม่สำรอง, ครบแล้ว → สำรองอัตโนมัติ
  const n0 = backups().length;
  ok(sys.api(sys.admin, 'sys.runMaintenance', {}));
  assert.strictEqual(backups().length, n0);
  sys.at('2026-11-16 02:00:00');
  const m = ok(sys.api(sys.admin, 'sys.runMaintenance', {}));
  assert.ok(/สำรองข้อมูลอัตโนมัติแล้ว/.test(m.message || JSON.stringify(m)), JSON.stringify(m));
  assert.strictEqual(backups().length, n0 + 1);
  sys.env.state.storageUsed = 14.5 * 1024 ** 3;
  expectErr(sys.api(sys.admin, 'sys.backup', {}), 'STORAGE_FULL');
  assert.ok(records(sys, 'AuditLogs').some(x => x.Action === 'BACKUP'));
});

test('Y01', 'สถานะระบบ: งานกลางคืนติดตั้งแล้ว/ไม่ได้ติดตั้ง/ไม่ได้ทำงานหลายวัน (เตือนในภาพรวม), ติดตั้งใหม่จากหน้าเว็บ, ขนาดฐานข้อมูล, ปฏิทินวันหยุด; เฉพาะผู้ดูแลระบบ', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const ex = addTeacher(sys, 1, 'EXECUTIVE');
  let st = ok(sys.api(sys.admin, 'sys.status', {}));
  assert.strictEqual(st.nightly.installed, true); assert.strictEqual(st.nightly.stale, false); assert.strictEqual(st.nightly.last, '');
  assert.ok(st.version && st.installedAt);
  assert.ok(st.database.cells > 0 && st.database.limit === 10000000 && st.database.percent >= 0);
  assert.ok(st.database.tables.find(t => t.name === 'Employees').rows >= 2);
  assert.deepStrictEqual(st.holidays.map(h => [h.year, h.ok]), [[2569, true], [2570, true]]);
  expectErr(sys.api(ex.token, 'sys.status', {}), 'FORBIDDEN');
  // ไม่ได้ทำงานเกิน 2 วันหลังติดตั้ง → เตือน (เฉพาะผู้ดูแลระบบ)
  sys.at('2026-11-12 08:00:00');
  assert.ok(ok(sys.api(sys.admin, 'admin.overview', {})).warnings.some(w => /งานอัตโนมัติตอนกลางคืน/.test(w)));
  assert.ok(!ok(sys.api(ex.token, 'admin.overview', {})).warnings.some(w => /งานอัตโนมัติตอนกลางคืน/.test(w)));
  ok(sys.api(sys.admin, 'sys.runMaintenance', {}));
  st = ok(sys.api(sys.admin, 'sys.status', {}));
  assert.ok(st.nightly.last && !st.nightly.stale && /ลบพิกัด GPS/.test(st.nightly.result), JSON.stringify(st.nightly));
  assert.ok(!ok(sys.api(sys.admin, 'admin.overview', {})).warnings.some(w => /งานอัตโนมัติตอนกลางคืน/.test(w)));
  // Trigger หาย → แสดงว่ายังไม่ได้ติดตั้ง → กดติดตั้งได้ (ไม่ซ้ำ)
  sys.env.state.triggers.length = 0;
  assert.strictEqual(ok(sys.api(sys.admin, 'sys.status', {})).nightly.installed, false);
  sys.at('2026-11-20 09:00:00'); // ไม่ได้ทำงาน 8 วัน → stale
  assert.strictEqual(ok(sys.api(sys.admin, 'sys.status', {})).nightly.stale, true);
  const r = ok(sys.api(sys.admin, 'sys.installTrigger', {}));
  assert.strictEqual(r.status.nightly.installed, true);
  assert.strictEqual(r.status.nightly.stale, false, 'ติดตั้งใหม่แล้ว เริ่มนับใหม่ — ไม่เตือนจนกว่าจะพลาด 2 คืน');
  ok(sys.api(sys.admin, 'sys.installTrigger', {}));
  assert.strictEqual(sys.env.state.triggers.filter(t => t.fn === 'DailyMaintenance').length, 1);
  assert.ok(records(sys, 'AuditLogs').some(a => a.Action === 'TRIGGER_INSTALL'));
  expectErr(sys.api(ex.token, 'sys.installTrigger', {}), 'FORBIDDEN');
  // งานกลางคืนล้มเหลว → บันทึกข้อผิดพลาดให้เห็นในสถานะระบบ
  sys.at('2026-11-21 02:00:00');
  const orig = sys.env.context.runMaintenance_;
  sys.env.context.runMaintenance_ = () => { throw new Error('ทดสอบล้มเหลว'); };
  assert.throws(() => sys.env.call('DailyMaintenance'), /ทดสอบล้มเหลว/);
  sys.env.context.runMaintenance_ = orig;
  assert.ok(/ทดสอบล้มเหลว/.test(ok(sys.api(sys.admin, 'sys.status', {})).nightly.error));
});

test('N02', 'สรุปประจำวันสำหรับกลุ่ม LINE: ข้อมูลภาพรวมวันนี้มีประเภทการลาของแต่ละคน (รวมลาครึ่งวัน), เวลาของข้อมูล และชื่อโรงเรียน', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1), t2 = addTeacher(sys, 2), t3 = addTeacher(sys, 3);
  ok(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t.id, type: 'OFFICIAL', startDate: '2026-11-09', endDate: '2026-11-09', reason: 'ประชุมที่เขตพื้นที่' }));
  ok(sys.api(sys.admin, 'leave.adminCreate', { employeeId: t2.id, type: 'PERSONAL', startDate: '2026-11-09', endDate: '2026-11-09', period: 'MORNING', reason: 'ธุระที่ธนาคาร' }));
  sys.at('2026-11-09 08:45:00');
  ok(sys.api(t3.token, 'att.checkIn', INSIDE));
  const o = ok(sys.api(sys.admin, 'admin.overview', {}));
  assert.deepStrictEqual([o.nowLabel, o.school], ['08:45', 'โรงเรียนวัดเสาหิน จังหวัดเชียงใหม่']);
  const by = id => o.today.find(r => r.employeeId === id);
  assert.deepStrictEqual([by(t.id).leaveLabel, by(t.id).leaveType, by(t.id).status], ['ไปราชการ', 'OFFICIAL', 'OFFICIAL']); // ไปราชการแยกจากการลา
  assert.deepStrictEqual([by(t2.id).leaveLabel, by(t2.id).status], ['ลากิจ ครึ่งวันเช้า', 'LEAVE']);
  assert.deepStrictEqual([by(t3.id).leaveLabel, by(t3.id).status, by(t3.id).checkIn], ['', 'LATE', '08:45']);
  assert.deepStrictEqual([o.counts.present, o.counts.late, o.counts.leave, o.counts.official], [1, 1, 1, 1]);
  // ลาครึ่งวันเช้าแล้วมาทำงานช่วงบ่าย: ยังแสดงประเภทการลา และนับว่ามาปฏิบัติงาน
  sys.at('2026-11-09 12:50:00');
  ok(sys.api(t2.token, 'att.checkIn', INSIDE));
  const r2 = ok(sys.api(sys.admin, 'admin.overview', {})).today.find(r => r.employeeId === t2.id);
  assert.deepStrictEqual([r2.leaveLabel, r2.status], ['ลากิจ ครึ่งวันเช้า', 'PRESENT']);
});

test('D03', 'งานกลางคืนลบประวัติการเข้าสู่ระบบ (Sessions) ที่เก่ากว่า 180 วัน — เครื่องที่ยังจดจำอยู่ใช้งานต่อได้', () => {
  const sys = newSystem({ now: '2026-01-05 07:00:00', realSessions: true });
  addTeacher(sys, 1);
  sys.login('teacher1', 'Teach3rPass1'); sys.login('teacher1', 'Teach3rPass1');
  const before = records(sys, 'Sessions').length;
  assert.ok(before >= 4, String(before));
  sys.at('2026-08-01 07:00:00'); // ผ่านไปมากกว่า 180 วัน
  const rem = ok(sys.env.call('login', 'teacher1', 'Teach3rPass1', { ua: 'phone', remember: true }));
  const msg = sys.env.call('DailyMaintenance');
  assert.ok(/ลบประวัติการเข้าสู่ระบบเก่า \d+ รายการ/.test(msg), msg);
  sys.env.context.resetMemo_();
  const after = sys.env.context.readAll_('Sessions');
  assert.strictEqual(after.length, 1, JSON.stringify(after.map(x => x.LoginAt)));
  assert.ok(after[0].LoginAt >= '2026-08-01', after[0].LoginAt);
  const b = ok(sys.env.call('bootstrap', '', rem.device, { ua: 'phone' }));
  assert.ok(b.session && b.session.user.username === 'teacher1', 'เครื่องที่จำไว้ยังเข้าได้');
  assert.ok(records(sys, 'AuditLogs').some(a => a.Action === 'MAINTENANCE' && /sessionsPurged/.test(a.Details || a.Detail || JSON.stringify(a))));
});

test('D04', 'ล้างประวัติการเข้าสู่ระบบขณะมีผู้ใช้งานพร้อมกัน: เครื่องที่จำไว้บันทึกลงแถวที่ถูกต้องแม้แถวเลื่อน และแถวที่เพิ่มระหว่างล้างข้อมูลไม่หาย', () => {
  const sys = newSystem({ now: '2026-01-05 07:00:00', realSessions: true });
  addTeacher(sys, 1);
  sys.login('teacher1', 'Teach3rPass1');
  sys.at('2026-08-01 07:00:00');
  const rem = ok(sys.env.call('login', 'teacher1', 'Teach3rPass1', { ua: 'phone', remember: true }));
  const ref = rem.device.split('.')[0];
  const c = sys.env.context;
  // 1) งานกลางคืนแทรกระหว่าง "หาแถว" กับ "บันทึก" ของการเข้าสู่ระบบด้วยเครื่องที่จำไว้ (แถวเลื่อนขึ้น)
  sys.at('2026-08-02 07:00:00');
  const origLock = c.withLock_;
  let purged = -1;
  c.withLock_ = function (fn, ms) {
    if (purged < 0) purged = origLock(c.purgeOldSessions_);
    return origLock(fn, ms);
  };
  try { ok(sys.env.call('resumeSession', rem.device, { ua: 'phone' })); } finally { c.withLock_ = origLock; }
  assert.ok(purged > 0, String(purged));
  c.resetMemo_();
  let rows = c.readAll_('Sessions');
  assert.deepStrictEqual(Array.from(rows, r => [r.SessionRef, r.LastSeenAt]), [[ref, '2026-08-02 07:00:00']], 'ไม่มีแถวเสีย และบันทึกลงแถวของเครื่องนี้');
  // 2) มีผู้เข้าสู่ระบบ (appendRow ไม่ได้รอคิว) หลังงานล้างข้อมูลอ่านตารางแล้ว → แถวใหม่ต้องไม่ถูกล้างทิ้ง
  sys.at('2027-03-01 07:00:00');
  const origRewrite = c.rewriteRecords_;
  c.rewriteRecords_ = function (name, recs, lastRow) {
    if (name === 'Sessions') c.appendRecord_('Sessions', { SessionRef: 'feedfacefeedface', EmployeeID: rows[0].EmployeeID, Username: 'teacher1', LoginAt: c.nowStamp_(), SessionVersion: 0 });
    return origRewrite(name, recs, lastRow);
  };
  let n;
  try { n = c.withLock_(c.purgeOldSessions_); } finally { c.rewriteRecords_ = origRewrite; }
  assert.strictEqual(n, 1);
  c.resetMemo_();
  rows = c.readAll_('Sessions');
  assert.deepStrictEqual(Array.from(rows, r => r.SessionRef), ['feedfacefeedface']);
});

test('D01', 'ลบพิกัด GPS อัตโนมัติเมื่อเกินระยะเวลาเก็บรักษา (คงระยะทาง/เวลาไว้)', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2027-11-09 02:00:00'); // 365 วัน → ยังไม่ลบ
  sys.env.call('DailyMaintenance');
  assert.strictEqual(typeof records(sys, 'AttendanceLogs')[0].Latitude, 'number');
  sys.env.state.cache.clear();
  sys.at('2027-11-11 02:00:00');
  sys.env.call('DailyMaintenance');
  const log = records(sys, 'AttendanceLogs')[0];
  assert.strictEqual(log.Latitude, ''); assert.strictEqual(log.Longitude, ''); assert.ok(log.DistanceM > 0); assert.strictEqual(log.Time, '07:50:00');
  assert.strictEqual(sys.env.call('DailyMaintenance'), 'เพิ่งรันไปแล้ว'); // จำกัดความถี่
});

/* ================================================================== WEB / SECRETS */
test('W06', 'หน้าเว็บของโรงเรียน: doPost เรียกได้เฉพาะฟังก์ชันเดียวกับ google.script.run (ฟังก์ชันผู้พัฒนา/ภายในถูกปฏิเสธ), doGet?shell=1 ส่งหน้าแอปเป็น JSON, ลิงก์หน้าเว็บของโรงเรียนต้องเป็น https และใช้แทนลิงก์ /exec ในการแชร์', () => {
  const sys = newSystem();
  const c = sys.env.context;
  const post = (body) => JSON.parse(c.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).getContent());
  const cfg = post({ fn: 'getPublicConfig', args: [] });
  assert.ok(cfg.ok && cfg.result.ok && cfg.result.data.setupComplete, JSON.stringify(cfg).slice(0, 200));
  ['SetupSystem', 'CreateFirstAdmin', 'EmergencyResetAdmin', 'DailyMaintenance', 'doGet', 'include', 'recordAttendance_', 'readAll_', 'constructor', '__proto__', 'toString']
    .forEach(fn => assert.deepStrictEqual(post({ fn, args: [] }), { ok: false, error: 'คำขอไม่ถูกต้อง' }, fn));
  assert.strictEqual(post('not json').ok, false);
  assert.strictEqual(post({ args: [] }).ok, false);
  // เข้าสู่ระบบ + เรียก api ผ่าน doPost ได้เหมือน google.script.run (ตรวจสิทธิ์ใน api เหมือนเดิม)
  const lg = post({ fn: 'login', args: ['admin.saohin', ADMIN_PW2, { ua: 'school-page' }] });
  assert.ok(lg.ok && lg.result.ok, JSON.stringify(lg).slice(0, 200));
  const ov = post({ fn: 'api', args: [lg.result.data.token, 'admin.overview', {}] });
  assert.ok(ov.ok && ov.result.ok);
  assert.strictEqual(post({ fn: 'api', args: ['0'.repeat(64), 'admin.overview', {}] }).result.code, 'AUTH');
  // หน้าแอปสำหรับหน้าเว็บของโรงเรียน
  const sh = c.doGet({ parameter: { shell: '1' } });
  assert.strictEqual(sh.getMimeType(), 'application/json');
  const shell = JSON.parse(sh.getContent());
  assert.ok(shell.ok && shell.version === c.APP.VERSION && shell.html.includes('<head>') && shell.html.includes('window.APP_META') && !shell.html.includes('<?'));
  assert.ok(!/SPREADSHEET_ID|PASSWORD_PEPPER/.test(shell.html));
  assert.ok(c.doGet({ parameter: {} }).getContent().includes('window.APP_META'), 'ลิงก์ /exec ปกติยังเป็นหน้าเว็บเหมือนเดิม');
  // ตั้งค่าลิงก์หน้าเว็บของโรงเรียน
  expectErr(sys.api(sys.admin, 'settings.save', { values: { PUBLIC_APP_URL: 'http://school.example/app/' } }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'settings.save', { values: { PUBLIC_APP_URL: 'javascript:alert(1)' } }), 'VALIDATION');
  let link = ok(sys.api(sys.admin, 'admin.appLink', {}));
  assert.ok(/\/exec$/.test(link.url) && link.publicUrl === '');
  ok(sys.api(sys.admin, 'settings.save', { values: { PUBLIC_APP_URL: 'https://school.example/shcheck/app/' } }));
  link = ok(sys.api(sys.admin, 'admin.appLink', {}));
  assert.deepStrictEqual([link.url, link.publicUrl, /\/exec$/.test(link.execUrl)], ['https://school.example/shcheck/app/', 'https://school.example/shcheck/app/', true]);
  assert.strictEqual(ok(sys.env.call('getPublicConfig')).publicAppUrl, 'https://school.example/shcheck/app/');
});

test('W07', 'วางไฟล์ผิด (ไฟล์ Admin มีเนื้อหาของไฟล์ Index): เปิดหน้าผู้ดูแลระบบแล้วแจ้งวิธีแก้ (BAD_INSTALL) ไม่ส่งหน้าที่ใช้ไม่ได้ไป', () => {
  const sys = newSystem();
  const H = sys.env.context.HtmlService, orig = H.createHtmlOutputFromFile;
  H.createHtmlOutputFromFile = (name) => orig.call(H, name === 'Admin' || name === 'AdminDashboard' || name === 'AdminScript' ? 'Index' : name);
  try {
    const r = expectErr(sys.api(sys.admin, 'admin.view', {}), 'BAD_INSTALL');
    assert.ok(/ไฟล์ Admin มีเนื้อหาเดียวกับไฟล์ Index/.test(r.error) && /dist\/Admin\.html/.test(r.error), r.error);
  } finally { H.createHtmlOutputFromFile = orig; }
  // ไฟล์ที่ถูกต้อง: Google ตัดหมายเหตุ (รวมเครื่องหมาย WSH-ADMIN-UI) ทิ้ง แต่ยังเปิดได้จากโค้ด window.Admin
  const v = ok(sys.api(sys.admin, 'admin.view', {}));
  assert.ok(!(v.html + v.script).includes('WSH-ADMIN-UI') && (v.html + v.script).includes('window.Admin = (function'));
  // ไฟล์ Admin รุ่นก่อน 1.23.1 (ถูกต้องแต่ไม่มีเครื่องหมายใหม่) ต้องเปิดได้ พร้อมบอกเวอร์ชันของไฟล์
  H.createHtmlOutputFromFile = (name) => {
    const o = orig.call(H, name), c = o.getContent();
    return { getContent: () => (['Admin', 'AdminDashboard'].includes(name) ? c.replace(/WSH-ADMIN-UI/g, '').replace(/— v\d+\.\d+\.\d+/, '— v1.23.0') : c) };
  };
  try {
    const old = ok(sys.api(sys.admin, 'admin.view', {}));
    assert.ok(!(old.html + old.script).includes('WSH-ADMIN-UI') && (old.html + old.script).includes('window.Admin = (function'));
  } finally { H.createHtmlOutputFromFile = orig; }
});

test('W01', 'doGet: แสดงหน้าเว็บ, มี viewport สำหรับมือถือ, ไม่มี Spreadsheet ID/ข้อมูลลับในหน้าเว็บ', () => {
  const sys = newSystem();
  const out = sys.env.context.doGet({ parameter: {} });
  const html = out.getContent();
  assert.ok(/ระบบลงเวลาปฏิบัติงานออนไลน์/.test(out.getTitle()));
  assert.ok(/width=device-width/.test(out.meta.viewport));
  assert.ok(html.includes('id="view-login"') && html.includes('id="view-register"') && html.includes('id="view-app"'));
  assert.ok(!html.includes('<?'), 'unevaluated scriptlet');
  const p = sys.env.state.props;
  [p.SPREADSHEET_ID, p.PASSWORD_PEPPER, p.ATTACHMENT_FOLDER_ID].forEach(sec => assert.ok(!html.includes(sec)));
  assert.ok(!/id="view-admin-content"/.test(html), 'admin UI must not be embedded for everyone');
});

test('W02', 'ไม่มีข้อมูลลับ (PasswordHash/Pepper/Spreadsheet ID) ในผลลัพธ์ API ใด ๆ', () => {
  const sys = newSystem();
  const { a, b } = buildMonthScenario(sys);
  const p = sys.env.state.props;
  const secrets = [p.SPREADSHEET_ID, p.PASSWORD_PEPPER, p.ATTACHMENT_FOLDER_ID, p.EXPORT_FOLDER_ID, 'pbkdf2_sha256', 'PasswordHash'];
  const outputs = [
    sys.env.call('getPublicConfig'),
    sys.api(a.token, 'me.dashboard', {}), sys.api(a.token, 'me.history', {}), sys.api(b.token, 'leave.my', {}),
    sys.api(sys.admin, 'emp.list', {}), sys.api(sys.admin, 'emp.basicList', {}), sys.api(sys.admin, 'settings.get', {}),
    sys.api(sys.admin, 'admin.overview', {}), sys.api(sys.admin, 'audit.list', {}), sys.api(sys.admin, 'report.individual', { employeeId: a.id }),
    sys.api(sys.admin, 'leave.adminList', { status: 'ALL' }), sys.api(sys.admin, 'corr.adminList', { status: 'ALL' })
  ];
  outputs.forEach((o, i) => { assert.ok(o.ok, i); const j = JSON.stringify(o); secrets.forEach(s => assert.ok(!j.includes(s), `output ${i} leaks ${s.slice(0, 12)}`)); });
});

test('W03', 'ข้อความที่ขึ้นต้นด้วย = + - @ ถูกบันทึกเป็นข้อความ (ป้องกัน Formula Injection)', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  const lv = ok(sys.api(t.token, 'leave.submit', { type: 'OTHER', typeDetail: '@SUM(A1)', startDate: '2026-11-10', endDate: '2026-11-10', reason: '=IMPORTXML("http://evil","//a")' })).leave;
  ok(sys.api(sys.admin, 'leave.review', { leaveId: lv.leaveId, decision: 'REJECT', note: '+cmd|calc' }));
  const rec = records(sys, 'LeaveRequests')[0];
  assert.strictEqual(rec.Reason, '=IMPORTXML("http://evil","//a")'); assert.strictEqual(rec.ReviewNote, '+cmd|calc'); assert.strictEqual(rec.TypeDetail, '@SUM(A1)');
});


/* ================================================================== QR CODE */
test('Q01', 'QR Code: ค่าอ้างอิงตามมาตรฐาน (Reed-Solomon "HELLO WORLD" 1-Q, Format info ระดับ M, Version info, ตำแหน่ง Alignment)', () => {
  const I = loadQR()._internal;
  assert.deepStrictEqual(Array.from(I.rsRemainder([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236], I.rsDivisor(13))),
    [168, 72, 22, 82, 217, 54, 156, 0, 46, 15, 180, 122, 16]);
  // ตาราง Format information ระดับ M (mask 0–7)
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7].map(m => I.formatBits(m).toString(2).padStart(15, '0')),
    ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000']);
  assert.deepStrictEqual([7, 8, 9, 10].map(v => I.versionBits(v).toString(16)), ['7c94', '85bc', '9a99', 'a4d3']);
  assert.deepStrictEqual(Array.from(I.alignPos(7)), [6, 22, 38]);
  assert.deepStrictEqual(Array.from(I.alignPos(10)), [6, 28, 50]);
});

test('Q02', 'QR Code: สร้างแล้วถอดกลับได้ข้อความเดิมทุกเวอร์ชัน 1–10 (ลิงก์ Apps Script, ภาษาไทย, ขอบความจุ) และยาวเกินแจ้งเตือน', () => {
  const QR = loadQR();
  const url = 'https://script.google.com/macros/s/AKfycbyY0o0SHUf-neoASe8tBGYB9fJzBzjtQqo9oihKhwHVbw4lRfLJ7UWM-xDTMIPr1HHF/exec';
  const texts = [url, 'ระบบลงเวลา โรงเรียนวัดเสาหิน', 'a'];
  // ขอบความจุโหมด Byte ระดับ M: v1=14 v2=26 v3=42 v4=62 v5=84 v6=106 v7=122 v8=152 v9=180 v10=213
  [14, 15, 26, 27, 42, 43, 62, 63, 84, 85, 106, 107, 122, 123, 152, 153, 180, 181, 213].forEach(n =>
    texts.push(Array.from({ length: n }, (_, i) => String.fromCharCode(33 + (i * 7) % 90)).join('')));
  const versions = new Set();
  texts.forEach(t => {
    const q = QR.encode(t);
    const d = decodeQR(q.modules);
    assert.strictEqual(d.text, t, 'round trip v' + q.version);
    versions.add(q.version);
  });
  assert.deepStrictEqual([...versions].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.strictEqual(QR.encode(url).version, 7);
  assert.strictEqual(QR.encode('x'.repeat(14)).version, 1); assert.strictEqual(QR.encode('x'.repeat(15)).version, 2);
  assert.throws(() => QR.encode('x'.repeat(214)), /ยาวเกินไป/);
  assert.ok(/^<svg [^>]*viewBox="0 0 53 53"/.test(QR.svg(url)), 'SVG มีขอบขาว 4 ช่อง (45 + 8)');
});

/* ================================================================== แชร์ระบบ / เพิ่มหลายคน */
test('M10', 'ลิงก์ระบบสำหรับแชร์/QR: ใช้ /exec เสมอ, ผู้บริหารเรียกได้, บุคลากรทั่วไปเรียกไม่ได้', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1), ex = addTeacher(sys, 2, 'EXECUTIVE');
  const l = ok(sys.api(sys.admin, 'admin.appLink', {}));
  assert.ok(/^https:\/\/script\.google\.com\/macros\/s\/\S+\/exec$/.test(l.url), l.url);
  assert.strictEqual(l.school, 'โรงเรียนวัดเสาหิน จังหวัดเชียงใหม่');
  sys.env.state.serviceUrl = 'https://script.google.com/macros/s/ABC/dev';
  assert.strictEqual(ok(sys.api(ex.token, 'admin.appLink', {})).url, 'https://script.google.com/macros/s/ABC/exec');
  expectErr(sys.api(t.token, 'admin.appLink', {}), 'FORBIDDEN');
});

test('M11', 'เพิ่มบุคลากรหลายคน: ตรวจทุกแถวก่อน (ผิด 1 แถว = ไม่สร้างเลย), สร้างชื่อผู้ใช้จากรหัส, แปลงตำแหน่ง, รหัสชั่วคราวใช้ได้และบังคับเปลี่ยน', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1); // T001 / teacher1
  ok(sys.api(sys.admin, 'emp.create', { fullName: 'นายผู้ใช้ ชื่อซ้ำ', staffCode: 'X9', position: 'ครู', username: 't1234' }));
  const before = records(sys, 'Employees').length;
  const bad = expectErr(sys.api(sys.admin, 'emp.bulkCreate', { rows: [
    { staffCode: 'T101', fullName: 'นางสาวมาลี ศรีสุข', position: 'ครูชำนาญการ' },
    { staffCode: 'T001', fullName: 'นายรหัส ซ้ำของเดิม', position: '' },
    { staffCode: 'T101', fullName: 'นายรหัส ซ้ำในรายการ', position: '' },
    { staffCode: 'T102', fullName: 'ชื่อเดียว', position: '' }
  ] }), 'VALIDATION');
  assert.deepStrictEqual(bad.data.rows.map(r => r.line), [2, 3, 4]);
  assert.ok(/มีในระบบแล้ว/.test(bad.data.rows[0].message) && /ซ้ำในรายการ/.test(bad.data.rows[1].message), JSON.stringify(bad.data.rows));
  assert.strictEqual(records(sys, 'Employees').length, before, 'ไม่มีบัญชีใดถูกสร้าง');
  const res = ok(sys.api(sys.admin, 'emp.bulkCreate', { rows: [
    { staffCode: 'T101', fullName: 'นางสาวมาลี ศรีสุข', position: 'ครูชำนาญการ' },
    { staffCode: '1234', fullName: 'นายสมชาย รักเรียน', position: 'ธุรการ' },
    { staffCode: 'P1', fullName: 'นายดี มีสุข', position: 'ผู้อำนวยการโรงเรียน' },
    { staffCode: 'J7', fullName: 'นางแม่บ้าน ใจงาม', position: 'แม่บ้าน' }
  ] }));
  assert.strictEqual(res.created.length, 4);
  assert.deepStrictEqual(res.created.map(c => c.username), ['t101', 't1234.2', 'userp1', 'userj7']);
  assert.deepStrictEqual(res.created.map(c => c.position), ['ครู', 'บุคลากรทางการศึกษา', 'ผู้อำนวยการ', 'เจ้าหน้าที่อื่น ๆ']);
  const recs = records(sys, 'Employees').filter(e => res.created.some(c => c.employeeId === e.EmployeeID));
  assert.ok(recs.every(e => e.Status === 'ACTIVE' && e.MustChangePassword === true && e.Role === 'USER' && !String(e.PasswordHash).includes(res.created[0].tempPassword)));
  const l = ok(sys.login('t101', res.created[0].tempPassword));
  assert.strictEqual(l.mustChangePassword, true);
  assert.ok(records(sys, 'AuditLogs').some(a => a.Action === 'EMPLOYEE_BULK_CREATE'));
  expectErr(sys.api(sys.admin, 'emp.bulkCreate', { rows: Array.from({ length: 51 }, (_, i) => ({ staffCode: 'Z' + i, fullName: 'นายทดสอบ คนที่' })) }), 'VALIDATION');
  expectErr(sys.api(sys.admin, 'emp.bulkCreate', { rows: [] }), 'VALIDATION');
  expectErr(sys.api(t.token, 'emp.bulkCreate', { rows: [{ staffCode: 'Q1', fullName: 'นายไม่มี สิทธิ์' }] }), 'FORBIDDEN');
});

test('H01', 'หน้าแรกเตือน "ลงเวลาไม่ครบ": ไม่ลงเวลาออก/เข้า/ขาดงานย้อนหลัง, ไม่นับวันนี้และวันหยุด, ซ่อนวันที่ยื่นคำร้อง/ใบลารออนุมัติแล้ว', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1);
  sys.at('2026-11-09 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));           // จ. ลืมลงเวลาออก
  sys.at('2026-11-10 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-10 16:40:00'); ok(sys.api(t.token, 'att.checkOut', INSIDE));          // อ. ครบ
  // พ. 11 ไม่มา, พฤ. 12 ไม่มา, ศ. 13 ไม่มา, ส.-อา. หยุด
  sys.at('2026-11-16 09:00:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));           // จ. 16 = วันนี้ (ไม่นับ)
  let d = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.deepStrictEqual(d.issues.map(x => [x.date, x.kind]), [['2026-11-13', 'ABSENT'], ['2026-11-12', 'ABSENT'], ['2026-11-11', 'ABSENT'], ['2026-11-09', 'MISSING_OUT']]);
  assert.strictEqual(d.issues[3].checkIn, '07:50'); assert.strictEqual(d.issues[0].dayName, 'ศ.');
  // ยื่นคำร้องแก้เวลาออกวันที่ 9 และใบลาวันที่ 12 → ซ่อน
  ok(sys.api(t.token, 'corr.submit', { date: '2026-11-09', type: 'OUT', time: '16:35', reason: 'ลืมกดลงเวลาออก' }));
  ok(sys.api(t.token, 'leave.submit', { type: 'SICK', startDate: '2026-11-12', endDate: '2026-11-12' }));
  d = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.deepStrictEqual(d.issues.map(x => x.date), ['2026-11-13', '2026-11-11']);
});

/* ================================================================== FIRST RUN (ติดตั้งแบบง่าย) */
function freshEnv() {
  // ติดตั้งแบบง่าย: วางโค้ด → Deploy → เปิดเว็บ (ไม่รัน SetupSystem จาก Editor)
  const env = createGasEnv({ printErrors: !!process.env.DEBUG });
  env.state.props.PBKDF2_ITERATIONS = '20000';
  env.clock.setBkk('2026-11-09 07:00:00');
  env.state.activeEmail = ''; // ผู้เยี่ยมชมเว็บแอป
  return env;
}
const ADMIN_FORM = { fullName: 'นายผู้ดูแล คนแรก', staffCode: 'A001', position: 'ครู', username: 'first.admin', password: 'FirstAdm1n2026', confirmPassword: 'FirstAdm1n2026' };

test('F01', 'ติดตั้งอัตโนมัติเมื่อเปิดเว็บครั้งแรก: สร้างฐานข้อมูล/ชีต/กุญแจ และรหัสติดตั้ง (ไม่เปิดเผยรหัสในหน้าเว็บ)', () => {
  const env = freshEnv();
  const cfg = ok(env.call('getPublicConfig'));
  assert.strictEqual(cfg.setupComplete, true); assert.strictEqual(cfg.needsFirstAdmin, true);
  const p = env.state.props;
  assert.ok(p.SPREADSHEET_ID && p.PASSWORD_PEPPER && p.SETUP_CODE);
  assert.ok(!JSON.stringify(cfg).includes(p.SETUP_CODE) && !JSON.stringify(cfg).includes(p.SPREADSHEET_ID));
  const ss = env.SpreadsheetApp.openById(p.SPREADSHEET_ID);
  assert.strictEqual(ss.getName(), 'ฐานข้อมูลระบบลงเวลา โรงเรียนวัดเสาหิน');
  assert.strictEqual(ss.getSheets().length, 12); // 11 ชีตข้อมูล + ชีต "เริ่มต้นใช้งาน"
  assert.ok(JSON.stringify(ss.getSheetByName('เริ่มต้นใช้งาน').rows).includes(p.SETUP_CODE));
  const html = env.context.doGet({}).getContent();
  assert.ok(!html.includes(p.SETUP_CODE));
  const again = ok(env.call('getPublicConfig'));
  assert.strictEqual(env.state.props.SETUP_CODE, p.SETUP_CODE); assert.strictEqual(again.needsFirstAdmin, true);
});

test('F02', 'รหัสติดตั้งผิด → ปฏิเสธ และจำกัดจำนวนครั้ง (20 ครั้ง/ชม.)', () => {
  const env = freshEnv();
  env.call('getPublicConfig');
  const r = expectErr(env.call('firstRunSetup', Object.assign({ setupCode: 'AAAA-BBBB-CCCC' }, ADMIN_FORM)), 'VALIDATION');
  assert.strictEqual(r.data.field, 'setupCode');
  expectErr(env.call('firstRunSetup', Object.assign({ setupCode: '' }, ADMIN_FORM)), 'VALIDATION');
  for (let i = 0; i < 19; i++) env.call('firstRunSetup', Object.assign({ setupCode: 'WRONG-' + i }, ADMIN_FORM));
  expectErr(env.call('firstRunSetup', Object.assign({ setupCode: env.state.props.SETUP_CODE }, ADMIN_FORM)), 'LOCKED');
  assert.strictEqual(env.SpreadsheetApp.openById(env.state.props.SPREADSHEET_ID).getSheetByName('Employees')._records().length, 0);
});

test('F03', 'รหัสถูกต้อง → สร้างผู้ดูแลระบบ + ตั้งพิกัด/เวลา + เข้าสู่ระบบทันที; รหัสถูกลบ; ใช้ซ้ำไม่ได้', () => {
  const env = freshEnv();
  env.call('getPublicConfig');
  const code = env.state.props.SETUP_CODE;
  expectErr(env.call('firstRunSetup', Object.assign({ setupCode: code }, ADMIN_FORM, { password: 'short', confirmPassword: 'short' })), 'VALIDATION');
  expectErr(env.call('firstRunSetup', Object.assign({ setupCode: code, settings: { WORK_START_TIME: '09:00', LATE_AFTER_TIME: '08:00' } }, ADMIN_FORM)), 'VALIDATION');
  const d = ok(env.call('firstRunSetup', Object.assign({ setupCode: code.toLowerCase().replace(/-/g, ' '), settings: {
    SCHOOL_LAT: '18.7883', SCHOOL_LNG: '98.9853', WORK_START_TIME: '07:30', LATE_AFTER_TIME: '08:00', WORK_END_TIME: '16:30', SETTINGS_CONFIRMED: true } }, ADMIN_FORM)));
  assert.strictEqual(d.user.role, 'ADMIN'); assert.strictEqual(d.mustChangePassword, false);
  const ov = ok(env.call('api', d.token, 'admin.overview', {}));
  assert.deepStrictEqual(ov.warnings, []);
  const st = ok(env.call('api', d.token, 'settings.get', {})).values;
  assert.deepStrictEqual([st.SCHOOL_LAT, st.WORK_START_TIME, st.LATE_AFTER_TIME, st.SETTINGS_CONFIRMED], ['18.7883', '07:30', '08:00', 'TRUE']);
  assert.ok(!('SETUP_CODE' in env.state.props));
  assert.strictEqual(env.SpreadsheetApp.openById(env.state.props.SPREADSHEET_ID).getSheetByName('เริ่มต้นใช้งาน'), null);
  assert.strictEqual(ok(env.call('getPublicConfig')).needsFirstAdmin, false);
  expectErr(env.call('firstRunSetup', Object.assign({ setupCode: code }, ADMIN_FORM, { username: 'second.admin', staffCode: 'A002' })), 'ALREADY_SETUP');
  ok(env.call('login', 'first.admin', 'FirstAdm1n2026', {}));
  const aud = env.SpreadsheetApp.openById(env.state.props.SPREADSHEET_ID).getSheetByName('AuditLogs')._records();
  assert.ok(aud.some(a => a.Action === 'FIRST_RUN_SETUP'));
});

test('F04', 'ระบบที่ติดตั้งแบบเดิม (CreateFirstAdmin) ไม่แสดงหน้าติดตั้ง และเรียก firstRunSetup ไม่ได้', () => {
  const sys = newSystem();
  assert.strictEqual(ok(sys.env.call('getPublicConfig')).needsFirstAdmin, false);
  expectErr(sys.env.call('firstRunSetup', Object.assign({ setupCode: 'ABCD-EFGH-JKLM' }, ADMIN_FORM)), 'ALREADY_SETUP');
});

test('F05', 'อัปเดตโค้ดเวอร์ชันใหม่: เปิดเว็บแล้วระบบเพิ่มคอลัมน์ที่ขาดให้อัตโนมัติ โดยข้อมูลเดิมอยู่ครบ', () => {
  const sys = newSystem();
  const t = addTeacher(sys, 1);
  assert.strictEqual(sys.env.state.props.INSTALLED_VERSION, sys.env.context.APP.VERSION);
  // จำลองฐานข้อมูลจากเวอร์ชันเก่า: ไม่มีคอลัมน์ Corrected ใน DailySummary
  sys.at('2026-11-09 07:50:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  const sh = sheet(sys, 'DailySummary');
  const ci = sh.rows[0].indexOf('Corrected');
  sh.rows.forEach(r => r.splice(ci, 1));
  sys.env.state.props.INSTALLED_VERSION = '0.9.0';
  expectErr(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' }), 'NOT_SETUP');
  ok(sys.env.call('getPublicConfig')); // ผู้ใช้คนแรกเปิดหน้าเว็บหลังอัปเดต
  assert.strictEqual(sys.env.state.props.INSTALLED_VERSION, sys.env.context.APP.VERSION);
  assert.ok(sheet(sys, 'DailySummary').rows[0].includes('Corrected'));
  const rep = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' }));
  assert.strictEqual(rep.tables[0].rows.find(r => r.employeeId === t.id).checkIn, '07:50');
});

/* ================================================================== RUN */
/* ================================================================ SIGN-OFF: ลายเซ็นสแกน + ลงนามรับรอง */
const SIG_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHgAAAAoCAYAAAA16j4lAAAAsklEQVR42u3awRGDMBAEQQVBEA7REV8cDsLnYln3Y/5TGg6pEOd6vQ96sQgCQ2AIDIEhMASGwAJDYDwn8IRL8lsIPMGi/BYDJ8ryW9iDJ1yU39Iha8IXk9/iKdrUFPiZmnI/U1Pu96un8u5F5bf4JWvCX5N/7Wdqyv3sieV+Trrlfqam3M/UlPsdU9Ptl3z1lngF9zi/9Iv04fedn99a/JMFgSEwBIbAEBgCCwyBITAC+AB5nXNDZjs/6AAAAABJRU5ErkJggg==';
const SIG_PNG2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAAAyCAYAAADbYdBlAAAA30lEQVR42u3bMQqEQBAF0Ynn/mfscxiZmIig/p7hBZUXTX3YhXHMOQeQwhEgQAgQECAECAgQAgQECAECAoQAAQFCgIAAIUDgtQCruSS/jf1OwWosym9jv6tgR1l+G/vdSVbzI/Jb3O+JaDU/JL8F/ayaX9TPqvlF/ayaX9Tvq9Wkj8pvEb+/ZEfzY/IL+Vk1v6if3zz8on7+CfKL+lk1v6ifVfOL+g2r5pf06/x0qOMTIn4v+3V/SFn89vbzLBy+CYEAAQFCgIAAIUBAgBAgIEAIEBAgBAgIEAIEBIj1OQDu41kM/u3hdAAAAABJRU5ErkJggg==';
const SIG_TINY = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAIklEQVR42mMQ0ahgQMLPcGEGNIU4NeFTiKKBGIVgPDIVAgBvZlH/WsUUzwAAAABJRU5ErkJggg==';
const NAME = (n) => regForm(n).fullName;

test('SG01', 'ลายเซ็นสแกน: เฉพาะผู้บริหาร/ผู้ดูแลระบบ, รับเฉพาะ PNG ขนาดพอเหมาะ (ไม่เกิน 45,000 ตัวอักษร), 1 คน 1 ลายเซ็น แทนที่/ลบได้, Audit ไม่เก็บภาพ', () => {
  const sys = newSystem({ now: '2026-11-09 07:00:00' });
  const t = addTeacher(sys, 1);
  const ex = addTeacher(sys, 2, 'EXECUTIVE');
  ['sign.save', 'sign.month', 'sign.certify', 'sign.print', 'report.signBookMonth'].forEach(a => expectErr(sys.api(t.token, a, { image: SIG_PNG }), 'FORBIDDEN'));
  expectErr(sys.api(ex.token, 'sign.save', { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' }), 'VALIDATION');
  expectErr(sys.api(ex.token, 'sign.save', { image: 'data:image/png;base64,' + Buffer.from('this is not a png image at all!!').toString('base64') }), 'VALIDATION');
  expectErr(sys.api(ex.token, 'sign.save', { image: SIG_TINY }), 'VALIDATION');
  expectErr(sys.api(ex.token, 'sign.save', { image: 'data:image/png;base64,' + 'A'.repeat(45000) }), 'VALIDATION');
  expectErr(sys.api(ex.token, 'sign.save', { image: SIG_PNG + '"><script>' }), 'VALIDATION');
  let m = ok(sys.api(ex.token, 'sign.month', { year: 2026, month: 11, withSignature: true }));
  assert.deepStrictEqual([m.hasSignature, m.signature.image], [false, '']);
  assert.strictEqual(ok(sys.api(ex.token, 'sign.save', { image: SIG_PNG })).image, SIG_PNG);
  ok(sys.api(ex.token, 'sign.save', { image: SIG_PNG2 })); // แทนที่ของเดิม
  const rows = records(sys, 'Signatures');
  assert.deepStrictEqual([rows.length, rows[0].EmployeeID, rows[0].Width, rows[0].Height], [1, ex.id, 160, 50]);
  m = ok(sys.api(ex.token, 'sign.month', { year: 2026, month: 11, withSignature: true }));
  assert.deepStrictEqual([m.hasSignature, m.signature.image], [true, SIG_PNG2]);
  assert.strictEqual(ok(sys.api(ex.token, 'sign.month', { year: 2026, month: 11 })).signature, undefined, 'ไม่ส่งภาพซ้ำทุกครั้ง');
  ok(sys.api(ex.token, 'sign.remove', {}));
  assert.strictEqual(records(sys, 'Signatures').length, 0);
  expectErr(sys.api(ex.token, 'sign.remove', {}), 'NOT_FOUND');
  const logs = records(sys, 'AuditLogs');
  assert.ok(logs.some(a => a.Action === 'SIGNATURE_UPDATE') && logs.some(a => a.Action === 'SIGNATURE_REMOVE'));
  assert.ok(!logs.some(a => /base64|iVBOR/.test(a.Details || '')), 'Audit Log ไม่เก็บภาพลายเซ็น');
});

test('SG02', 'ลงนามรับรองย้อนหลังหลายวันในครั้งเดียว: ต้องมีลายเซ็นก่อน, ข้ามวันที่ลงนามไม่ได้ (วันข้างหน้า/วันนี้ก่อนเลิกงาน/ก่อนเริ่มใช้ระบบ/มีผู้ลงนามแล้ว/คนเดียวกันสองบทบาท), ยกเลิกได้เฉพาะเจ้าของหรือผู้ดูแลระบบ', () => {
  const sys = newSystem({ now: '2026-11-02 07:00:00' }); // จันทร์
  const t = addTeacher(sys, 1);
  const dir = addTeacher(sys, 2, 'EXECUTIVE');
  const dep = addTeacher(sys, 3, 'EXECUTIVE');
  ok(sys.api(sys.admin, 'settings.save', { values: { DIRECTOR_NAME: NAME(2), DIRECTOR_POSITION: 'ผู้อำนวยการโรงเรียนวัดเสาหิน' } }));
  sys.at('2026-11-02 07:40:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-03 08:40:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-05 15:00:00'); // พฤหัส ยังไม่เลิกงาน
  let m = ok(sys.api(dir.token, 'sign.month', { year: 2026, month: 11 }));
  const all = Array.from(m.days, d => d.date);
  assert.deepStrictEqual(all, ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']);
  assert.deepStrictEqual([m.defaultRole, m.positions.CERTIFIER], ['CERTIFIER', 'ผู้อำนวยการโรงเรียนวัดเสาหิน']);
  assert.deepStrictEqual(Array.from(m.days, d => d.signable), [true, true, true, false]);
  assert.deepStrictEqual([m.days[0].counts.came, m.days[1].counts.late, m.days[2].counts.came], [1, 1, 0]);
  expectErr(sys.api(dir.token, 'sign.certify', { role: 'CERTIFIER', dates: all }), 'NO_SIGNATURE');
  ok(sys.api(dir.token, 'sign.save', { image: SIG_PNG }));
  ok(sys.api(dep.token, 'sign.save', { image: SIG_PNG2 }));
  expectErr(sys.api(dir.token, 'sign.certify', { role: 'BOSS', dates: all }), 'VALIDATION');
  expectErr(sys.api(dir.token, 'sign.certify', { role: 'CERTIFIER', dates: [] }), 'VALIDATION');
  expectErr(sys.api(dir.token, 'sign.certify', { role: 'CERTIFIER', dates: ['2026-11-31'] }), 'VALIDATION');
  // ลงนามย้อนหลังทีเดียวหลายวัน — วันนี้ (ยังไม่เลิกงาน), วันข้างหน้า และวันก่อนเริ่มใช้ระบบถูกข้าม
  let r = ok(sys.api(dir.token, 'sign.certify', { role: 'CERTIFIER', dates: all.concat(['2026-10-30', '2026-11-20', '2026-11-02']) }));
  assert.strictEqual(r.signed, 3);
  assert.deepStrictEqual([r.skipped.early, r.skipped.before, r.skipped.signed, r.skipped.self], [2, 1, 0, 0]);
  assert.ok(/^ลงนามรับรองบัญชีลงเวลาแล้ว 3 วัน \(ข้าม:/.test(r.message), r.message);
  expectErr(sys.api(dir.token, 'sign.certify', { role: 'CERTIFIER', dates: all.slice(0, 3) }), 'VALIDATION'); // ลงนามแล้วทุกวัน
  expectErr(sys.api(dir.token, 'sign.certify', { role: 'CHECKER', dates: all.slice(0, 1) }), 'VALIDATION'); // คนเดียวกันสองบทบาท
  r = ok(sys.api(dep.token, 'sign.certify', { role: 'CHECKER', position: 'รองผู้อำนวยการโรงเรียน', dates: all.slice(0, 2) }));
  assert.strictEqual(r.signed, 2);
  sys.at('2026-11-05 16:40:00'); // หลังเลิกงาน: วันนี้ลงนามได้
  assert.strictEqual(ok(sys.api(dir.token, 'sign.certify', { role: 'CERTIFIER', dates: ['2026-11-05'] })).signed, 1);
  m = ok(sys.api(dep.token, 'sign.month', { year: 2026, month: 11 }));
  assert.deepStrictEqual(Array.from(m.days, d => d.certifier && d.certifier.name), [NAME(2), NAME(2), NAME(2), NAME(2)]);
  assert.deepStrictEqual([m.days[0].checker.position, m.days[0].checker.mine, m.days[0].certifier.mine, m.defaultRole], ['รองผู้อำนวยการโรงเรียน', true, false, 'CHECKER']);
  // ยกเลิก: คนอื่นยกเลิกไม่ได้ / เจ้าของยกเลิกได้ / ผู้ดูแลระบบยกเลิกได้
  expectErr(sys.api(dep.token, 'sign.revoke', { date: '2026-11-02', role: 'CERTIFIER' }), 'FORBIDDEN');
  ok(sys.api(dep.token, 'sign.revoke', { date: '2026-11-02', role: 'CHECKER' }));
  ok(sys.api(sys.admin, 'sign.revoke', { date: '2026-11-03', role: 'CERTIFIER' }));
  expectErr(sys.api(sys.admin, 'sign.revoke', { date: '2026-11-03', role: 'CERTIFIER' }), 'NOT_FOUND');
  const offs = records(sys, 'SignOffs');
  assert.deepStrictEqual(offs.map(o => o.Date + ' ' + o.Role).sort(), ['2026-11-02 CERTIFIER', '2026-11-03 CHECKER', '2026-11-04 CERTIFIER', '2026-11-05 CERTIFIER']);
  assert.ok(offs.every(o => o.SignedAt >= '2026-11-05'), 'บันทึกวันเวลาที่ลงนามจริง (ย้อนหลัง)');
  const acts = records(sys, 'AuditLogs').map(a => a.Action);
  assert.ok(acts.includes('SIGNOFF') && acts.includes('SIGNOFF_REVOKE'));
});

test('SG03', 'พิมพ์บัญชีลงเวลา: รายงานรายวันบอกผู้ลงนาม (ไม่ส่งภาพ), ภาพลายเซ็นส่งเฉพาะของผู้ที่ลงนามในช่วงนั้น, พิมพ์ทั้งเดือน 1 หน้าต่อวัน (รวมวันหยุดที่มีผู้มาปฏิบัติงาน)', () => {
  const sys = newSystem({ now: '2026-11-02 07:00:00' });
  const t = addTeacher(sys, 1);
  const dir = addTeacher(sys, 2, 'EXECUTIVE');
  const other = addTeacher(sys, 3, 'EXECUTIVE');
  ok(sys.api(dir.token, 'sign.save', { image: SIG_PNG }));
  ok(sys.api(other.token, 'sign.save', { image: SIG_PNG2 })); // มีลายเซ็นแต่ไม่ได้ลงนาม → ห้ามส่งออกไป
  sys.at('2026-11-02 07:40:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE));
  sys.at('2026-11-07 09:00:00'); ok(sys.api(t.token, 'att.checkIn', INSIDE)); // เสาร์ ปฏิบัติงานวันหยุด
  sys.at('2026-11-09 17:00:00');
  ok(sys.api(dir.token, 'sign.certify', { role: 'CERTIFIER', dates: ['2026-11-02', '2026-11-03'] }));
  let d = ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-02' }));
  assert.deepStrictEqual([d.signOffs.certifier.name, d.signOffs.checker], [NAME(2), null]);
  assert.ok(!/base64/.test(JSON.stringify(d)), 'รายงานรายวันไม่ส่งภาพลายเซ็น');
  assert.strictEqual(ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-04' })).signOffs.certifier, null);
  let p = ok(sys.api(sys.admin, 'sign.print', { date: '2026-11-02' }));
  assert.strictEqual(p.days['2026-11-02'].CERTIFIER.name, NAME(2));
  assert.deepStrictEqual(Object.values(p.images), [SIG_PNG]);
  p = ok(sys.api(sys.admin, 'sign.print', { date: '2026-11-04' }));
  assert.deepStrictEqual([Object.keys(p.days).length, Object.keys(p.images).length], [0, 0]);
  expectErr(sys.api(sys.admin, 'sign.print', { date: 'x' }), 'VALIDATION');
  const mb = ok(sys.api(dir.token, 'report.signBookMonth', { year: 2026, month: 11 }));
  assert.deepStrictEqual(Array.from(mb.pages, x => x.date), ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07', '2026-11-09']);
  const sat = mb.pages.find(x => x.date === '2026-11-07');
  assert.deepStrictEqual([sat.dayInfo.isWorkday, sat.rows.find(x => x.fullName === NAME(1)).checkIn], [false, '09:00']);
  const first = mb.pages[0];
  assert.deepStrictEqual([first.signBook.day, first.signBook.month, first.signBook.year], [2, 'พฤศจิกายน', 2569]);
  assert.strictEqual(first.rows.find(x => x.fullName === NAME(1)).checkIn, '07:40');
  assert.deepStrictEqual(Object.keys(mb.signOffs).sort(), ['2026-11-02', '2026-11-03']);
  assert.deepStrictEqual(Object.keys(mb.images), [dir.id]);
  assert.ok(records(sys, 'AuditLogs').some(a => a.Action === 'SIGNBOOK_PRINT'));
  expectErr(sys.api(dir.token, 'report.signBookMonth', { year: 2026, month: 12 }), 'VALIDATION');
});

test('SG04', 'อัปเดตจากเวอร์ชันเดิม: เปิดเว็บครั้งแรกสร้างชีต Signatures/SignOffs ให้เอง และรายงานรายวันใช้ได้แม้ยังไม่ได้อัปเกรด', () => {
  const sys = newSystem({ now: '2026-11-09 17:00:00' });
  const ss = sys.env.SpreadsheetApp.openById(sys.env.state.props.SPREADSHEET_ID);
  ['Signatures', 'SignOffs'].forEach(n => ss.deleteSheet(ss.getSheetByName(n)));
  assert.strictEqual(ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' })).signOffs, null);
  sys.env.state.props.INSTALLED_VERSION = '1.19.0';
  ok(sys.env.call('getPublicConfig'));
  assert.ok(ss.getSheetByName('Signatures') && ss.getSheetByName('SignOffs'));
  assert.ok(ok(sys.api(sys.admin, 'report.daily', { date: '2026-11-09' })).signOffs);
});

/* ================================================================ กิจกรรมนอกโรงเรียน (เช่น เข้าค่ายลูกเสือ): ลงเวลาได้ทุกที่เฉพาะวันที่เลือก */
const CAMP = { lat: SCHOOL.lat + 0.25, lng: SCHOOL.lng + 0.1, accuracy: 850 }; // ค่ายลูกเสือ ~29 กม. สัญญาณ GPS ไม่แม่นยำ
const CAMP_DAYS = { startDate: '2026-12-16', endDate: '2026-12-18', type: 'OFFSITE_ACTIVITY', title: 'เข้าค่ายลูกเสือ-เนตรนารี' };

test('OS01', 'กิจกรรมนอกโรงเรียน: ผู้ดูแลระบบและผู้บริหาร (ผอ.) เพิ่ม/แก้ไข/ลบได้ · ผู้บริหารแก้วันหยุดไม่ได้ · บุคลากรทั่วไปไม่มีสิทธิ์', () => {
  const sys = newSystem({ now: '2026-12-14 07:00:00' });
  const t = addTeacher(sys, 1);
  const ex = addTeacher(sys, 2, 'EXECUTIVE');
  expectErr(sys.api(t.token, 'cal.add', CAMP_DAYS), 'FORBIDDEN');
  expectErr(sys.api(t.token, 'cal.list', { year: 2026 }), 'FORBIDDEN');
  const r = ok(sys.api(ex.token, 'cal.add', CAMP_DAYS));
  assert.strictEqual(r.added, 3);
  assert.ok(/ลงเวลาได้ทุกที่/.test(r.message), r.message);
  // ผู้บริหาร: วันหยุด/วันทำงานพิเศษ เพิ่มไม่ได้ และเปลี่ยนกิจกรรมเป็นวันหยุดไม่ได้
  expectErr(sys.api(ex.token, 'cal.add', { startDate: '2026-12-21', endDate: '2026-12-21', type: 'SPECIAL_HOLIDAY', title: 'หยุดพิเศษ' }), 'FORBIDDEN');
  expectErr(sys.api(ex.token, 'cal.add', { startDate: '2026-12-19', endDate: '2026-12-19', type: 'SPECIAL_WORKDAY', title: 'ทำงานวันเสาร์' }), 'FORBIDDEN');
  const toHoliday = { oldStartDate: '2026-12-16', oldEndDate: '2026-12-18', oldType: 'OFFSITE_ACTIVITY', oldTitle: CAMP_DAYS.title,
    startDate: '2026-12-16', endDate: '2026-12-18', type: 'SPECIAL_HOLIDAY', title: CAMP_DAYS.title };
  expectErr(sys.api(ex.token, 'cal.updateRange', toHoliday), 'FORBIDDEN');
  let c = ok(sys.api(ex.token, 'cal.list', { year: 2026 }));
  assert.deepStrictEqual([c.canEdit, c.canEditOffsite], [false, true]);
  assert.strictEqual(ok(sys.api(sys.admin, 'cal.list', { year: 2026 })).canEdit, true);
  const g = c.groups.find(x => x.type === 'OFFSITE_ACTIVITY');
  assert.deepStrictEqual([g.start, g.end, g.days, g.typeLabel, g.label], ['2026-12-16', '2026-12-18', 3, 'กิจกรรมนอกโรงเรียน', '16 ธ.ค. – 18 ธ.ค. 2569']);
  const hol = c.groups.find(x => x.type === 'OFFICIAL_HOLIDAY');
  assert.ok(hol, 'มีวันหยุดราชการในปฏิทิน');
  expectErr(sys.api(ex.token, 'cal.removeRange', { startDate: hol.start, endDate: hol.end, type: hol.type, title: hol.title }), 'FORBIDDEN');
  // ผู้บริหารแก้ไขกิจกรรม (ย่อเหลือ 2 วัน เปลี่ยนชื่อ) แล้วลบได้
  ok(sys.api(ex.token, 'cal.updateRange', { oldStartDate: g.start, oldEndDate: g.end, oldType: g.type, oldTitle: g.title,
    startDate: '2026-12-17', endDate: '2026-12-18', type: 'OFFSITE_ACTIVITY', title: 'เข้าค่ายลูกเสือ ป.4-6' }));
  const rows = records(sys, 'WorkCalendar').filter(x => x.Type === 'OFFSITE_ACTIVITY');
  assert.deepStrictEqual(rows.map(x => x.Date).sort(), ['2026-12-17', '2026-12-18']);
  assert.ok(rows.every(x => x.Title === 'เข้าค่ายลูกเสือ ป.4-6' && x.CreatedBy === NAME(2)), JSON.stringify(rows));
  ok(sys.api(ex.token, 'cal.removeRange', { startDate: '2026-12-17', endDate: '2026-12-18', type: 'OFFSITE_ACTIVITY', title: 'เข้าค่ายลูกเสือ ป.4-6' }));
  assert.strictEqual(records(sys, 'WorkCalendar').filter(x => x.Type === 'OFFSITE_ACTIVITY').length, 0);
  assert.ok(records(sys, 'WorkCalendar').some(x => x.Date === hol.start && x.Type === 'OFFICIAL_HOLIDAY'), 'วันหยุดราชการยังอยู่');
  // ผู้ดูแลระบบเพิ่มได้เช่นกัน · ประวัติการแก้ไขบันทึกครบ
  ok(sys.api(sys.admin, 'cal.add', CAMP_DAYS));
  const acts = records(sys, 'AuditLogs').filter(a => /^CALENDAR_/.test(a.Action)).map(a => a.Action);
  assert.deepStrictEqual(acts.slice(-4), ['CALENDAR_ADD', 'CALENDAR_UPDATE', 'CALENDAR_REMOVE', 'CALENDAR_ADD']);
});

test('OS02', 'กิจกรรมนอกโรงเรียน: วันที่เลือกลงเวลาเข้า-ออกได้ทุกที่ (สัญญาณไม่แม่นยำก็ได้) บันทึกพิกัด/ระยะไว้เป็นหลักฐาน · วันอื่นยังต้องอยู่ในรัศมีโรงเรียน', () => {
  const sys = newSystem({ now: '2026-12-14 07:00:00' });
  const t = addTeacher(sys, 1);
  ok(sys.api(sys.admin, 'settings.save', { values: { CHECKOUT_REQUIRES_GPS: true } }));
  sys.at('2026-12-15 07:40:00'); // วันก่อนเข้าค่าย: ตรวจรัศมีตามปกติ
  expectErr(sys.api(t.token, 'att.checkIn', CAMP), 'GPS_ACCURACY');
  expectErr(sys.api(t.token, 'att.checkIn', Object.assign({}, CAMP, { accuracy: 10 })), 'OUT_OF_ZONE');
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).today.offsite, '');
  ok(sys.api(sys.admin, 'cal.add', CAMP_DAYS));
  sys.at('2026-12-16 07:30:00');
  const dash = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.deepStrictEqual([dash.today.offsite, dash.today.isWorkday], [CAMP_DAYS.title, true]);
  const pv = ok(sys.api(t.token, 'att.preview', CAMP));
  assert.deepStrictEqual([pv.ok, pv.offsite, pv.inZone], [true, CAMP_DAYS.title, false]);
  assert.ok(/ลงเวลาได้ทุกที่/.test(pv.message) && /กม\./.test(pv.message), pv.message);
  const r = ok(sys.api(t.token, 'att.checkIn', CAMP));
  assert.deepStrictEqual([r.status, r.offsite, r.inZone, r.gpsChecked], ['ON_TIME', CAMP_DAYS.title, false, true]);
  assert.ok(r.distanceM > 20000 && r.distanceM < 40000, String(r.distanceM));
  sys.at('2026-12-16 16:40:00');
  assert.strictEqual(ok(sys.api(t.token, 'att.checkOut', Object.assign({}, CAMP, { accuracy: 30 }))).status, 'NORMAL');
  const logs = records(sys, 'AttendanceLogs').filter(l => l.Date === '2026-12-16');
  assert.strictEqual(logs.length, 2);
  logs.forEach(l => {
    assert.strictEqual(l.Note, 'กิจกรรมนอกโรงเรียน: ' + CAMP_DAYS.title);
    assert.ok(Number(l.DistanceM) > 20000 && l.Source === 'GPS' && Number(l.Latitude) > 0, JSON.stringify(l));
  });
  assert.strictEqual(records(sys, 'AuditLogs').filter(a => a.Action === 'CHECKIN_REJECTED').length, 2, 'ปฏิเสธเฉพาะวันก่อนเข้าค่าย');
  // รายงานรายวัน: หมายเหตุกิจกรรม + มาปฏิบัติงานตามปกติ
  const rep = ok(sys.api(sys.admin, 'report.daily', { date: '2026-12-16' }));
  assert.ok(/มีกิจกรรมนอกโรงเรียน \(เข้าค่ายลูกเสือ-เนตรนารี\) ลงเวลาได้ทุกที่/.test(rep.tables[0].title), rep.tables[0].title);
  assert.strictEqual(rep.dayInfo.offsite, CAMP_DAYS.title);
  const row = rep.tables[0].rows.find(x => x.employeeId === t.id);
  assert.deepStrictEqual([row.statusCode, row.note], ['PRESENT', CAMP_DAYS.title]);
  assert.strictEqual(ok(sys.api(sys.admin, 'admin.overview', {})).offsite, CAMP_DAYS.title);
  // หลังเข้าค่าย: กลับมาตรวจรัศมีตามปกติ
  sys.at('2026-12-21 07:40:00');
  expectErr(sys.api(t.token, 'att.checkIn', Object.assign({}, CAMP, { accuracy: 10 })), 'OUT_OF_ZONE');
  assert.strictEqual(ok(sys.api(t.token, 'me.dashboard', {})).today.offsite, '');
  assert.strictEqual(ok(sys.api(t.token, 'att.checkIn', INSIDE)).status, 'ON_TIME');
});

test('OS03', 'กิจกรรมนอกโรงเรียนซ้อนกับวันหยุดได้ (ไม่แทนที่วันหยุด/วันหยุดราชการ) · วันหยุดที่มีกิจกรรม ลงเวลาได้แม้ปิดการลงเวลาวันหยุด (นับเป็นปฏิบัติงานวันหยุด ไม่มีใครถูกนับขาด)', () => {
  const sys = newSystem({ now: '2026-12-08 07:00:00' });
  const t = addTeacher(sys, 1), t2 = addTeacher(sys, 2);
  ok(sys.api(sys.admin, 'settings.save', { values: { ALLOW_HOLIDAY_CHECKIN: false } }));
  // ช่วงกิจกรรมคร่อมวันรัฐธรรมนูญ (10 ธ.ค.) → วันหยุดราชการยังอยู่ และกิจกรรมครบทุกวัน
  assert.ok(records(sys, 'WorkCalendar').some(x => x.Date === '2026-12-10' && x.Type === 'OFFICIAL_HOLIDAY'));
  const r10 = ok(sys.api(sys.admin, 'cal.add', { startDate: '2026-12-09', endDate: '2026-12-11', type: 'OFFSITE_ACTIVITY', title: 'อบรมลูกเสือ' }));
  assert.deepStrictEqual([r10.added, r10.updated, r10.kept], [3, 0, 0]);
  assert.deepStrictEqual(records(sys, 'WorkCalendar').filter(x => x.Date === '2026-12-10').map(x => x.Type).sort(), ['OFFICIAL_HOLIDAY', 'OFFSITE_ACTIVITY']);
  // ศุกร์ 18 ธ.ค. เป็นวันหยุดกีฬาสี + ค่ายลูกเสือ ศ.–อา.
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2026-12-18', endDate: '2026-12-18', type: 'SPECIAL_HOLIDAY', title: 'หยุดกีฬาสี' }));
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2026-12-18', endDate: '2026-12-20', type: 'OFFSITE_ACTIVITY', title: 'เข้าค่ายลูกเสือ' }));
  // เพิ่มวันหยุดทับวันกิจกรรมก็ไม่ลบกิจกรรม (คนละชั้น)
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2026-12-18', endDate: '2026-12-18', type: 'SPECIAL_HOLIDAY', title: 'หยุดกีฬาสีประจำปี' }));
  assert.deepStrictEqual(records(sys, 'WorkCalendar').filter(x => x.Date === '2026-12-18').map(x => x.Type + ':' + x.Title).sort(),
    ['OFFSITE_ACTIVITY:เข้าค่ายลูกเสือ', 'SPECIAL_HOLIDAY:หยุดกีฬาสีประจำปี']);
  const c = ok(sys.api(sys.admin, 'cal.list', { year: 2026 }));
  assert.ok(c.groups.some(g => g.type === 'SPECIAL_HOLIDAY' && g.start === '2026-12-18' && g.end === '2026-12-18'));
  assert.ok(c.groups.some(g => g.type === 'OFFSITE_ACTIVITY' && g.start === '2026-12-18' && g.end === '2026-12-20' && g.days === 3));
  assert.ok(c.groups.some(g => g.type === 'OFFICIAL_HOLIDAY' && g.start === '2026-12-10' && g.end === '2026-12-10'), 'วันหยุดราชการไม่ถูกเชื่อมกับช่วงกิจกรรม');
  // วันหยุดราชการที่มีกิจกรรม (10 ธ.ค.): ลงเวลาได้ทุกที่ · นับเป็นปฏิบัติงานวันหยุด
  sys.at('2026-12-10 08:10:00');
  assert.strictEqual(ok(sys.api(t.token, 'att.checkIn', CAMP)).status, 'HOLIDAY');
  // เสาร์ 19 ธ.ค. (ค่าย) ลงเวลาได้แม้ปิดการลงเวลาวันหยุด · อาทิตย์ 27 ธ.ค. (ไม่มีค่าย) ยังลงไม่ได้
  sys.at('2026-12-19 08:10:00');
  const d = ok(sys.api(t.token, 'me.dashboard', {}));
  assert.deepStrictEqual([d.today.isWorkday, d.today.holidayName, d.today.offsite], [false, 'วันหยุดประจำสัปดาห์', 'เข้าค่ายลูกเสือ']);
  assert.strictEqual(ok(sys.api(t.token, 'att.checkIn', CAMP)).status, 'HOLIDAY');
  sys.at('2026-12-27 08:10:00');
  expectErr(sys.api(t.token, 'att.checkIn', INSIDE), 'HOLIDAY');
  // รายงาน: ผู้ไปค่าย = ปฏิบัติงานวันหยุด, ผู้ไม่ไป = วันหยุด (ไม่ขาดงาน) · วันหยุดกีฬาสียังเป็นวันหยุด
  sys.at('2026-12-31 18:00:00');
  const d19 = ok(sys.api(sys.admin, 'report.daily', { date: '2026-12-19' }));
  const st19 = (id) => d19.tables[0].rows.find(x => x.employeeId === id).statusCode;
  assert.deepStrictEqual([st19(t.id), st19(t2.id)], ['HOLIDAY_WORK', 'HOLIDAY']);
  assert.ok(/วันนี้เป็นวันหยุดประจำสัปดาห์/.test(d19.tables[0].title) && /เข้าค่ายลูกเสือ/.test(d19.tables[0].title), d19.tables[0].title);
  assert.ok(ok(sys.api(sys.admin, 'report.daily', { date: '2026-12-18' })).tables[0].rows.every(x => x.statusCode === 'HOLIDAY'));
  // รายงานรายบุคคล: วันกิจกรรมที่เป็นวันหยุด = ปฏิบัติงานวันหยุด พร้อมหมายเหตุชื่อกิจกรรม
  const ind = ok(sys.api(sys.admin, 'report.individual', { employeeId: t.id, from: '2026-12-08', to: '2026-12-20' })).tables[0].rows;
  const day = (ds) => ind.find(x => x.date === ds);
  assert.deepStrictEqual([day('10 ธ.ค. 69').statusCode, day('10 ธ.ค. 69').note], ['HOLIDAY_WORK', 'วันรัฐธรรมนูญ, อบรมลูกเสือ']);
  assert.deepStrictEqual([day('19 ธ.ค. 69').statusCode, day('19 ธ.ค. 69').note], ['HOLIDAY_WORK', 'วันหยุดประจำสัปดาห์, เข้าค่ายลูกเสือ']);
  // ลบกิจกรรม → วันหยุดยังอยู่ · ลบรายวัน (API เดิม) เลือกวันหยุดก่อน ระบุประเภทเพื่อลบกิจกรรม
  ok(sys.api(sys.admin, 'cal.removeRange', { startDate: '2026-12-18', endDate: '2026-12-20', type: 'OFFSITE_ACTIVITY', title: 'เข้าค่ายลูกเสือ' }));
  assert.deepStrictEqual(records(sys, 'WorkCalendar').filter(x => x.Date === '2026-12-18').map(x => x.Type), ['SPECIAL_HOLIDAY']);
  ok(sys.api(sys.admin, 'cal.remove', { date: '2026-12-10' }));
  assert.deepStrictEqual(records(sys, 'WorkCalendar').filter(x => x.Date === '2026-12-10').map(x => x.Type), ['OFFSITE_ACTIVITY']);
  ok(sys.api(sys.admin, 'cal.remove', { date: '2026-12-10', type: 'OFFSITE_ACTIVITY' }));
  assert.strictEqual(records(sys, 'WorkCalendar').filter(x => x.Date === '2026-12-10').length, 0);
  // เพิ่มวันหยุดราชการไทยของปี: วันที่มีแต่กิจกรรมยังได้วันหยุดราชการ
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2028-01-01', endDate: '2028-01-01', type: 'OFFSITE_ACTIVITY', title: 'เดินทางไกล' }));
  ok(sys.api(sys.admin, 'cal.addFixed', { year: 2028 }));
  assert.deepStrictEqual(records(sys, 'WorkCalendar').filter(x => x.Date === '2028-01-01').map(x => x.Type).sort(), ['OFFICIAL_HOLIDAY', 'OFFSITE_ACTIVITY']);
});

test('OS04', 'กิจกรรมนอกโรงเรียน: ยังไม่ได้ตั้งพิกัดโรงเรียนก็ลงเวลาได้ (ไม่มีระยะทาง) แต่ยังต้องส่งพิกัด GPS มาเป็นหลักฐาน', () => {
  const sys = newSystem({ now: '2026-12-14 07:00:00', noGeo: true });
  const t = addTeacher(sys, 1);
  ok(sys.api(sys.admin, 'cal.add', { startDate: '2026-12-16', endDate: '2026-12-16', type: 'OFFSITE_ACTIVITY', title: 'ทัศนศึกษา' }));
  sys.at('2026-12-15 07:45:00');
  expectErr(sys.api(t.token, 'att.checkIn', CAMP), 'GEOFENCE_NOT_SET');
  sys.at('2026-12-16 07:45:00');
  expectErr(sys.api(t.token, 'att.checkIn', {}), 'GPS_INVALID');
  const pv = ok(sys.api(t.token, 'att.preview', CAMP));
  assert.deepStrictEqual([pv.ok, pv.distanceM, pv.offsite], [true, null, 'ทัศนศึกษา']);
  const r = ok(sys.api(t.token, 'att.checkIn', CAMP));
  assert.deepStrictEqual([r.status, r.distanceM, r.offsite], ['ON_TIME', null, 'ทัศนศึกษา']);
  const log = records(sys, 'AttendanceLogs').find(l => l.Date === '2026-12-16');
  assert.ok(Number(log.Latitude) > 0 && log.Note === 'กิจกรรมนอกโรงเรียน: ทัศนศึกษา', JSON.stringify(log));
});

(function run() {
  const results = [];
  const t0 = Date.now();
  const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
  for (const t of tests) {
    if (only && !only.includes(t.id)) continue;
    const s = Date.now();
    try { t.fn(); results.push({ id: t.id, name: t.name, ok: true, ms: Date.now() - s }); process.stdout.write(`✔ ${t.id} ${t.name} (${Date.now() - s} ms)\n`); }
    catch (e) { results.push({ id: t.id, name: t.name, ok: false, ms: Date.now() - s, err: e.stack || String(e) }); process.stdout.write(`✘ ${t.id} ${t.name}\n   ${String(e.stack || e).split('\n').slice(0, 6).join('\n   ')}\n`); }
  }
  const passed = results.filter(r => r.ok).length;
  const summary = `\n${passed}/${results.length} passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`;
  console.log(summary);
  const dir = path.join(__dirname, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const md = ['# ผลการทดสอบ Backend (Apps Script simulator)', '', `รันเมื่อ: ${new Date().toISOString()}  `, `Node.js ${process.version}  `, `ผลรวม: **${passed}/${results.length} ผ่าน**`, '',
    '| รหัส | รายการทดสอบ | ผล | เวลา (ms) |', '|---|---|---|---|',
    ...results.map(r => `| ${r.id} | ${r.name} | ${r.ok ? '✅ ผ่าน' : '❌ ไม่ผ่าน'} | ${r.ms} |`), ''];
  const variant = (process.env.GAS_SRC || 'src') === 'dist' ? '-dist' : '';
  if (variant) md[0] += ' — ชุดติดตั้งแบบง่าย (dist/ 3 ไฟล์)';
  fs.writeFileSync(path.join(dir, 'backend-results' + variant + '.md'), md.join('\n'));
  process.exitCode = passed === results.length ? 0 : 1;
})();
