/**
 * e2e.test.js — ทดสอบหน้าเว็บจริงทั้งระบบด้วย Chromium (Playwright) + GPS จำลอง
 * รัน: node tests/e2e.test.js   (ผลลัพธ์: tests/results/e2e-results.md, ภาพหน้าจอ: docs/screenshots/)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium, devices } = require('playwright');
const { createApp, DEFAULTS } = require('./e2e-server');
const { decode: decodeQR } = require('./qr-decode');

const SHOTS = path.join(__dirname, '..', 'docs', 'screenshots');
const SCHOOL = DEFAULTS.school;
const INSIDE = { latitude: SCHOOL.lat + 0.0004, longitude: SCHOOL.lng, accuracy: 12 };
const OUTSIDE = { latitude: SCHOOL.lat + 0.004, longitude: SCHOOL.lng + 0.002, accuracy: 10 };
const ADMIN_NEW_PW = 'NewAdmin2026ok';

// Chart.js stub (ไม่มีอินเทอร์เน็ตใน sandbox ทดสอบ) — บันทึก config ที่ระบบส่งให้ Chart.js เพื่อตรวจสอบ
const CHART_STUB = `window.Chart = function (el, cfg) {
  (window.__charts = window.__charts || []).push({ id: el.id, type: cfg.type, labels: cfg.data.labels, datasets: cfg.data.datasets.map(function (d) { return { label: d.label, data: d.data, color: d.backgroundColor }; }) });
  var c = el.getContext('2d'); c.fillStyle = '#E3F2FD'; c.fillRect(0, 0, el.width, el.height);
  var n = cfg.data.labels.length, w = el.width / Math.max(n, 1);
  cfg.data.datasets.forEach(function (d, di) { c.fillStyle = typeof d.backgroundColor === 'string' ? d.backgroundColor : '#2A78D6';
    d.data.forEach(function (v, i) { if (v) c.fillRect(i * w + w * 0.2, el.height - 10 - (v * 18) - di * 4, w * 0.6, v * 18); }); });
  this.destroy = function () {};
};
window.Chart.defaults = { font: {} };`;
// Google Fonts ถูกบล็อกใน sandbox: แทนไอคอนด้วยจุดเพื่อไม่ให้ข้อความชื่อไอคอนรบกวนภาพหน้าจอ
const ICON_PLACEHOLDER_CSS = `.ms{-webkit-text-fill-color:transparent;background:radial-gradient(circle at 50% 50%,currentColor 0 30%,transparent 33%)}`;

const results = [];
let browser, app, base;
const pageErrors = [];

async function newPage(o = {}) {
  const ctx = await browser.newContext(Object.assign({}, o.desktop ? { viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 } : devices[o.device || 'Pixel 7'], {
    geolocation: o.geo || INSIDE, permissions: ['geolocation'], locale: 'th-TH', timezoneId: 'Asia/Bangkok', acceptDownloads: true
  }, o.ua ? { userAgent: o.ua } : {}));
  await ctx.route(/cdnjs\.cloudflare\.com/, r => r.fulfill({ status: 200, contentType: 'application/javascript', body: CHART_STUB }));
  await ctx.route(/fonts\.googleapis\.com|fonts\.gstatic\.com/, r => r.fulfill({ status: 200, contentType: 'text/css', body: ICON_PLACEHOLDER_CSS }));
  await ctx.addInitScript(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; });
  // หน้าต้อนรับครั้งแรกแสดงครั้งเดียวต่อเครื่อง — ปิดไว้ในการทดสอบอื่น (ทดสอบแยกด้วย o.welcome)
  await ctx.addInitScript((skip) => { if (skip) { try { localStorage.setItem('wsh_welcome_v1', '1'); } catch (e) { /* ignore */ } } }, !o.welcome);
  if (o.init) await ctx.addInitScript(o.init, o.initArg);
  if (o.routes) await o.routes(ctx);
  const page = await ctx.newPage();
  page.setDefaultTimeout(+(process.env.PW_TIMEOUT || 15000)); // เครื่องทดสอบช้าเป็นบางช่วง → เผื่อเวลา
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('dialog', d => d.dismiss());
  await page.goto(o.base || base);
  await page.waitForSelector('#view-login:not([hidden]), #view-app:not([hidden]), #view-setup:not([hidden])', { timeout: 15000 });
  return page;
}
async function login(page, u, p) {
  await page.fill('#loginUsername', u);
  await page.fill('#loginPassword', p);
  await page.click('#loginBtn');
}
/** เข้าสู่ระบบแล้วรอหน้าหลัก — ถ้าไม่สำเร็จ แจ้งสาเหตุ (ข้อความแจ้งเตือน/หน้าที่ค้างอยู่) แทนการรอจนหมดเวลาเฉย ๆ */
async function loginOk(page, u, p) {
  await login(page, u, p);
  try {
    await page.waitForSelector('#view-app:not([hidden]), #loginAlert:not([hidden])', { timeout: 15000 });
  } catch (e) {
    const views = await page.evaluate(() => Array.from(document.querySelectorAll('.view')).filter(v => !v.hidden).map(v => v.id).join(','));
    throw new Error('login ' + u + ' ไม่ไปถึงหน้าหลักใน 15 วินาที (หน้าที่แสดง: ' + views + ', loading=' + await page.isVisible('#loadingOverlay') + ')');
  }
  if (await page.isVisible('#loginAlert')) {
    const st = await page.evaluate(() => ({ u: document.querySelector('#loginUsername').value, pLen: document.querySelector('#loginPassword').value.length, focus: document.activeElement && document.activeElement.id }));
    throw new Error('login ' + u + ' ไม่สำเร็จ: ' + (await page.textContent('#loginAlertText')) + ' [ช่องกรอกตอนนี้: ' + JSON.stringify(st) + ']');
  }
  await page.waitForSelector('#view-app:not([hidden])');
}
async function modalAction(page, label) {
  await page.locator('.modal-actions .btn', { hasText: label }).last().click();
}
async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: false });
}
async function step(id, name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ id, name, ok: true, ms: Date.now() - t }); console.log(`✔ ${id} ${name} (${Date.now() - t} ms)`); }
  catch (e) { results.push({ id, name, ok: false, ms: Date.now() - t, err: e.message }); console.log(`✘ ${id} ${name}\n   ${e.message.split('\n').slice(0, +(process.env.ERR_LINES || 4)).join('\n   ')}`); }
}
function setClock(t) { return fetch(base + '/__clock?' + encodeURIComponent(t)); }
/** เรนเดอร์ HTML ที่ส่งไปพิมพ์ด้วย CSS จริงของหน้า → PDF (นับหน้า) + ภาพหน้าจอ */
async function printPreview(fromPage, html, orientation, shotName) {
  const css = await fromPage.evaluate(() => Array.from(document.querySelectorAll('style')).map(x => x.textContent).join('\n'));
  const portrait = orientation === 'portrait';
  const pg = await browser.newPage({ viewport: portrait ? { width: 794, height: 1123 } : { width: 1123, height: 794 } });
  await pg.setContent('<!doctype html><html><head><meta charset="utf-8"><style>' + css + '</style><style>@page { size: A4 ' + orientation + '; margin: ' + (portrait ? '14mm 16mm' : '12mm') + '; }</style></head>' +
    '<body class="printing"><div id="printArea" class="print-area">' + html + '</div></body></html>');
  await pg.emulateMedia({ media: 'print' });
  const pdf = await pg.pdf({ preferCSSPageSize: true, printBackground: true });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  if (shotName) {
    await pg.evaluate(() => { document.body.style.padding = '40px 52px'; });
    fs.mkdirSync(SHOTS, { recursive: true });
    await pg.screenshot({ path: path.join(SHOTS, shotName), fullPage: true });
  }
  await pg.close();
  return pages;
}
async function capturePrint(page) {
  await page.evaluate(() => { window.__printHtml = null; if (!window.__capturing) { const o = window.print; window.print = () => { window.__printHtml = document.getElementById('printArea').innerHTML; o(); }; window.__capturing = true; } });
}
async function toast(page, re) { await page.locator('.toast', { hasText: re }).first().waitFor({ timeout: 15000 }); }

(async function main() {
  app = createApp();
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + app.server.address().port;
  browser = await chromium.launch();
  const t0 = Date.now();
  let admin, teacher, teacherRef;

  await step('E01', 'หน้าเข้าสู่ระบบแสดงชื่อระบบ/โรงเรียน/คำขวัญ และปุ่มสมัครสมาชิก (มือถือ)', async () => {
    admin = await newPage();
    assert.ok(await admin.isVisible('#view-login'));
    const hero = await admin.textContent('#view-login .auth-hero');
    ['ระบบลงเวลาปฏิบัติงานออนไลน์', 'โรงเรียนวัดเสาหิน จังหวัดเชียงใหม่', 'Wat Sao Hin School Attendance System', 'ระบบลงเวลาอัจฉริยะ สะดวก โปร่งใส ตรวจสอบได้'].forEach(t => assert.ok(hero.includes(t), t));
    assert.ok(await admin.isVisible('#goRegisterBtn'));
    await admin.click('[data-toggle-pw="loginPassword"]');
    assert.strictEqual(await admin.getAttribute('#loginPassword', 'type'), 'text');
    await admin.click('[data-toggle-pw="loginPassword"]');
    await shot(admin, '01-login-mobile.png');
  });

  await step('E02', 'Admin คนแรกเข้าสู่ระบบ → ถูกบังคับเปลี่ยนรหัสผ่าน → เข้าสู่หน้าลงเวลา', async () => {
    await login(admin, DEFAULTS.adminUser, 'wrong-password1');
    await admin.waitForSelector('#loginAlert:not([hidden])');
    assert.ok(/ไม่ถูกต้อง/.test(await admin.textContent('#loginAlertText')));
    await login(admin, DEFAULTS.adminUser, DEFAULTS.adminPass);
    await admin.waitForSelector('#view-force-password:not([hidden])');
    await admin.fill('#fpCurrent', DEFAULTS.adminPass);
    await admin.fill('#fpNew', ADMIN_NEW_PW);
    await admin.fill('#fpConfirm', ADMIN_NEW_PW);
    await admin.click('#forcePwForm button[type=submit]');
    await admin.waitForSelector('#view-app:not([hidden])');
    await admin.waitForFunction(() => document.querySelector('#homeName').textContent.includes('ผู้ดูแล'));
    assert.ok(await admin.isVisible('#toAdminBtn'));
  });

  await step('E03', 'ออกจากระบบ (มีกล่องยืนยัน) → กลับหน้าเข้าสู่ระบบ, Token เดิมใช้ไม่ได้', async () => {
    const token = await admin.evaluate(() => sessionStorage.getItem('wsh_token'));
    await admin.click('#logoutBtn');
    await modalAction(admin, 'ออกจากระบบ');
    await admin.waitForSelector('#view-login:not([hidden])');
    await admin.waitForTimeout(400);
    const r = app.env.call('api', token, 'me.dashboard', {});
    assert.strictEqual(r.code, 'AUTH');
  });

  await step('E04', 'สมัครสมาชิก: ตรวจข้อมูลฝั่งหน้าเว็บ, เกณฑ์รหัสผ่าน, สมัครสำเร็จได้เลขอ้างอิง', async () => {
    teacher = await newPage();
    await teacher.click('#goRegisterBtn');
    await teacher.waitForSelector('#view-register:not([hidden])');
    await teacher.click('#registerBtn');
    assert.ok(await teacher.isVisible('[data-field="fullName"].has-error'));
    await teacher.fill('#regFullName', 'นางสาวสมศรี ใจดี');
    await teacher.selectOption('#regPosition', 'ครู');
    await teacher.fill('#regUsername', 'somsri.j');
    await teacher.fill('#regPassword', 'abc');
    await teacher.fill('#regConfirm', 'abc');
    assert.strictEqual(await teacher.locator('#regPwRules li.ok').count(), 2); // user + match
    await teacher.fill('#regPassword', 'Somsri2026ok');
    await teacher.fill('#regConfirm', 'Somsri2026ok');
    assert.strictEqual(await teacher.locator('#regPwRules li.ok').count(), 4);
    await teacher.click('#registerBtn');
    assert.ok(await teacher.isVisible('[data-field="acceptPrivacy"].has-error'));
    await teacher.check('#regAccept');
    await shot(teacher, '02-register-mobile.png');
    await teacher.click('#registerBtn');
    await teacher.waitForSelector('#registerDone:not([hidden])');
    teacherRef = (await teacher.textContent('#regDoneRef')).trim();
    assert.ok(/^EMP-/.test(teacherRef));
    const rec = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('Employees')._records().find(e => e.Username === 'somsri.j');
    assert.ok(/^T\d{3}$/.test(rec.StaffCode), 'ระบบกำหนดรหัสประจำตัวบุคลากรให้: ' + rec.StaffCode); assert.strictEqual(rec.Status, 'PENDING');
    assert.strictEqual((await teacher.textContent('#regDoneCode')).trim(), rec.StaffCode);
  });

  await step('E05', 'บัญชีรออนุมัติเข้าสู่ระบบ → แจ้ง "รอการอนุมัติ"', async () => {
    await teacher.click('#registerDone [data-go="login"]');
    await login(teacher, 'somsri.j', 'Somsri2026ok');
    await teacher.waitForSelector('#loginAlert:not([hidden])');
    assert.ok(/รอการอนุมัติ/.test(await teacher.textContent('#loginAlertText')));
  });

  await step('E06', 'Admin เปิดหน้าผู้ดูแล (โหลดหลังตรวจสิทธิ์) → อนุมัติสมาชิกพร้อมเลือกประเภทผู้ใช้', async () => {
    await loginOk(admin, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await admin.click('#toAdminBtn');
    await admin.waitForSelector('#view-admin:not([hidden]) #ovStats .stat-card');
    assert.strictEqual(await admin.locator('#ovStats .stat-card').count(), 8);
    await admin.click('#adminNav [data-sec="registrations"]');
    await admin.waitForSelector('#regList [data-approve]');
    await admin.click('#regList [data-approve]');
    await admin.selectOption('#apRole', 'USER');
    await modalAction(admin, 'อนุมัติ');
    await toast(admin, /อนุมัติบัญชี/);
  });

  await step('E07', 'ครูลงเวลาเข้างานด้วย GPS ในรัศมี → สำเร็จ แสดงเวลา Server/สถานะ/ระยะทาง/ลิงก์แผนที่', async () => {
    await loginOk(teacher, 'somsri.j', 'Somsri2026ok');
    await teacher.waitForFunction(() => document.querySelector('#clockTime').textContent !== '--:--:--');
    assert.ok(/วันจันทร์ที่ 9 พฤศจิกายน พ.ศ. 2569/.test(await teacher.textContent('#clockDate')));
    assert.ok(/อนุญาต/.test(await teacher.textContent('#gpsStatusText')));
    await teacher.click('#checkInBtn');
    await teacher.waitForSelector('.modal .result-hero.ok', { timeout: 15000 });
    const body = await teacher.textContent('.modal');
    assert.ok(/ลงเวลาเข้างานสำเร็จ/.test(body) && /07:50/.test(body) && /ตรงเวลา/.test(body) && /4[45] ม\./.test(body), body);
    assert.ok(await teacher.locator('.modal a[href*="openstreetmap.org"]').count() === 1);
    await shot(teacher, '04-checkin-success-mobile.png');
    await modalAction(teacher, 'เรียบร้อย');
    await teacher.waitForFunction(() => document.querySelector('#todayIn').textContent === '07:50');
  });

  await step('E08', 'ป้องกันการกดซ้ำ: ปุ่มเข้างานถูกปิดหลังลงเวลา และ Server ปฏิเสธการเรียกซ้ำ', async () => {
    assert.ok(await teacher.isDisabled('#checkInBtn'));
    assert.ok(await teacher.isEnabled('#checkOutBtn'));
    const r = await teacher.evaluate(() => new Promise(res => google.script.run.withSuccessHandler(res).api(sessionStorage.getItem('wsh_token'), 'att.checkIn', { lat: 18.7887, lng: 98.9853, accuracy: 10 })));
    assert.strictEqual(r.code, 'DUPLICATE');
    await teacher.evaluate(() => window.scrollTo(0, 0));
    await shot(teacher, '03-home-mobile.png');
  });

  await step('E09', 'ลงเวลาออกไม่ต้องตรวจ GPS (อยู่นอกโรงเรียนก็ลงได้) + ออกก่อนเวลามีกล่องยืนยัน → สถานะ "ออกก่อนเวลา"', async () => {
    await teacher.context().setGeolocation(OUTSIDE); // ครูออกจากโรงเรียนไปแล้ว
    // เลื่อนเวลา Server ไป 20 นาที (อยู่ในช่วงอายุ Session 30 นาที)
    await setClock('2026-11-09 08:10:00');
    await teacher.evaluate(() => { window.App.S.offsetMs += 20 * 60000; });
    await teacher.click('#checkOutBtn');
    await teacher.locator('.modal', { hasText: 'ยังไม่ถึงเวลาเลิกงาน' }).waitFor();
    await modalAction(teacher, 'ลงเวลาออก');
    await teacher.waitForSelector('.modal .result-hero.ok', { timeout: 15000 });
    const body = await teacher.textContent('.modal');
    assert.ok(/ออกก่อนเวลา/.test(body) && /ไม่ต้องตรวจตำแหน่ง/.test(body), body);
    await modalAction(teacher, 'เรียบร้อย');
    await teacher.waitForFunction(() => document.querySelector('#todayOut').textContent === '08:10');
    assert.ok(await teacher.isDisabled('#checkOutBtn'));
    const log = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('AttendanceLogs')._records().find(l => l.Type === 'OUT');
    assert.strictEqual(log.Source, 'NO_GPS');
    await teacher.context().setGeolocation(INSIDE);
  });

  let outsider;
  await step('E10', 'อยู่นอกรัศมีโรงเรียน → ลงเวลาไม่สำเร็จ แสดงระยะห่าง (สีแดง) และไม่บันทึกข้อมูล', async () => {
    await setClock('2026-11-09 08:12:00');
    const r = app.env.call('register', { fullName: 'นายสมชาย นอกพื้นที่', staffCode: '01002', position: 'ครู', username: 'somchai.n', password: 'Somchai2026ok', confirmPassword: 'Somchai2026ok', acceptPrivacy: true });
    const adminTok = await admin.evaluate(() => sessionStorage.getItem('wsh_token'));
    assert.ok(app.env.call('api', adminTok, 'emp.approve', { employeeId: r.data.reference, role: 'USER' }).ok);
    outsider = await newPage({ geo: OUTSIDE });
    await login(outsider, 'somchai.n', 'Somchai2026ok');
    await outsider.waitForSelector('#view-app:not([hidden])', { timeout: 15000 });
    const before = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('AttendanceLogs')._records().length;
    await outsider.click('#checkInBtn');
    await outsider.waitForSelector('.modal .result-hero.bad', { timeout: 15000 });
    const body = await outsider.textContent('.modal');
    assert.ok(/นอกพื้นที่โรงเรียน/.test(body) && /ห่าง/.test(body), body);
    await shot(outsider, '05-checkin-outside-mobile.png');
    await modalAction(outsider, 'ปิด');
    const after = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('AttendanceLogs')._records().length;
    assert.strictEqual(after, before);
    await outsider.click('#checkLocBtn');
    await outsider.waitForSelector('#zoneResult.out:not([hidden])', { timeout: 15000 });
  });

  await step('E11', 'ครูแจ้งลาแบบแตะครั้งเดียว: เลือกวัน → แตะ "ลาป่วย" → กล่องยืนยัน (แนบไฟล์ได้) → รออนุมัติ', async () => {
    await teacher.click('#userTabs [data-tab="leave"]');
    await teacher.waitForSelector('#leaveTypeGrid [data-type="SICK"]');
    assert.strictEqual(await teacher.inputValue('#leaveStart'), '2026-11-09'); // ค่าเริ่มต้น = วันนี้
    await teacher.click('#lvQuickDay [data-val="tomorrow"]');
    assert.strictEqual(await teacher.inputValue('#leaveStart'), '2026-11-10');
    await teacher.evaluate(() => window.scrollTo(0, 0));
    await shot(teacher, '11-leave-quick-mobile.png');
    await teacher.click('#leaveTypeGrid [data-type="SICK"]');
    await teacher.locator('.modal', { hasText: 'ยืนยันการลา' }).waitFor();
    assert.ok(/ลาป่วย/.test(await teacher.textContent('.modal .leave-summary')) && /10 พฤศจิกายน/.test(await teacher.textContent('.modal .leave-summary')));
    await teacher.fill('#lcReason', 'มีไข้ ไปพบแพทย์ <img src=x onerror="window.__xss=1">');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await teacher.setInputFiles('#lcFile', { name: 'medical-cert.png', mimeType: 'image/png', buffer: png });
    await shot(teacher, '12-leave-confirm-mobile.png');
    await modalAction(teacher, 'ยืนยันการลา');
    await toast(teacher, /ส่งใบลาเรียบร้อย/);
    await teacher.locator('#myLeaves .req-card', { hasText: 'ลาป่วย' }).waitFor();
    assert.ok(/รออนุมัติ/.test(await teacher.textContent('#myLeaves')));
    assert.ok(await teacher.locator('#myLeaves [data-view-att]').count() === 1);
    // ประเภท "อื่น ๆ" ต้องพิมพ์ชื่อการลา
    await teacher.click('#lvQuickDay [data-val="custom"]');
    await teacher.fill('#leaveStart', '2026-10-01'); await teacher.dispatchEvent('#leaveStart', 'change'); // ย้อนหลังได้
    await teacher.click('#leaveTypeGrid [data-type="OTHER"]');
    await modalAction(teacher, 'ยืนยันการลา');
    await teacher.waitForSelector('.modal [data-field="typeDetail"].has-error');
    await teacher.fill('#lcDetail', 'ลาไปช่วยเหลือภริยาที่คลอดบุตร');
    await modalAction(teacher, 'ยืนยันการลา');
    await toast(teacher, /ลาไปช่วยเหลือภริยาที่คลอดบุตร/);
    await teacher.locator('#myLeaves .req-card', { hasText: 'ลาไปช่วยเหลือภริยาที่คลอดบุตร' }).waitFor();
  });

  await step('E12', 'ครูยื่นคำร้องแก้ไขเวลาเข้างาน (มาถึงก่อนแต่ GPS ขัดข้อง) → แสดงในรายการ', async () => {
    await teacher.click('#userTabs [data-tab="correction"]');
    await teacher.fill('#corrDate', '2026-11-09');
    await teacher.fill('#corrTime', '07:30');
    await teacher.check('#corrForm input[value="IN"]');
    await teacher.fill('#corrReason', 'มาถึงโรงเรียน 07:30 น. แต่ GPS โทรศัพท์ขัดข้อง');
    await teacher.click('#corrForm button[type=submit]');
    await toast(teacher, /ส่งคำร้อง/);
    await teacher.locator('#myCorrections .req-card').first().waitFor();
  });

  await step('E13', 'ความปลอดภัย: ผู้ใช้ทั่วไปเรียกฟังก์ชัน Admin ผ่าน DevTools/google.script.run ไม่ได้', async () => {
    const out = await teacher.evaluate(async () => {
      const call = (fn, ...a) => new Promise(res => google.script.run.withSuccessHandler(res).withFailureHandler(e => res({ thrown: String(e.message) }))[fn](...a));
      const tk = sessionStorage.getItem('wsh_token');
      return {
        list: await call('api', tk, 'emp.list', {}),
        role: await call('api', tk, 'emp.setRole', { employeeId: 'x', role: 'ADMIN' }),
        view: await call('api', tk, 'admin.view', {}),
        settings: await call('api', tk, 'settings.save', { values: { GEOFENCE_RADIUS_M: '99999' } }),
        setup: await call('SetupSystem'),
        bootstrap: await call('CreateFirstAdmin'),
        inc: await call('include', 'AdminScript'),
        priv: await call('recordAttendance_', {}, 'IN', {}),
        noToken: await call('api', 'x'.repeat(64), 'me.dashboard', {})
      };
    });
    ['list', 'role', 'view', 'settings'].forEach(k => assert.strictEqual(out[k].code, 'FORBIDDEN', k + JSON.stringify(out[k])));
    assert.ok(/Apps Script Editor/.test(out.setup.thrown) && /Apps Script Editor/.test(out.bootstrap.thrown));
    assert.strictEqual(out.inc, '');
    assert.ok(out.priv.thrown);
    assert.strictEqual(out.noToken.code, 'AUTH');
    assert.ok(!(await teacher.content()).includes('data-panel-sec="settings"'));
  });

  await step('E14', 'Admin อนุมัติใบลา (ดูไฟล์แนบได้, ข้อความอันตรายแสดงเป็นตัวอักษร ไม่ถูกรันเป็นสคริปต์) และอนุมัติคำร้องแก้ไขเวลา', async () => {
    await admin.click('#adminNav [data-sec="leaves"]');
    await admin.waitForSelector('#lvList [data-lv="APPROVE"]');
    assert.ok((await admin.textContent('#lvList')).includes('<img src=x onerror='), 'XSS payload should be shown as text');
    assert.strictEqual(await admin.evaluate(() => window.__xss), undefined);
    assert.strictEqual(await teacher.evaluate(() => window.__xss), undefined);
    assert.strictEqual(await admin.locator('#lvList img').count(), 0);
    await admin.click('#lvList [data-view-att]');
    await admin.waitForSelector('.modal img');
    await modalAction(admin, 'ปิด');
    await admin.click('#lvList [data-lv="APPROVE"]');
    await modalAction(admin, 'อนุมัติ');
    await toast(admin, /อนุมัติใบลาแล้ว/);
    await admin.click('#adminNav [data-sec="corrections"]');
    await admin.waitForSelector('#crList [data-cr="APPROVE"]');
    assert.ok(/เข้า 07:50 \/ ออก 08:10/.test(await admin.textContent('#crList')));
    await admin.click('#crList [data-cr="APPROVE"]');
    await modalAction(admin, 'อนุมัติ');
    await toast(admin, /ปรับเวลาเรียบร้อย/);
    const logs = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('AttendanceLogs')._records();
    assert.strictEqual(logs.filter(l => l.IsActive === false).length, 1);
  });

  await step('E22', 'Admin บันทึกการลาให้ครู (เลือกคน → วันที่ → แตะประเภท → ยืนยัน) → อนุมัติทันที', async () => {
    await admin.click('#adminNav [data-sec="leaves"]');
    await admin.click('#lvRecordBtn');
    await admin.waitForSelector('#rlEmp option:nth-child(2)', { state: 'attached' });
    await admin.locator('#rlTypes [data-type="PERSONAL"]').click();
    await admin.waitForSelector('[data-field="employeeId"].has-error'); // ต้องเลือกบุคลากรก่อน
    const empId = await admin.evaluate(() => [...document.querySelectorAll('#rlEmp option')].find(o => /สมศรี/.test(o.textContent)).value);
    await admin.selectOption('#rlEmp', empId);
    await admin.click('#rlQuick [data-val="custom"]');
    await admin.fill('#rlStart', '2026-11-12'); await admin.dispatchEvent('#rlStart', 'change');
    await admin.locator('#rlTypes [data-type="PERSONAL"]').click();
    await admin.locator('.modal', { hasText: 'นางสาวสมศรี ใจดี' }).waitFor();
    await modalAction(admin, 'บันทึกการลา');
    await toast(admin, /บันทึกการลาให้ นางสาวสมศรี ใจดี เรียบร้อย/);
    const rec = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('LeaveRequests')._records().find(r => r.StartDate === '2026-11-12');
    assert.strictEqual(rec.Status, 'APPROVED'); assert.strictEqual(rec.LeaveType, 'PERSONAL');
  });

  await step('E15', 'รายงานรายวัน/รายเดือน/รายปี + กราฟ + Export Excel/PDF + พิมพ์รายงาน', async () => {
    await admin.click('#adminNav [data-sec="reports"]');
    await admin.fill('#repDate', '2026-11-09');
    await admin.click('#repRunBtn');
    await admin.waitForSelector('#repResult .report-head');
    const daily = await admin.textContent('#repResult');
    ['โรงเรียนวัดเสาหิน จังหวัดเชียงใหม่', 'รายงานการลงเวลาปฏิบัติงานประจำวัน', 'วันจันทร์ที่ 9 พฤศจิกายน พ.ศ. 2569', 'นางสาวสมศรี ใจดี', '07:30', 'ยังไม่ลงเวลา', 'แก้ไขเวลาตามคำร้อง'].forEach(t => assert.ok(daily.includes(t), t));
    assert.ok(await admin.locator('#repSeg .segbar').count() === 1);
    const [dl] = await Promise.all([admin.waitForEvent('download'), admin.click('[data-export="xlsx"]')]);
    assert.ok(/\.xlsx$/.test(dl.suggestedFilename()), dl.suggestedFilename());
    const buf = fs.readFileSync(await dl.path());
    assert.ok(buf.slice(0, 2).toString() === 'PK');
    const [dl2] = await Promise.all([admin.waitForEvent('download'), admin.click('[data-export="pdf"]')]);
    assert.ok(/\.pdf$/.test(dl2.suggestedFilename()));
    await admin.click('#repPrintBtn');
    await admin.waitForFunction(() => window.__printed === 1);
    await admin.click('#repTypeSeg [data-val="monthly"]');
    await admin.click('#repRunBtn');
    await admin.waitForFunction(() => (window.__charts || []).some(c => c.id === 'repChart1'));
    const charts = await admin.evaluate(() => window.__charts.filter(c => c.id === 'repChart1'));
    assert.deepStrictEqual(charts.pop().datasets.map(d => d.label), ['ตรงเวลา', 'ลา', 'ไปราชการ', 'มาสาย', 'ขาดงาน']);
    await admin.click('#repTypeSeg [data-val="yearly"]');
    await admin.click('#repRunBtn');
    await admin.waitForFunction(() => (window.__charts || []).some(c => c.id === 'repChart2' && c.type === 'line'));
  });

  await step('E16', 'รายงานรายบุคคลจากเมนูจัดการสมาชิก + รีเซ็ตรหัสผ่าน (แสดงรหัสชั่วคราวครั้งเดียว)', async () => {
    await admin.click('#adminNav [data-sec="members"]');
    await admin.waitForSelector('#memTable [data-manage]');
    const row = admin.locator('#memTable tr', { hasText: 'สมศรี' });
    await row.locator('[data-manage]').click();
    await admin.locator('.modal .btn', { hasText: 'ดูประวัติการลงเวลา' }).click();
    await admin.waitForSelector('#repResult .report-head');
    assert.ok(/รายงานการลงเวลาปฏิบัติงานรายบุคคล/.test(await admin.textContent('#repResult')));
    await admin.click('#adminNav [data-sec="members"]');
    await admin.waitForSelector('#memTable [data-manage]');
    await admin.locator('#memTable tr', { hasText: 'สมชาย' }).locator('[data-manage]').click();
    await admin.locator('.modal .btn', { hasText: 'รีเซ็ตรหัสผ่าน' }).click();
    await modalAction(admin, 'รีเซ็ตรหัสผ่าน');
    await admin.waitForSelector('.modal .temp-pass');
    const temp = (await admin.textContent('.modal .temp-pass')).trim();
    assert.ok(/^[A-Za-z2-9]{12}$/.test(temp), temp);
    await modalAction(admin, 'บันทึกแล้ว');
  });

  await step('E17', 'ตั้งค่าระบบ: แสดงค่าปัจจุบัน, ตรวจค่าผิด, บันทึกรัศมีใหม่สำเร็จ', async () => {
    await admin.click('#adminNav [data-sec="settings"]');
    await admin.waitForFunction(() => document.querySelector('#sLat').value !== '');
    assert.strictEqual(await admin.inputValue('#sRadius'), '150');
    assert.strictEqual(await admin.inputValue('#sAcc'), '50');
    await admin.fill('#sLate', '07:00');
    await admin.click('#setForm button[type=submit]');
    await admin.waitForSelector('[data-field="LATE_AFTER_TIME"].has-error');
    await admin.fill('#sLate', '08:30');
    await admin.fill('#sRadius', '200');
    await admin.click('#setForm button[type=submit]');
    await toast(admin, /บันทึกการตั้งค่าแล้ว/);
    assert.strictEqual(app.env.call('getPublicConfig').ok, true);
    const rows = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('Settings')._records();
    assert.strictEqual(rows.find(r => r.Key === 'GEOFENCE_RADIUS_M').Value, '200');
  });

  await step('E18', 'ปฏิทินวันหยุด: มีวันหยุดราชการไทยให้อัตโนมัติ, ผู้ดูแลเพิ่ม/แก้ไขวันหยุดของโรงเรียนได้', async () => {
    await admin.click('#adminNav [data-sec="calendar"]');
    await admin.locator('#calList', { hasText: 'วันหยุดชดเชยวันชาติและวันพ่อแห่งชาติ' }).waitFor();
    assert.ok((await admin.textContent('#calList')).includes('วันเข้าพรรษา'));
    await admin.locator('#calList tr', { hasText: 'วันสิ้นปี' }).locator('[data-edit-cal]').click();
    assert.strictEqual(await admin.inputValue('#calStart'), '2026-12-31');
    assert.strictEqual(await admin.inputValue('#calTitle'), 'วันสิ้นปี');
    await admin.fill('#calStart', '2026-12-28');
    await admin.dispatchEvent('#calStart', 'change');
    await admin.fill('#calTitle', 'ปิดภาคเรียน (ทดสอบ)');
    await admin.selectOption('#calType', 'SPECIAL_HOLIDAY');
    await admin.click('#calForm button[type=submit]');
    await toast(admin, /บันทึกปฏิทินแล้ว/);
    await admin.locator('#calList', { hasText: 'ปิดภาคเรียน (ทดสอบ)' }).waitFor();
  });

  await step('E23', 'ภาพหน้าจอปฏิทินวันหยุด (เดสก์ท็อป)', async () => {
    const desk = await newPage({ desktop: true });
    await loginOk(desk, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await desk.click('#toAdminBtn');
    await desk.waitForSelector('#ovStats .stat-card');
    await desk.click('#adminNav [data-sec="calendar"]');
    await desk.locator('#calList', { hasText: 'วันมาฆบูชา' }).waitFor();
    await shot(desk, '13-calendar-desktop.png');
  });

  await step('E19', 'ภาพหน้าจอ Dashboard ผู้ดูแลระบบ (เดสก์ท็อป) และรายงานรายเดือน', async () => {
    const desk = await newPage({ desktop: true });
    await loginOk(desk, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await shot(desk, '06-home-desktop.png');
    await desk.click('#toAdminBtn');
    await desk.waitForSelector('#ovStats .stat-card');
    await desk.waitForFunction(() => (window.__charts || []).some(c => c.id === 'ovTrend'));
    await shot(desk, '07-admin-overview-desktop.png');
    await desk.click('#adminNav [data-sec="reports"]');
    await desk.click('#repTypeSeg [data-val="monthly"]');
    await desk.click('#repRunBtn');
    await desk.waitForSelector('#repResult .report-head');
    await shot(desk, '08-report-monthly-desktop.png');
    await desk.click('#adminNav [data-sec="settings"]');
    await desk.waitForFunction(() => document.querySelector('#sLat').value !== '');
    await shot(desk, '09-settings-desktop.png');
  });

  await step('E21', 'ติดตั้งแบบง่าย: เปิดเว็บครั้งแรกหลัง Deploy → ระบบสร้างฐานข้อมูลเอง → กรอกรหัสติดตั้ง + ผู้ดูแลระบบ + พิกัด → เข้าใช้งานทันที', async () => {
    const fresh = createApp({ fresh: true });
    await new Promise(r => fresh.server.listen(0, '127.0.0.1', r));
    try {
      const page = await newPage({ base: 'http://127.0.0.1:' + fresh.server.address().port });
      await page.waitForSelector('#view-setup:not([hidden])');
      await shot(page, '10-first-run-setup-mobile.png');
      // เจ้าของระบบเปิด Google Sheet ฐานข้อมูล → ชีต "เริ่มต้นใช้งาน" เพื่อดูรหัส
      const code = fresh.env.state.props.SETUP_CODE;
      const sheetText = JSON.stringify(fresh.env.SpreadsheetApp.openById(fresh.env.state.props.SPREADSHEET_ID).getSheetByName('เริ่มต้นใช้งาน').rows);
      assert.ok(sheetText.includes(code));
      assert.ok(!(await page.content()).includes(code));
      await page.fill('#suCode', 'WRONG-CODE-0000');
      await page.fill('#suName', 'นายผู้ดูแล คนแรก');
      await page.fill('#suUser', 'first.admin');
      await page.fill('#suPw', 'FirstAdm1n2026');
      await page.fill('#suPw2', 'FirstAdm1n2026');
      await page.click('#setupBtn');
      await page.waitForSelector('[data-field="setupCode"].has-error');
      await page.fill('#suCode', code);
      await page.click('#suMyLoc');
      await page.waitForFunction(() => document.querySelector('#suLat').value !== '');
      await page.fill('#suStart', '07:30');
      await page.fill('#suLate', '08:00');
      await page.check('#suConfirm');
      await page.click('#setupBtn');
      await page.waitForSelector('#view-app:not([hidden])', { timeout: 15000 });
      assert.ok(await page.isVisible('#toAdminBtn'));
      await page.waitForFunction(() => /07:30–16:30/.test(document.querySelector('#workHours').textContent));
      assert.ok(await page.isEnabled('#checkInBtn'), 'geofence configured from wizard');
      assert.ok(!('SETUP_CODE' in fresh.env.state.props));
      await page.click('#toAdminBtn');
      await page.waitForSelector('#view-admin:not([hidden]) #ovStats .stat-card');
      assert.strictEqual(await page.locator('#ovWarnings .alert').count(), 0);
      // รายการตั้งค่าเริ่มต้น: พิกัดและเวลาทำงานทำในหน้าติดตั้งแล้ว (2/6)
      const setupTxt = await page.textContent('#setupCard');
      assert.ok(/ตั้งค่าเริ่มต้นให้ครบ \(2\/6\)/.test(setupTxt) && /เพิ่มวันปิดภาคเรียน/.test(setupTxt) && /เพิ่มครูและบุคลากร/.test(setupTxt), setupTxt);
      await page.locator('#setupCard').scrollIntoViewIfNeeded();
      await shot(page, '24-setup-checklist-mobile.png');
      await page.locator('#setupCard .setup-item', { hasText: 'เพิ่มวันปิดภาคเรียน' }).locator('[data-go-sec]').click();
      await page.waitForSelector('[data-panel-sec="calendar"]:not([hidden])');
    } finally { fresh.server.close(); }
  });

  await step('E24', 'ลืมรหัสผ่าน: ครูส่งคำขอจากหน้าเข้าสู่ระบบ → Admin เห็นคำขอ → รีเซ็ต → ครูเข้าด้วยรหัสชั่วคราวและตั้งรหัสใหม่', async () => {
    const p = await newPage();
    await p.fill('#loginUsername', 'somsri.j');
    await p.click('#forgotBtn');
    assert.strictEqual(await p.inputValue('#fpIdent'), 'somsri.j');
    await p.fill('#fpNote', 'อยู่ห้องพักครู ป.4');
    await modalAction(p, 'ส่งคำขอ');
    await p.waitForSelector('#fpDone:not([hidden])');
    assert.ok(/ส่งคำขอแล้ว/.test(await p.textContent('#fpDoneText')));
    await modalAction(p, 'เสร็จสิ้น');
    await admin.click('#adminNav [data-sec="overview"]');
    await admin.locator('#ovTasks .task-chip', { hasText: 'ขอรีเซ็ตรหัสผ่าน' }).waitFor();
    await admin.click('#adminNav [data-sec="members"]');
    await admin.locator('#memResetRequests', { hasText: 'อยู่ห้องพักครู ป.4' }).waitFor();
    await admin.click('#memResetRequests [data-reset-req]');
    await modalAction(admin, 'รีเซ็ตรหัสผ่าน');
    await admin.waitForSelector('.modal .temp-pass');
    const temp = (await admin.textContent('.modal .temp-pass')).trim();
    await modalAction(admin, 'บันทึกแล้ว');
    await admin.waitForFunction(() => document.querySelector('#memResetRequests').textContent.trim() === '');
    await login(p, 'somsri.j', temp);
    await p.waitForSelector('#view-force-password:not([hidden])');
    await p.fill('#fpCurrent', temp);
    await p.fill('#fpNew', 'SomsriNew2026');
    await p.fill('#fpConfirm', 'SomsriNew2026');
    await p.click('#forcePwForm button[type=submit]');
    await p.waitForSelector('#view-app:not([hidden])');
  });

  let easy;
  await step('E25', 'จำการเข้าสู่ระบบบนโทรศัพท์: เปิดแอปครั้งต่อไปเข้าได้ทันที, เซสชันหมดอายุก็เข้าใหม่ให้เอง, กดออกจากระบบแล้วเลิกจำ', async () => {
    easy = await newPage();
    assert.ok(await easy.isChecked('#rememberMe'), 'โทรศัพท์: เลือก "จำการเข้าสู่ระบบ" ไว้ให้');
    await loginOk(easy, 'somsri.j', 'SomsriNew2026');
    assert.ok(await easy.evaluate(() => /^[a-f0-9]{16}\.[a-f0-9]{64}$/.test(localStorage.getItem('wsh_device') || '')));
    // ปิดแอปแล้วเปิดใหม่ (sessionStorage หาย) → เข้าใช้งานได้เลย ไม่ต้องใส่รหัสผ่าน
    await easy.evaluate(() => sessionStorage.clear());
    await easy.reload();
    await easy.waitForSelector('#view-app:not([hidden])', { timeout: 15000 });
    assert.ok(!(await easy.isVisible('#view-login')));
    // Session ฝั่ง Server หมดอายุ (12 ชม.) → กดเมนูต่อได้ ระบบเข้าสู่ระบบใหม่ให้เงียบ ๆ
    app.env.clock.fixed = app.env.clock.now() + 13 * 3600e3;
    await easy.click('#userTabs [data-tab="history"]');
    await easy.waitForSelector('#histTable table, #histTable .empty-state');
    assert.ok(await easy.isVisible('#view-app'));
    await easy.click('#userTabs [data-tab="account"]');
    assert.ok(/จำการเข้าสู่ระบบไว้แล้ว/.test(await easy.textContent('#accDeviceText')));
    assert.ok(await easy.isHidden('#accRememberBtn'));
  });

  await step('E26', 'สถิติการลาตามปีงบประมาณ + พิมพ์ใบลาแบบราชการ (A4 หน้าเดียว)', async () => {
    await easy.click('#userTabs [data-tab="leave"]');
    await easy.waitForSelector('#lvStats table');
    const stats = await easy.textContent('#lvStats');
    ['รอบที่ 1', 'รอบที่ 2', 'ลาป่วย', 'ลากิจ', 'มาสาย', 'ต.ค. – มี.ค.'].forEach(t => assert.ok(stats.includes(t), t));
    assert.strictEqual(await easy.inputValue('#lvStatsFy'), '2570');
    await easy.evaluate(() => { const o = window.print; window.print = () => { window.__printHtml = document.getElementById('printArea').innerHTML; window.__pageCss = (document.getElementById('printPageStyle') || {}).textContent; o(); }; });
    await easy.locator('#myLeaves [data-print-leave]').first().click();
    await easy.waitForFunction(() => !!window.__printHtml);
    const html = await easy.evaluate(() => window.__printHtml);
    ['แบบใบลาป่วย ลาคลอดบุตร ลากิจส่วนตัว', 'เขียนที่', 'เรียน', 'ผู้อำนวยการโรงเรียนวัดเสาหิน', 'นางสาวสมศรี ใจดี', 'สถิติการลาในปีงบประมาณ 2570',
      'ลามาแล้ว', 'ความเห็นผู้บังคับบัญชา', 'อนุญาต', 'ผู้ตรวจสอบ'].forEach(t => assert.ok(html.includes(t), t));
    assert.ok(/A4 portrait/.test(await easy.evaluate(() => window.__pageCss)), 'ใบลาพิมพ์แนวตั้ง');
    // เรนเดอร์เป็น PDF ด้วย CSS จริงของระบบ: ต้องได้ 1 หน้า A4
    const css = await easy.evaluate(() => Array.from(document.querySelectorAll('style')).map(x => x.textContent).join('\n'));
    const pg = await browser.newPage({ viewport: { width: 794, height: 1123 } });
    await pg.setContent('<!doctype html><html><head><meta charset="utf-8"><style>' + css + '</style><style>@page { size: A4 portrait; margin: 14mm 16mm; }</style></head>' +
      '<body class="printing"><div id="printArea" class="print-area">' + html + '</div></body></html>');
    await pg.emulateMedia({ media: 'print' });
    const pdf = await pg.pdf({ preferCSSPageSize: true, printBackground: true });
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    assert.strictEqual(pages, 1, 'ใบลาต้องพิมพ์ได้ในหน้าเดียว (ได้ ' + pages + ' หน้า)');
    await pg.evaluate(() => { document.body.style.padding = '40px 52px'; });
    fs.mkdirSync(SHOTS, { recursive: true });
    await pg.screenshot({ path: path.join(SHOTS, '14-leave-form-print.png'), fullPage: true });
    await pg.close();
    await easy.evaluate(() => window.scrollTo(0, 0));
    await easy.locator('#lvStatsCard').scrollIntoViewIfNeeded();
    await shot(easy, '15-leave-stats-mobile.png');
  });

  await step('E27', 'ใช้งานง่าย: ปุ่มลัด "แจ้งลา" บนหน้าแรก, ปรับตัวอักษรใหญ่ (จอไม่ล้น), แนะนำเพิ่มไอคอนบนหน้าจอ, ออกจากระบบแล้วเครื่องเลิกจำ', async () => {
    await easy.click('#userTabs [data-tab="home"]');
    await easy.click('.quick-links [data-tab-go="leave"]');
    await easy.waitForSelector('[data-panel="leave"]:not([hidden])');
    await easy.click('#userTabs [data-tab="account"]');
    await easy.click('#fontSizeSeg [data-val="1.25"]');
    assert.strictEqual(await easy.evaluate(() => document.documentElement.style.fontSize), '125%');
    assert.strictEqual(await easy.evaluate(() => localStorage.getItem('wsh_font')), '1.25');
    await easy.click('#userTabs [data-tab="home"]');
    await easy.waitForFunction(() => document.querySelector('#homeName').textContent.length > 1);
    assert.ok(await easy.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'ตัวอักษรใหญ่แล้วหน้าจอไม่ล้นแนวนอน');
    await easy.evaluate(() => window.scrollTo(0, 0));
    await shot(easy, '16-large-text-mobile.png');
    assert.ok(await easy.isVisible('#homeTip'));
    await easy.click('#homeTipBtn');
    // มือถือที่เข้าสู่ระบบอยู่: ได้ "ไอคอนส่วนตัว" ที่เข้าระบบเองได้ (ลิงก์มีรหัสเครื่องระหว่างเพิ่มไอคอน)
    await easy.locator('.modal', { hasText: 'เพิ่มไอคอนเข้าระบบอัตโนมัติ' }).waitFor();
    assert.ok(/เพิ่มลงในหน้าจอหลัก/.test(await easy.textContent('.modal .howto')));
    assert.ok(/[?&]d=[a-f0-9]{16}\./.test(easy.url()), easy.url());
    await modalAction(easy, 'เพิ่มเสร็จแล้ว');
    await easy.waitForSelector('#homeTip', { state: 'hidden' });
    await easy.waitForFunction(() => !/[?&]d=/.test(location.href));
    await easy.click('#userTabs [data-tab="account"]');
    await easy.click('#fontSizeSeg [data-val="1"]');
    await easy.click('#logoutBtn2');
    await modalAction(easy, 'ออกจากระบบ');
    await easy.waitForSelector('#view-login:not([hidden])');
    assert.strictEqual(await easy.evaluate(() => localStorage.getItem('wsh_device')), null);
    await easy.reload();
    await easy.waitForSelector('#view-login:not([hidden])');
    assert.strictEqual(await easy.inputValue('#loginUsername'), 'somsri.j'); // จำชื่อผู้ใช้ไว้ให้
  });

  await step('E28', 'ผู้บริหาร: บัญชีสรุปวันลา/มาสาย/ขาดงาน รายรอบการประเมิน (Export ได้) + ตั้งชื่อผู้อำนวยการ; คอมพิวเตอร์ไม่จำการเข้าสู่ระบบโดยอัตโนมัติ', async () => {
    const d = await newPage({ desktop: true });
    assert.ok(!(await d.isChecked('#rememberMe')), 'คอมพิวเตอร์: ไม่เลือกจำการเข้าสู่ระบบไว้ก่อน');
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    assert.strictEqual(await d.evaluate(() => localStorage.getItem('wsh_device')), null);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="settings"]');
    await d.waitForFunction(() => document.querySelector('#sRemember').value === '30');
    await d.fill('#sDirName', 'นายสมชาย ใจดี');
    await d.fill('#sAffil', 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษาเชียงใหม่ เขต 1');
    await d.click('#setForm button[type=submit]');
    await toast(d, /บันทึกการตั้งค่าแล้ว/);
    await d.click('#adminNav [data-sec="reports"]');
    await d.click('#repTypeSeg [data-val="leaveSummary"]');
    assert.ok(await d.isVisible('#repFy') && await d.isVisible('#repRound'));
    assert.strictEqual(await d.inputValue('#repFy'), '2570');
    await d.click('#repRunBtn');
    await d.locator('#repResult .report-head', { hasText: 'บัญชีสรุปวันลา มาสาย และขาดงาน' }).waitFor();
    const txt = await d.textContent('#repResult');
    ['รอบที่ 1 ปีงบประมาณ 2570', 'ป่วย+กิจ (ครั้ง)', 'มาสาย (ครั้ง)', 'นางสาวสมศรี ใจดี', 'ไม่ลา ไม่สาย ไม่ขาด'].forEach(t => assert.ok(txt.includes(t), t));
    const [dl] = await Promise.all([d.waitForEvent('download'), d.click('[data-export="xlsx"]')]);
    assert.strictEqual(dl.suggestedFilename(), 'WatSaoHin_Attendance_LeaveSummary_FY2570_R1.xlsx');
    await d.evaluate(() => { const o = window.print; window.print = () => { window.__printHtml = document.getElementById('printArea').innerHTML; o(); }; });
    await d.click('#repPrintBtn');
    await d.waitForFunction(() => !!window.__printHtml);
    assert.ok((await d.evaluate(() => window.__printHtml)).includes('นายสมชาย ใจดี'), 'ชื่อผู้อำนวยการในช่องลงนาม');
    await d.evaluate(() => { document.querySelectorAll('.toast').forEach(t => t.remove()); document.querySelector('#repExportBar').scrollIntoView(); });
    await shot(d, '17-leave-summary-desktop.png');
  });

  let adm, slips;
  await step('E29', 'แชร์ระบบ: QR Code เข้าใช้งาน (ถอดรหัสได้ลิงก์ระบบ), ข้อความสำหรับกลุ่ม LINE, พิมพ์ประกาศ QR ขนาด A4 หน้าเดียว', async () => {
    await setClock('2026-11-17 07:00:00');
    adm = await newPage({ desktop: true });
    await loginOk(adm, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await adm.click('#toAdminBtn');
    await adm.waitForSelector('#view-admin:not([hidden])');
    await adm.click('#adminNav [data-sec="share"]');
    await adm.waitForSelector('#shareQr svg');
    const url = await adm.inputValue('#shareUrl');
    assert.ok(/^https:\/\/script\.google\.com\/macros\/s\/\S+\/exec$/.test(url), url);
    const modules = await adm.evaluate(u => window.WshQR.encode(u).modules, url);
    assert.strictEqual(decodeQR(modules).text, url, 'QR Code ในหน้าเว็บถอดรหัสได้ลิงก์ระบบ');
    const msg = await adm.inputValue('#shareMsg');
    ['ระบบลงเวลาปฏิบัติงานออนไลน์ โรงเรียนวัดเสาหิน', url + '?openExternalBrowser=1', 'จำการเข้าสู่ระบบบนเครื่องนี้', 'ลืมรหัสผ่าน'].forEach(t => assert.ok(msg.includes(t), t));
    // QR ที่แสดง = ลิงก์ + openExternalBrowser=1 (สแกนด้วย LINE แล้วเปิดใน Safari/Chrome ซึ่งจำการเข้าสู่ระบบได้)
    assert.ok(await adm.evaluate(u => { const t = document.createElement('div'); t.innerHTML = window.WshQR.svg(u + '?openExternalBrowser=1'); return t.innerHTML === document.querySelector('#shareQr').innerHTML; }, url), 'QR มี openExternalBrowser=1');
    assert.strictEqual(decodeQR(await adm.evaluate(u => window.WshQR.encode(u + '?openExternalBrowser=1').modules, url)).text, url + '?openExternalBrowser=1');
    await adm.click('#shareMsgCopyBtn');
    await toast(adm, /คัดลอก/);
    await adm.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await shot(adm, '18-share-qr-desktop.png');
    await capturePrint(adm);
    await adm.click('#sharePosterBtn');
    await adm.waitForFunction(() => !!window.__printHtml);
    const html = await adm.evaluate(() => window.__printHtml);
    ['สแกน QR Code ด้วยกล้องโทรศัพท์', 'จำการเข้าสู่ระบบบนเครื่องนี้', '<svg'].forEach(t => assert.ok(html.includes(t), t));
    assert.strictEqual(await printPreview(adm, html, 'portrait', '19-qr-poster-print.png'), 1, 'ประกาศ QR ต้องพิมพ์ได้ในหน้าเดียว');
    // ลิงก์ /dev → เตือน
    await adm.fill('#shareUrl', url.replace(/\/exec$/, '/dev'));
    await adm.waitForSelector('#shareUrlWarn:not([hidden])');
    await adm.fill('#shareUrl', url);
    await adm.waitForSelector('#shareUrlWarn', { state: 'hidden' });
  });

  await step('E30', 'เพิ่มบุคลากรหลายคน: วางรายชื่อจาก Excel → ตรวจทุกแถว (แถวผิดสร้างไม่ได้) → สร้างบัญชี → พิมพ์บัตรเข้าใช้งานพร้อม QR Code', async () => {
    await adm.click('#adminNav [data-sec="members"]');
    await adm.click('#memBulkBtn');
    await adm.waitForSelector('#bkText');
    // วางจาก Excel: มีคอลัมน์ลำดับ 1,2,3 และไม่มีรหัสบุคลากร (ระบบกำหนดให้)
    await adm.fill('#bkText', 'ลำดับ\tชื่อ\tนามสกุล\tตำแหน่ง\n1\tนางสาวมาลี\tศรีสุข\tครูชำนาญการ\n2\tนายสมปอง\tรักดี\tครูผู้ช่วย\n3\tชื่อเดียว\t\tธุรการ');
    await adm.waitForFunction(() => document.querySelectorAll('#bkPreview tbody tr').length === 3);
    assert.ok(await adm.locator('#bkPreview tr.row-error').count() === 1);
    assert.ok(await adm.isDisabled('.modal-actions .btn.success'), 'มีแถวผิด → กดสร้างไม่ได้');
    assert.ok(/อัตโนมัติ/.test(await adm.textContent('#bkPreview')), 'ไม่มีรหัส → ระบบกำหนดให้');
    await adm.fill('#bkText', 'นางสาวมาลี\tศรีสุข\tครูชำนาญการ\nนายสมปอง\tรักดี\tครูผู้ช่วย\nนางสาวใจดี\tมีสุข\tธุรการ');
    await adm.waitForFunction(() => document.querySelectorAll('#bkPreview tbody tr').length === 3 && !document.querySelector('#bkPreview tr.row-error'));
    assert.ok(/สร้างบัญชี 3 คน/.test(await adm.textContent('.modal-actions .btn.success')));
    await adm.click('.modal-actions .btn.success');
    await adm.locator('.modal', { hasText: 'สร้างบัญชีแล้ว 3 คน' }).waitFor();
    slips = await adm.$$eval('#bkResult tbody tr', trs => trs.map(tr => Array.from(tr.cells).map(c => c.textContent.trim())));
    assert.ok(slips.every(r => /^t\d{3}$/.test(r[1])), 'ชื่อผู้ใช้สร้างจากรหัสที่ระบบกำหนด: ' + slips.map(r => r[1]));
    assert.strictEqual(new Set(slips.map(r => r[1])).size, 3);
    assert.ok(slips.every(r => /^[A-Za-z2-9]{12}$/.test(r[2])), 'รหัสผ่านชั่วคราว 12 ตัว');
    await capturePrint(adm);
    await adm.locator('.modal-actions .btn', { hasText: 'พิมพ์บัตรเข้าใช้งาน' }).click();
    await adm.waitForFunction(() => !!window.__printHtml);
    const html = await adm.evaluate(() => window.__printHtml);
    assert.strictEqual((html.match(/class="slip"/g) || []).length, 3);
    slips.forEach(r => assert.ok(html.includes(r[1]) && html.includes(r[2]), r[1]));
    assert.strictEqual((html.match(/<svg/g) || []).length, 3, 'บัตรทุกใบมี QR Code');
    assert.strictEqual(await printPreview(adm, html, 'portrait', '20-login-slips-print.png'), 1);
    await modalAction(adm, 'เสร็จสิ้น');
    await adm.locator('#memTable tr', { hasText: 'นางสาวมาลี ศรีสุข' }).waitFor();
  });

  await step('E31', 'ครูใช้บัตรเข้าใช้งาน → ตั้งรหัสใหม่ → ลงเวลา; วันต่อมาหน้าแรกเตือน "ลงเวลาไม่ครบ" → แตะแก้ไข/แจ้งลา (กรอกวันที่ให้) → รายการหายไป', async () => {
    const tp = await newPage();
    await setClock('2026-11-17 07:30:00');
    await login(tp, slips[0][1], slips[0][2]);
    await tp.waitForSelector('#view-force-password:not([hidden])');
    await tp.fill('#fpCurrent', slips[0][2]);
    await tp.fill('#fpNew', 'Malee2026new'); await tp.fill('#fpConfirm', 'Malee2026new');
    await tp.click('#forcePwForm button[type=submit]');
    await tp.waitForSelector('#view-app:not([hidden])');
    assert.ok(await tp.isHidden('#issuesCard'));
    await tp.click('#checkInBtn');
    await tp.waitForSelector('.modal .result-hero.ok', { timeout: 15000 });
    await tp.keyboard.press('Escape');
    await tp.evaluate(() => { document.getElementById('modalHost').innerHTML = ''; });
    // สองวันต่อมา: ลืมลงเวลาออกวันที่ 17 และไม่ได้มาวันที่ 18
    await setClock('2026-11-19 09:00:00');
    await tp.evaluate(() => sessionStorage.clear());
    await tp.reload();
    await tp.waitForSelector('#issuesCard:not([hidden])', { timeout: 15000 });
    assert.strictEqual(await tp.textContent('#issuesCount'), '2 วัน');
    const txt = await tp.textContent('#issuesList');
    assert.ok(/18 พ\.ย\. 69/.test(txt) && /ไม่มีการลงเวลา/.test(txt) && /17 พ\.ย\. 69/.test(txt) && /ไม่ได้ลงเวลาออก/.test(txt), txt);
    await tp.locator('#issuesCard').scrollIntoViewIfNeeded();
    await shot(tp, '21-issues-mobile.png');
    await tp.click('[data-issue-fix="2026-11-17"]');
    await tp.waitForSelector('[data-panel="correction"]:not([hidden])');
    assert.strictEqual(await tp.inputValue('#corrDate'), '2026-11-17');
    assert.ok(await tp.isChecked('#corrForm input[name=type][value="OUT"]'));
    await tp.fill('#corrTime', '16:40');
    await tp.fill('#corrReason', 'ลืมกดลงเวลาออก');
    await tp.click('#corrForm button[type=submit]');
    await toast(tp, /ส่งคำร้อง/);
    await tp.click('#userTabs [data-tab="home"]');
    await tp.waitForFunction(() => document.querySelector('#issuesCount').textContent === '1 วัน');
    await tp.click('[data-issue-leave="2026-11-18"]');
    await tp.waitForSelector('[data-panel="leave"]:not([hidden])');
    assert.strictEqual(await tp.inputValue('#leaveStart'), '2026-11-18');
    await tp.click('#leaveTypeGrid [data-type="PERSONAL"]');
    await modalAction(tp, 'ยืนยันการลา');
    await toast(tp, /ใบลา|การลา/);
    await tp.click('#userTabs [data-tab="home"]');
    await tp.waitForSelector('#issuesCard', { state: 'hidden' });
  });

  await step('E32', 'ครูลืมลงเวลาเข้าตอนเช้า: กดลงเวลาหลังเวลาสาย → ถาม "ลืมกด?" → แจ้งเวลาที่มาถึงจริง → ตอนเย็นลงเวลาออกได้ตามปกติ', async () => {
    await setClock('2026-11-20 10:15:00');
    const tp = await newPage();
    await loginOk(tp, slips[0][1], 'Malee2026new');
    await tp.waitForFunction(() => document.querySelector('#clockTime').textContent !== '--:--:--');
    assert.ok(await tp.isDisabled('#checkOutBtn'));
    await tp.click('#checkInBtn');
    await tp.locator('.modal', { hasText: 'มาถึงตอนนี้ หรือลืมกด?' }).waitFor();
    await shot(tp, '22-forgot-checkin-mobile.png');
    await modalAction(tp, 'ลืมกด — แจ้งเวลาที่มาถึงจริง');
    await tp.waitForSelector('[data-panel="correction"]:not([hidden])');
    assert.strictEqual(await tp.inputValue('#corrDate'), '2026-11-20');
    assert.ok(await tp.isChecked('#corrForm input[name=type][value="IN"]'));
    await tp.fill('#corrTime', '07:40');
    await tp.fill('#corrReason', 'มาถึงแล้วลืมกดลงเวลา');
    await tp.click('#corrForm button[type=submit]');
    await toast(tp, /ส่งคำร้อง/);
    await tp.click('#userTabs [data-tab="home"]');
    await tp.waitForFunction(() => /รออนุมัติ/.test(document.querySelector('#checkInSub').textContent));
    assert.ok(await tp.isDisabled('#checkInBtn'));
    assert.ok(await tp.isEnabled('#checkOutBtn'), 'ลงเวลาออกได้ระหว่างรออนุมัติเวลาเข้า');
    await setClock('2026-11-20 16:45:00');
    await tp.click('#checkOutBtn');
    await modalAction(tp, 'ลงเวลาออก');
    await tp.waitForSelector('.modal .result-hero.ok', { timeout: 15000 });
    assert.ok(/ลงเวลาออกงานสำเร็จ/.test(await tp.textContent('.modal')));
  });

  await step('E33', 'ผู้บริหาร: ครูโทรแจ้งว่าลืมลงเวลา → กด "บันทึกเวลาแทน" จากตารางวันนี้ (เลือกคน/วัน/ประเภทให้แล้ว) → มีผลทันที', async () => {
    await setClock('2026-11-20 16:50:00');
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#ovTable table');
    const row = d.locator('#ovTable tr', { hasText: 'นายสมปอง รักดี' });
    await row.locator('[data-rec-time]').click();
    await d.locator('.modal', { hasText: 'บันทึกเวลาแทน' }).waitFor();
    assert.strictEqual(await d.inputValue('#rtDate'), '2026-11-20');
    assert.ok(/สมปอง/.test(await d.$eval('#rtEmp', s => s.options[s.selectedIndex].text)));
    assert.strictEqual(await d.getAttribute('#rtType .active', 'data-val'), 'IN');
    await d.fill('#rtTime', '07:35');
    await shot(d, '23-record-time-desktop.png');
    await modalAction(d, 'บันทึกเวลา');
    await toast(d, /บันทึกเวลาเข้างานของ นายสมปอง รักดี/);
    await d.locator('#ovTable tr', { hasText: 'นายสมปอง รักดี' }).locator('td', { hasText: '07:35' }).waitFor();
    // ครูมาลี (t201) มีคำร้องเวลาเข้ารออนุมัติ → อนุมัติแล้ววันนั้นครบ
    await d.click('#adminNav [data-sec="corrections"]');
    await d.locator('#crList .req-card', { hasText: 'นางสาวมาลี ศรีสุข' }).filter({ hasText: '20 พฤศจิกายน 2569' }).locator('[data-cr="APPROVE"]').click();
    await modalAction(d, 'อนุมัติ');
    await toast(d, /อนุมัติคำร้อง/);
  });

  await step('E34', 'ผู้บริหารเปิดแอป: หน้าแรกแจ้ง "งานรออนุมัติ" → แตะ "ไปอนุมัติ" เข้าหน้าใบลาทันที → "อนุมัติทั้งหมด" ในครั้งเดียว', async () => {
    await setClock('2026-11-23 07:20:00');
    const tp = await newPage();
    await loginOk(tp, 'somsri.j', 'SomsriNew2026');
    for (const d of ['2026-11-25', '2026-11-26']) {
      await tp.click('#userTabs [data-tab="leave"]');
      await tp.click('#lvQuickDay [data-val="custom"]');
      await tp.fill('#leaveStart', d); await tp.dispatchEvent('#leaveStart', 'change');
      await tp.click('#leaveTypeGrid [data-type="PERSONAL"]');
      await modalAction(tp, 'ยืนยันการลา');
      await toast(tp, /ส่งใบลา/);
      await tp.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    }
    const boss = await newPage();
    await login(boss, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await boss.waitForSelector('#approvalsCard:not([hidden])');
    assert.ok(/ใบลา \d+/.test(await boss.textContent('#apDetail')), await boss.textContent('#apDetail'));
    await shot(boss, '25-approvals-home-mobile.png');
    await boss.click('#apGoBtn');
    await boss.waitForSelector('[data-panel-sec="leaves"]:not([hidden]) #lvList .req-card');
    await boss.waitForSelector('#lvApproveAllBtn:not([hidden])');
    const n = +(/\((\d+)\)/.exec(await boss.textContent('#lvApproveAllBtn'))[1]);
    assert.ok(n >= 2, 'อนุมัติทั้งหมด ' + n);
    await boss.click('#lvApproveAllBtn');
    await modalAction(boss, 'อนุมัติ ' + n + ' รายการ');
    await toast(boss, new RegExp('อนุมัติแล้ว ' + n + ' รายการ'));
    await boss.waitForFunction(() => !document.querySelector('#lvList [data-lv="APPROVE"]'));
    await boss.click('#admBackBtn');
    // ใบลาหายจากแถบ (อาจยังมีงานประเภทอื่น เช่น คำร้องแก้ไขเวลา)
    await boss.waitForFunction(() => document.querySelector('#approvalsCard').hidden || !/ใบลา/.test(document.querySelector('#apDetail').textContent));
  });

  await step('E35', 'พิมพ์บัญชีลงเวลาปฏิบัติราชการประจำวัน (แบบสมุดลงเวลา + เส้นแดง + ช่องลงนาม ผอ.), ปุ่มลัดวันปิดภาคเรียน, เข้าสู่ระบบด้วยรหัสครู', async () => {
    await setClock('2026-11-20 17:00:00');
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="reports"]');
    await d.click('#repTypeSeg [data-val="daily"]');
    await d.fill('#repDate', '2026-11-20');
    await d.click('#repRunBtn');
    await d.waitForSelector('#repSignBookBtn:not([hidden])');
    await capturePrint(d);
    await d.click('#repSignBookBtn');
    await d.waitForFunction(() => !!window.__printHtml);
    const html = await d.evaluate(() => window.__printHtml);
    ['บัญชีลงเวลาปฏิบัติราชการ', 'ประจำวันศุกร์ที่ 20 เดือน พฤศจิกายน พ.ศ. 2569', 'เส้นแดง', 'นายสมปอง รักดี', 'นายสมชาย ใจดี', 'ตรวจแล้วถูกต้อง'].forEach(x => assert.ok(html.includes(x), x));
    assert.ok(html.indexOf('เส้นแดง') < html.indexOf('ไม่ได้ลงเวลามา'), 'ผู้ไม่ได้ลงเวลาอยู่ท้ายตาราง');
    assert.strictEqual(await printPreview(d, html, 'portrait', '26-signbook-print.png'), 1);
    // ปุ่มลัดวันปิดภาคเรียน
    await d.click('#adminNav [data-sec="calendar"]');
    await d.waitForSelector('#calPresets');
    await d.selectOption('#calYear', '2027');
    await d.click('[data-cal-preset="break2"]');
    assert.strictEqual(await d.inputValue('#calStart'), '2027-04-01');
    assert.strictEqual(await d.inputValue('#calEnd'), '2027-05-15');
    assert.strictEqual(await d.inputValue('#calType'), 'SPECIAL_HOLIDAY');
    assert.ok(/ปิดภาคเรียนที่ 2 ปีการศึกษา 2569/.test(await d.inputValue('#calTitle')));
    await d.click('#calForm button[type=submit]');
    await toast(d, /คงวันหยุดราชการเดิม/);
    // เข้าสู่ระบบด้วยรหัสครู
    const code = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('Employees')._records().find(x => x.Username === 'somsri.j').StaffCode;
    const p = await newPage();
    assert.ok(/รหัสครู/.test(await p.textContent('label[for="loginUsername"]')));
    await loginOk(p, code, 'SomsriNew2026');
    assert.strictEqual(await p.textContent('#homeName'), 'นางสาวสมศรี ใจดี');
  });

  await step('E36', 'ประกาศถึงบุคลากร: ผอ. เขียนประกาศจากหน้าภาพรวม → ครูเห็นบนหน้าแรก (ข้อความอันตรายแสดงเป็นตัวอักษร) → ซ่อนได้; สำรองข้อมูลจากหน้าตั้งค่า', async () => {
    await setClock('2026-11-24 07:10:00');
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#ovAnnounce');
    await d.click('#anWriteBtn');
    await d.waitForSelector('#anInput');
    await d.fill('#anInput', 'วันศุกร์ที่ 27 หยุดกีฬาสี\nประชุมครูวันพุธ 15.30 น. <img src=x onerror="window.__xss=1">');
    await modalAction(d, 'ประกาศ');
    await toast(d, /ประกาศแล้ว/);
    await d.waitForSelector('#anClearBtn:not([hidden])');
    assert.ok(/หยุดกีฬาสี/.test(await d.textContent('#anCurrent')));
    await d.click('#adminNav [data-sec="settings"]');
    await d.waitForFunction(() => /ยังไม่เคยสำรอง|สำรองล่าสุด/.test(document.querySelector('#mtBackupText').textContent));
    await d.click('#mtBackupBtn');
    await toast(d, /สำรองข้อมูลแล้ว/);
    await d.waitForFunction(() => /สำรองล่าสุด/.test(document.querySelector('#mtBackupText').textContent));
    const tp = await newPage();
    await login(tp, 'somsri.j', 'SomsriNew2026');
    await tp.waitForSelector('#announceCard:not([hidden])');
    assert.strictEqual(await tp.textContent('#anText'), 'วันศุกร์ที่ 27 หยุดกีฬาสี\nประชุมครูวันพุธ 15.30 น. <img src=x onerror="window.__xss=1">');
    assert.strictEqual(await tp.evaluate(() => window.__xss), undefined);
    // ภาพประกอบเอกสาร: ประกาศปกติ
    await d.click('#adminNav [data-sec="overview"]');
    await d.click('#anWriteBtn');
    await d.fill('#anInput', 'วันศุกร์ที่ 27 พ.ย. หยุดกีฬาสีของโรงเรียน\nประชุมครูวันพุธ 15.30 น. ที่ห้องประชุม');
    await modalAction(d, 'ประกาศ');
    await toast(d, /ประกาศแล้ว/);
    await tp.reload();
    await tp.waitForSelector('#announceCard:not([hidden])');
    await tp.waitForFunction(() => /ห้องประชุม$/.test(document.querySelector('#anText').textContent));
    await shot(tp, '27-announcement-mobile.png');
    await tp.click('#anClose');
    await tp.waitForSelector('#announceCard', { state: 'hidden' });
    await tp.reload();
    await tp.waitForSelector('#view-app:not([hidden])');
    await tp.waitForFunction(() => document.querySelector('#homeName').textContent.length > 1);
    assert.ok(await tp.isHidden('#announceCard'), 'ซ่อนแล้วไม่แสดงซ้ำบนเครื่องนี้');
  });

  await step('E37', 'ครูเข้าใช้งานครั้งแรก: หน้าต้อนรับ 3 ขั้นตอน → วิธีใช้งานในแอป (แตะเปิดทีละข้อ); พิมพ์สรุปการลงเวลารายเดือนของตนเอง', async () => {
    await setClock('2026-11-24 16:45:00');
    const lp = await newPage({ welcome: true });
    await lp.click('#loginHelpBtn');                        // ก่อนเข้าสู่ระบบก็เปิดวิธีใช้งานได้
    await lp.locator('.modal', { hasText: 'วิธีใช้งาน' }).waitFor();
    assert.ok(!/สำหรับผู้บริหาร/.test(await lp.textContent('.modal')));
    await modalAction(lp, 'ปิด');
    await login(lp, 'somsri.j', 'SomsriNew2026');
    await lp.locator('.modal', { hasText: 'ยินดีต้อนรับ' }).waitFor({ timeout: 10000 });
    assert.strictEqual(await lp.locator('.modal .wel-step').count(), 3);
    await shot(lp, '28-welcome-mobile.png');
    await modalAction(lp, 'ดูวิธีใช้งานทั้งหมด');
    await lp.locator('.modal', { hasText: 'สำหรับครูและบุคลากร' }).waitFor();
    await lp.locator('.help-item summary', { hasText: 'ลืมลงเวลา' }).click();
    assert.ok(/แจ้งเวลาที่มาถึงจริง/.test(await lp.locator('.help-item[open] .help-body').first().textContent()));
    await shot(lp, '29-help-mobile.png');
    await modalAction(lp, 'ปิด');
    assert.strictEqual(await lp.evaluate(() => localStorage.getItem('wsh_welcome_v1')), '1', 'แสดงครั้งเดียว');
    // พิมพ์สรุปรายเดือน
    await lp.click('#userTabs [data-tab="history"]');
    await lp.waitForSelector('#histPrintBtn:not([hidden])');
    await capturePrint(lp);
    await lp.click('#histPrintBtn');
    await lp.waitForFunction(() => !!window.__printHtml);
    const html = await lp.evaluate(() => window.__printHtml);
    ['บันทึกการลงเวลาปฏิบัติงาน', 'ประจำเดือนพฤศจิกายน 2569', 'นางสาวสมศรี ใจดี', 'ผู้ปฏิบัติงาน', 'ผู้รับรอง', 'นายสมชาย ใจดี'].forEach(x => assert.ok(html.includes(x), x));
    const pages = await printPreview(lp, html, 'portrait', '30-monthly-record-print.png');
    assert.ok(pages >= 1 && pages <= 2, 'สรุปรายเดือนพิมพ์ได้ไม่เกิน 2 หน้า (' + pages + ')');
  });

  await step('E38', 'ผู้บริหาร: บันทึกไปราชการ/อบรมให้หลายคนในครั้งเดียว (ค้นหา + ติ๊กเลือก)', async () => {
    await setClock('2026-11-24 16:50:00');
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="leaves"]');
    await d.click('#lvGroupBtn');
    await d.waitForSelector('#glList .pick-item');
    assert.strictEqual(await d.inputValue('#glType'), 'OFFICIAL');
    await d.fill('#glStart', '2026-12-01'); await d.dispatchEvent('#glStart', 'change');
    await d.fill('#glReason', 'อบรมการใช้ระบบลงเวลา ณ สพป.');
    await d.fill('#glSearch', 'สมปอง');
    await d.locator('#glList .pick-item:not([hidden]) input').first().check();
    await d.fill('#glSearch', 'มาลี');
    await d.locator('#glList .pick-item:not([hidden]) input').first().check();
    await d.fill('#glSearch', '');
    assert.strictEqual(await d.textContent('#glCount'), '2 คน');
    assert.ok(/บันทึก 2 คน/.test(await d.textContent('.modal-actions .btn.success')));
    await shot(d, '31-group-leave-desktop.png');
    await d.click('.modal-actions .btn.success');
    await toast(d, /บันทึกแล้ว 2 คน/);
    await d.click('#lvStatusSeg [data-val="APPROVED"]');
    await d.locator('#lvList .req-card', { hasText: 'นายสมปอง รักดี' }).filter({ hasText: 'ไปราชการ' }).waitFor();
    await d.locator('#lvList .req-card', { hasText: 'นางสาวมาลี ศรีสุข' }).filter({ hasText: 'ไปราชการ' }).waitFor();
  });

  await step('E39', 'สถานะระบบในหน้าตั้งค่า: งานกลางคืน/สำรองข้อมูล/พื้นที่/ขนาดฐานข้อมูล/ปฏิทิน; ถ้างานกลางคืนหาย กดติดตั้งใหม่ได้จากหน้าเว็บ', async () => {
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="settings"]');
    await d.waitForSelector('#sysStatus .status-row');
    const txt = await d.textContent('#sysStatus');
    ['งานอัตโนมัติตอนกลางคืน', 'สำรองฐานข้อมูล', 'พื้นที่ Google Drive', 'ขนาดฐานข้อมูล', 'ปฏิทินวันหยุดปี พ.ศ. 2569', 'เวอร์ชันระบบ'].forEach(x => assert.ok(txt.includes(x), x));
    app.env.state.triggers.length = 0;   // จำลอง Trigger หาย
    await d.click('#sysStatusRefresh');
    // รอผลตรวจรอบใหม่ (ก่อนหน้านี้อาจมีปุ่มติดตั้งอยู่แล้วจากคำเตือน "ไม่ได้ทำงานมาหลายวัน")
    await d.waitForFunction(() => /ยังไม่ได้ติดตั้ง/.test(document.querySelector('#sysStatus').textContent));
    assert.ok(await d.$('#sysInstallBtn'));
    await d.locator('#sysStatusCard').scrollIntoViewIfNeeded();
    await shot(d, '32-system-status-desktop.png');
    await d.click('#sysInstallBtn');
    await toast(d, /ติดตั้งงานอัตโนมัติ/);
    await d.waitForSelector('#sysInstallBtn', { state: 'detached' });
    assert.strictEqual(app.env.state.triggers.filter(x => x.fn === 'DailyMaintenance').length, 1);
  });

  await step('E40', 'ครูเห็น "ผลการพิจารณา" บนหน้าแรก: ผอ. ไม่อนุมัติใบลาพร้อมเหตุผล → ครูเปิดแอปเห็นผลและเหตุผลทันที → กด "รับทราบ" แล้วไม่แสดงซ้ำ', async () => {
    await setClock('2026-11-25 07:05:00');
    const tp = await newPage();
    await loginOk(tp, 'somsri.j', 'SomsriNew2026');
    await tp.click('#userTabs [data-tab="leave"]');
    await tp.click('#lvQuickDay [data-val="custom"]');
    await tp.fill('#leaveStart', '2026-12-03'); await tp.dispatchEvent('#leaveStart', 'change');
    await tp.click('#leaveTypeGrid [data-type="PERSONAL"]');
    await modalAction(tp, 'ยืนยันการลา');
    await toast(tp, /ส่งใบลา/);
    const boss = await newPage({ desktop: true });
    await loginOk(boss, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await boss.click('#toAdminBtn');
    await boss.waitForSelector('#view-admin:not([hidden])');
    await boss.click('#adminNav [data-sec="leaves"]');
    await boss.locator('#lvList .req-card', { hasText: 'นางสาวสมศรี ใจดี' }).locator('[data-lv="REJECT"]').click();
    await boss.waitForSelector('#promptInput');
    await boss.fill('#promptInput', 'ตรงกับวันประเมินโรงเรียน ขอให้เลื่อนไปสัปดาห์ถัดไป');
    await modalAction(boss, 'ไม่อนุมัติ');
    await toast(boss, /ไม่อนุมัติใบลาแล้ว/);
    // ครูเปิดแอป → เห็นผลการพิจารณาพร้อมเหตุผล
    await tp.reload();
    await tp.waitForSelector('#decisionsCard:not([hidden])');
    const txt = await tp.textContent('#decList');
    assert.ok(/ลากิจ 3 ธ\.ค\. 69/.test(txt) && /ไม่อนุมัติ/.test(txt) && /ตรงกับวันประเมินโรงเรียน/.test(txt), txt);
    await tp.locator('#decisionsCard').scrollIntoViewIfNeeded();
    await shot(tp, '33-decisions-mobile.png');
    await tp.click('#decAckBtn');
    await tp.waitForSelector('#decisionsCard', { state: 'hidden' });
    await tp.reload();
    await tp.waitForSelector('#view-app:not([hidden])');
    await tp.waitForFunction(() => document.querySelector('#homeName').textContent.length > 1);
    assert.ok(await tp.isHidden('#decisionsCard'), 'รับทราบแล้วไม่แสดงซ้ำบนเครื่องนี้');
  });

  await step('E41', 'พิมพ์เร็ว/กรอกอัตโนมัติ: ระบบไม่ดึงเคอร์เซอร์กลับไปช่องแรก (รหัสผ่านไม่ไปต่อท้ายชื่อผู้ใช้) ทั้งหน้าเข้าสู่ระบบและกล่องข้อความ', async () => {
    // แตะช่องรหัสผ่านทันทีที่หน้าเข้าสู่ระบบแสดง (ก่อนระบบวางเคอร์เซอร์ให้) แล้วพิมพ์ — โค้ดเดิมดึงเคอร์เซอร์กลับไปช่องชื่อผู้ใช้
    const tapPasswordAtOnce = () => document.addEventListener('DOMContentLoaded', () => {
      const v = document.querySelector('#view-login');
      new MutationObserver(() => { if (!v.hidden && !window.__tapped) { window.__tapped = 1; document.querySelector('#loginPassword').focus(); } })
        .observe(v, { attributes: true, attributeFilter: ['hidden'] });
    });
    for (let i = 0; i < 3; i++) {
      const p = await newPage({ init: tapPasswordAtOnce });
      await p.keyboard.type('Secret123');
      await p.waitForTimeout(150);
      assert.deepStrictEqual(await p.evaluate(() => [document.querySelector('#loginUsername').value, document.querySelector('#loginPassword').value, document.activeElement.id]),
        ['', 'Secret123', 'loginPassword']);
      if (i === 0) {
        // กล่องข้อความ: แตะช่องที่ 2 ทันทีที่เปิด → เคอร์เซอร์ต้องอยู่ช่องที่ 2 ต่อไป
        await p.evaluate(() => {
          App.modal({ title: 'ทดสอบ', body: '<input id="mA"><input id="mB">', actions: [{ label: 'ปิด' }] });
          document.querySelector('#mB').focus();
        });
        await p.keyboard.type('xyz');
        await p.waitForTimeout(150);
        assert.deepStrictEqual(await p.evaluate(() => [document.querySelector('#mA').value, document.querySelector('#mB').value, document.activeElement.id]), ['', 'xyz', 'mB']);
        await modalAction(p, 'ปิด');
      }
      await p.context().close();
    }
  });

  await step('E42', 'เกณฑ์การเลื่อนเงินเดือน: ผู้ดูแลตั้งเกณฑ์ในหน้าตั้งค่า → ครูเห็นคำเตือนบนหน้าแรก → แตะดูแถบเทียบเกณฑ์ในสถิติการลา → ซ่อนได้; บัญชีสรุปรายรอบแสดงผู้เกินเกณฑ์', async () => {
    await setClock('2026-11-25 08:00:00');
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="settings"]');
    await d.waitForFunction(() => document.querySelector('#sEvLeaveD').value === '23');
    assert.strictEqual(await d.inputValue('#sEvLeaveT'), '');
    await d.fill('#sEvLeaveT', '1');
    await d.evaluate(() => document.querySelector('[data-field="EVAL_LEAVE_MAX_TIMES"]').closest('.set-group').scrollIntoView({ block: 'center' }));
    await shot(d, '34-eval-settings-desktop.png');
    await d.click('#setForm button[type=submit]');
    await toast(d, /บันทึกการตั้งค่าแล้ว/);
    // ครู: หน้าแรกเตือนว่าเกินเกณฑ์ (ลากิจ 2 ครั้งในรอบนี้ เกณฑ์ไม่เกิน 1 ครั้ง)
    const tp = await newPage();
    await loginOk(tp, 'somsri.j', 'SomsriNew2026');
    await tp.waitForSelector('#evalCard.over:not([hidden])');
    const txt = await tp.textContent('#evalCard');
    assert.ok(/ลาป่วย \+ ลากิจ \d+ ครั้ง/.test(txt) && /เกินเกณฑ์แล้ว \(เกณฑ์ไม่เกิน 1 ครั้ง\)/.test(txt) && /รอบที่ 1 ปีงบประมาณ 2570/.test(txt), txt);
    await tp.locator('#evalCard').scrollIntoViewIfNeeded();
    await shot(tp, '35-eval-warning-mobile.png');
    await tp.click('#evGoBtn');
    await tp.waitForSelector('#lvCriteria .crit-row.over');
    assert.ok(/วันลาป่วย \+ ลากิจ/.test(await tp.textContent('#lvCriteria')));
    await tp.evaluate(() => document.querySelector('#lvCriteria').scrollIntoView({ block: 'center' }));
    await shot(tp, '36-eval-stats-mobile.png');
    // ซ่อนคำเตือน → ไม่แสดงซ้ำ (จนกว่าตัวเลขจะเปลี่ยน)
    await tp.click('#userTabs [data-tab="home"]');
    await tp.click('#evClose');
    await tp.waitForSelector('#evalCard', { state: 'hidden' });
    await tp.reload();
    await tp.waitForSelector('#view-app:not([hidden])');
    await tp.waitForFunction(() => document.querySelector('#homeName').textContent.length > 1);
    assert.ok(await tp.isHidden('#evalCard'), 'ซ่อนแล้วไม่แสดงซ้ำ');
    // ผู้บริหาร: บัญชีสรุปรายรอบแสดงผู้เกินเกณฑ์
    await d.click('#adminNav [data-sec="reports"]');
    await d.click('#repTypeSeg [data-val="leaveSummary"]');
    await d.click('#repRunBtn');
    await d.locator('#repResult tr', { hasText: 'นางสาวสมศรี ใจดี' }).locator('.ev-note.over').waitFor();
    assert.ok(/เกินเกณฑ์การเลื่อนเงินเดือน/.test(await d.textContent('#repResult .grid-stats')));
    // คืนค่าเดิม — ล้างช่องก่อน แล้วรอค่าที่โหลดใหม่จาก Server (กันการแก้ช่องก่อนหน้าตั้งค่าโหลดเสร็จ)
    await d.evaluate(() => { document.querySelector('#sEvLeaveT').value = ''; });
    await d.click('#adminNav [data-sec="settings"]');
    await d.waitForFunction(() => document.querySelector('#sEvLeaveT').value === '1');
    await d.waitForSelector('#loadingOverlay', { state: 'hidden' });
    await d.fill('#sEvLeaveT', '');
    await d.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await d.click('#setForm button[type=submit]');
    await toast(d, /บันทึกการตั้งค่าแล้ว/);
  });

  await step('E43', 'ผู้บริหาร: “สรุปส่งกลุ่ม LINE” จากหน้าภาพรวม — ข้อความพร้อมวาง (มา/สาย/ลา/ยังไม่ลงเวลา + รายชื่อผู้ลาพร้อมประเภท), เลือกแสดงรายชื่อผู้มาสายได้, กดคัดลอก', async () => {
    await setClock('2026-11-25 08:40:00');
    const mp = await newPage();
    await loginOk(mp, slips[0][1], 'Malee2026new');
    const r = await mp.evaluate(() => new Promise(res => google.script.run.withSuccessHandler(res).api(sessionStorage.getItem('wsh_token'), 'att.checkIn', { lat: 18.7887, lng: 98.9853, accuracy: 10 })));
    assert.ok(r.ok, JSON.stringify(r));
    await setClock('2026-11-25 08:45:00');
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#ovTable tr');
    await d.click('#ovBriefBtn');
    await d.waitForSelector('#lsText');
    let txt = await d.inputValue('#lsText');
    ['📋 สรุปการปฏิบัติงานประจำวัน', 'โรงเรียนวัดเสาหิน จังหวัดเชียงใหม่', 'วันพุธที่ 25 พฤศจิกายน พ.ศ. 2569 · ข้อมูล ณ 08:45 น.', '✅ มาปฏิบัติงาน 1 คน (มาสาย 1 คน)',
      '\nลา\n• นางสาวสมศรี ใจดี (ลากิจ)', '\nยังไม่ลงเวลา\n• '].forEach(x => assert.ok(txt.includes(x), x + '\n---\n' + txt));
    assert.ok(!/\nมาสาย\n/.test(txt), 'ค่าเริ่มต้นไม่แสดงรายชื่อผู้มาสาย');
    await d.click('label:has(#lsLate)');
    await d.waitForFunction(() => /\nมาสาย\n• /.test(document.querySelector('#lsText').value));
    txt = await d.inputValue('#lsText');
    assert.ok(txt.includes('\nมาสาย\n• นางสาวมาลี ศรีสุข (08:40 น.)'), txt);
    await shot(d, '37-line-brief-desktop.png');
    await d.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: t => { window.__copied = t; return Promise.resolve(); } } }));
    await modalAction(d, 'คัดลอกข้อความ');
    await toast(d, /คัดลอกแล้ว — เปิด LINE/);
    assert.strictEqual(await d.evaluate(() => window.__copied), txt);
    // หลังเวลาเลิกงาน: สรุปผู้ขาดงานและผู้ไม่ลงเวลาออกด้วย
    await setClock('2026-11-25 17:00:00');                 // ข้ามเวลา 8 ชม. → Session เดิมหมดอายุ ต้องเข้าสู่ระบบใหม่
    const d2 = await newPage({ desktop: true });
    await loginOk(d2, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d2.click('#toAdminBtn');
    await d2.waitForSelector('#ovTable tr');
    await d2.click('#ovBriefBtn');
    await d2.waitForSelector('#lsText');
    txt = await d2.inputValue('#lsText');
    ['ข้อมูล ณ 17:00 น.', '❌ ขาดงาน ', '⚠️ ไม่ลงเวลาออก 1 คน', '\nขาดงาน\n• ', '\nไม่ลงเวลาออก\n• นางสาวมาลี ศรีสุข'].forEach(x => assert.ok(txt.includes(x), x + '\n---\n' + txt));
    assert.ok(!txt.includes('ยังไม่ลงเวลา'), txt);
    await modalAction(d2, 'ปิด');
  });

  await step('E44', 'ไปราชการ / ประชุม / อบรม แยกจากการลา: ครูเลือกลักษณะงานตอนแจ้ง, ผู้บริหารบันทึก "ไปประชุม" ให้ → ภาพรวม/สรุป LINE/รายงานรายวันแสดง "ไปราชการ" แยกจาก "ลา"', async () => {
    await setClock('2026-11-27 07:30:00');
    const tp = await newPage();
    await loginOk(tp, 'somsri.j', 'SomsriNew2026');
    await tp.click('#userTabs [data-tab="leave"]');
    await tp.click('#lvQuickDay [data-val="custom"]');
    await tp.fill('#leaveStart', '2026-12-02'); await tp.dispatchEvent('#leaveStart', 'change');
    assert.ok(/ไปราชการ \/ ประชุม \/ อบรม/.test(await tp.textContent('#leaveTypeGrid [data-type="OFFICIAL"]')));
    await tp.click('#leaveTypeGrid [data-type="OFFICIAL"]');
    await tp.waitForSelector('#lcKind');
    await tp.click('#lcKind [data-val="ไปอบรม/สัมมนา"]');
    assert.strictEqual(await tp.textContent('#lcBig'), 'ไปอบรม/สัมมนา');
    await tp.fill('#lcReason', 'อบรมการจัดการเรียนรู้เชิงรุก ณ สพป.เชียงใหม่ เขต 1');
    await shot(tp, '38-official-kind-mobile.png');
    await modalAction(tp, 'ยืนยันการไปราชการ');
    await toast(tp, /ส่งการไปราชการเรียบร้อยแล้ว \(ไปอบรม\/สัมมนา 1 วัน\)/);
    await tp.locator('#myLeaves .req-card', { hasText: 'ไปอบรม/สัมมนา' }).waitFor();
    // ผู้บริหาร: บันทึก "ไปประชุม" ให้ครูวันนี้
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="leaves"]');
    await d.click('#lvGroupBtn');
    await d.waitForSelector('#glList .pick-item');
    await d.selectOption('#glKind', 'ไปประชุม');
    await d.fill('#glReason', 'ประชุมครูกลุ่มเครือข่ายโรงเรียน');
    await d.fill('#glSearch', 'สมปอง');
    await d.locator('#glList .pick-item:not([hidden]) input').first().check();
    await d.fill('#glSearch', '');
    await d.click('.modal-actions .btn.success');
    await toast(d, /บันทึกแล้ว 1 คน/);
    // ภาพรวม: การ์ด "ไปราชการ/ประชุม/อบรม" + สถานะในตาราง
    await d.click('#adminNav [data-sec="overview"]');
    const card = d.locator('#ovStats .stat-card', { hasText: 'ไปราชการ/ประชุม/อบรม' });
    await card.waitFor();
    await d.waitForFunction(() => /ไปราชการ/.test(Array.from(document.querySelectorAll('#ovTable tr')).filter(tr => /นายสมปอง รักดี/.test(tr.textContent)).map(tr => tr.textContent).join('')));
    assert.ok(/^\s*1\s*คน/.test(await card.locator('.stat-value').textContent()), await card.textContent());
    assert.ok(/ไปราชการ/.test(await d.textContent('#ovSegbar')));
    await shot(d, '39-official-overview-desktop.png');
    // สรุปส่งกลุ่ม LINE: แยกหัวข้อ
    await d.click('#ovBriefBtn');
    await d.waitForSelector('#lsText');
    const txt = await d.inputValue('#lsText');
    ['🏛️ ไปราชการ / ประชุม / อบรม 1 คน', '\nไปราชการ / ประชุม / อบรม\n• นายสมปอง รักดี (ไปประชุม)'].forEach(x => assert.ok(txt.includes(x), x + '\n---\n' + txt));
    assert.ok(!/🗓️ ลา /.test(txt), 'ไม่มีคนลาวันนี้');
    await modalAction(d, 'ปิด');
    // รายงานรายวัน
    await d.click('#adminNav [data-sec="reports"]');
    await d.fill('#repDate', '2026-11-27');
    await d.click('#repRunBtn');
    await d.locator('#repResult tr', { hasText: 'นายสมปอง รักดี' }).filter({ hasText: 'ไปประชุม' }).waitFor();
    assert.ok(/ไปราชการ\/ประชุม\/อบรม/.test(await d.textContent('#repResult .grid-stats')));
  });

  await step('E45', 'เปิดเร็ว: เปิดแอปเรียกเซิร์ฟเวอร์ครั้งเดียวจนเห็นหน้าแรก (ทั้ง Session เดิมและเครื่องที่จำไว้), เปิดหน้าผู้ดูแลครั้งถัดไปไม่ดาวน์โหลดโค้ดซ้ำ', async () => {
    const rpcLog = (page) => {
      const log = [];
      page.on('request', req => {
        if (!req.url().endsWith('/rpc')) return;
        const b = JSON.parse(req.postData() || '{}');
        log.push(b.fn === 'api' ? 'api:' + (b.args || [])[1] : b.fn);
      });
      return log;
    };
    const tp = await newPage();
    await loginOk(tp, 'somsri.j', 'SomsriNew2026');                 // โทรศัพท์: จำการเข้าสู่ระบบไว้
    await tp.waitForSelector('#monthStats .stat-card');
    const log = rpcLog(tp);
    // เปิดแอปใหม่ (ปิดแท็บแล้วเปิด = Session ในแท็บหาย เหลือเครื่องที่จำไว้)
    await tp.evaluate(() => sessionStorage.clear());
    await tp.reload();
    await tp.waitForSelector('#view-app:not([hidden]) #monthStats .stat-card');
    await tp.waitForFunction(() => document.querySelector('#homeName').textContent.length > 1);
    assert.deepStrictEqual(log, ['bootstrap'], 'เปิดแอปด้วยเครื่องที่จำไว้: ' + JSON.stringify(log));
    log.length = 0;
    await tp.reload();                                                // Session เดิมในแท็บ
    await tp.waitForSelector('#view-app:not([hidden]) #monthStats .stat-card');
    assert.deepStrictEqual(log, ['bootstrap'], 'โหลดหน้าใหม่: ' + JSON.stringify(log));
    // ผู้ดูแล: เปิดหน้าผู้ดูแลครั้งแรกดาวน์โหลดโค้ด ครั้งถัดไปใช้ที่เก็บในเครื่อง
    const d = await newPage({ desktop: true });
    const dl = rpcLog(d);
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden]) #ovStats .stat-card');
    assert.ok(dl.includes('api:admin.view'));
    dl.length = 0;
    await d.reload();
    await d.waitForSelector('#view-app:not([hidden])');
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden]) #ovStats .stat-card');
    assert.ok(!dl.includes('api:admin.view'), JSON.stringify(dl));
    assert.ok(dl.includes('bootstrap') && dl.includes('api:admin.overview'), JSON.stringify(dl));
  });

  await step('E46', 'คนกดลงเวลาพร้อมกันจำนวนมาก: ระบบไม่ว่างชั่วคราว (BUSY) → แอปลองใหม่อัตโนมัติแล้วลงเวลาสำเร็จ ครูไม่ต้องกดซ้ำ', async () => {
    await setClock('2026-11-30 07:40:00');
    const tp = await newPage();
    await loginOk(tp, 'somsri.j', 'SomsriNew2026');
    await tp.waitForSelector('#checkInBtn:not([disabled])');
    app.env.state.lockBusy = true;                         // จำลอง: คิวบันทึกถูกผู้อื่นใช้อยู่
    try {
      await tp.click('#checkInBtn');
      await tp.locator('.modal', { hasText: 'กำลังลองใหม่อัตโนมัติ' }).waitFor({ timeout: 15000 });
    } finally {
      app.env.state.lockBusy = false;                      // คิวว่างแล้ว → ครั้งที่ลองใหม่สำเร็จ
    }
    await tp.waitForSelector('.modal .result-hero.ok', { timeout: 15000 });
    assert.ok(/07:40/.test(await tp.textContent('.modal')), await tp.textContent('.modal'));
    assert.strictEqual(app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('AttendanceLogs')._records()
      .filter(r => r.Date === '2026-11-30' && r.Type === 'IN' && r.FullName === 'นางสาวสมศรี ใจดี').length, 1, 'บันทึกครั้งเดียว');
  });

  await step('E47', 'ปฏิทิน: ปิดภาคเรียนหลายสิบวันแสดงเป็นรายการเดียว → ลบทั้งช่วงได้ในครั้งเดียว; หน้าตั้งค่ามี "เริ่มนับสถิติตั้งแต่วันที่"', async () => {
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="calendar"]');
    await d.waitForSelector('#calList table');
    await d.selectOption('#calYear', '2027');
    await d.waitForFunction(() => /ม\.ค\. 2570/.test(document.querySelector('#calList').textContent));
    await d.click('[data-cal-preset="break2"]');
    await d.click('#calForm button[type=submit]');
    await toast(d, /บันทึกปฏิทินแล้ว/);
    const row = d.locator('#calList tr', { hasText: 'ปิดภาคเรียนที่ 2 ปีการศึกษา 2569' });
    await row.first().waitFor();
    assert.strictEqual(await row.count(), 1, 'ทั้งช่วงเป็นรายการเดียว');
    assert.ok(/1 เม\.ย\. – 15 พ\.ค\. 2570/.test(await row.textContent()) && /\d+ วัน/.test(await row.textContent()), await row.textContent());
    await d.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await row.scrollIntoViewIfNeeded();
    await shot(d, '40-calendar-range-desktop.png');
    await row.locator('[data-del-cal]').click();
    await modalAction(d, 'ลบ');
    await toast(d, /ลบ “ปิดภาคเรียนที่ 2 ปีการศึกษา 2569” แล้ว/);
    await d.waitForFunction(() => !/ปิดภาคเรียนที่ 2 ปีการศึกษา 2569/.test(document.querySelector('#calList').textContent));
    await d.click('#adminNav [data-sec="settings"]');
    await d.waitForSelector('#sStatsStart');
    assert.strictEqual(await d.inputValue('#sStatsStart'), '');
  });

  await step('E48', 'ลงนามรับรองด้วยลายเซ็นสแกน: อัปโหลดรูปถ่ายลายเซ็น (ลบพื้นหลัง/ครอปอัตโนมัติ) → เลือกหลายวันย้อนหลังแล้วลงนามครั้งเดียว → พิมพ์ทั้งเดือนโดยลงนามวันที่เหลือก่อน → ลายเซ็นรับรองอยู่ทุกหน้า', async () => {
    await setClock('2026-11-30 17:10:00'); // หลังเลิกงาน: ลงนามวันนี้ได้ด้วย
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="signoff"]');
    await d.waitForSelector('#soDays table');
    assert.ok(/อัปโหลดลายเซ็นของท่านก่อน/.test(await d.textContent('#soNote')));
    assert.strictEqual(await d.locator('#soDays [data-so-date]').count(), 0, 'ยังไม่มีลายเซ็น → ยังเลือกวันไม่ได้');
    // รูปถ่ายลายเซ็นจำลอง: กระดาษสีครีมมีเงาไล่ระดับ + หมึกน้ำเงิน (JPEG)
    const b64 = await d.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1000; c.height = 420;
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, 1000, 420); grad.addColorStop(0, '#f4f1e8'); grad.addColorStop(1, '#c4bfb1');
      g.fillStyle = grad; g.fillRect(0, 0, 1000, 420);
      g.strokeStyle = '#1b2f8a'; g.lineWidth = 7; g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath(); g.moveTo(180, 260);
      g.bezierCurveTo(240, 80, 330, 90, 300, 250); g.bezierCurveTo(280, 330, 420, 140, 470, 210);
      g.bezierCurveTo(520, 280, 560, 120, 640, 190); g.bezierCurveTo(700, 240, 760, 230, 820, 170);
      g.stroke();
      g.beginPath(); g.moveTo(230, 300); g.lineTo(780, 285); g.stroke();
      return c.toDataURL('image/jpeg', 0.85).split(',')[1];
    });
    await d.setInputFiles('#soSigFile', { name: 'signature.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') });
    await d.waitForSelector('#soSigBox.pending img');
    await d.click('#soSigSave');
    await toast(d, /บันทึกลายเซ็นแล้ว/);
    const sig = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('Signatures')._records();
    assert.strictEqual(sig.length, 1);
    assert.ok(/^data:image\/png;base64,/.test(sig[0].ImageData) && sig[0].Width <= 600 && sig[0].Height <= 200 && sig[0].Width > sig[0].Height * 1.8, JSON.stringify([sig[0].Width, sig[0].Height]));
    const px = await d.evaluate((src) => new Promise(res => {
      const i = new Image();
      i.onload = () => { const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0);
        const a = g.getImageData(0, 0, i.width, i.height).data; let ink = 0; for (let k = 3; k < a.length; k += 4) if (a[k] > 128) ink++;
        res({ corner: a[3], ink: ink / (i.width * i.height) }); };
      i.src = src;
    }), sig[0].ImageData);
    assert.ok(px.corner === 0 && px.ink > 0.02 && px.ink < 0.5, JSON.stringify(px)); // พื้นหลังโปร่งใส เหลือเฉพาะหมึก
    // ลงนามในฐานะผู้รับรอง: เลือกทุกวันที่ยังไม่ได้ลงนาม แล้วเว้นไว้ 1 วัน
    await d.selectOption('#soRole', 'CERTIFIER');
    await d.fill('#soPosition', 'ผู้อำนวยการโรงเรียนวัดเสาหิน');
    await d.click('#soSelectAll');
    const boxes = d.locator('#soDays [data-so-date]');
    const n = await boxes.count();
    assert.ok(n >= 5, String(n));
    await boxes.first().uncheck();
    assert.ok(new RegExp('\\(' + (n - 1) + ' วัน\\)').test(await d.textContent('#soSignBtn')));
    await d.click('#soSignBtn');
    await modalAction(d, 'ลงนาม');
    await toast(d, new RegExp('ลงนามรับรองบัญชีลงเวลาแล้ว ' + (n - 1) + ' วัน'));
    await d.waitForFunction((k) => document.querySelectorAll('#soDays tr.so-done').length === k, n - 1);
    await d.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await shot(d, '41-signoff-desktop.png');
    // พิมพ์ทั้งเดือน → ระบบเสนอให้ลงนามวันที่เหลือก่อน → ลายเซ็นรับรองอยู่ทุกหน้า
    await capturePrint(d);
    await d.click('#soPrintMonth');
    await d.locator('.modal', { hasText: 'ยังไม่ได้ลงนาม 1 วัน' }).waitFor();
    await modalAction(d, 'ลงนามทั้งหมดแล้วพิมพ์');
    await d.waitForFunction(() => !!window.__printHtml, null, { timeout: 20000 });
    const html = await d.evaluate(() => window.__printHtml);
    const pages = (html.match(/class="sb-doc"/g) || []).length;
    const signed = (html.match(/class="sb-sig"/g) || []).length;
    assert.ok(pages >= n, pages + ' หน้า');
    assert.strictEqual(signed, pages, 'ลายเซ็นรับรองอยู่ทุกหน้า');
    assert.ok(html.includes('ลงนามผ่านระบบเมื่อ') && html.includes('ผู้อำนวยการโรงเรียนวัดเสาหิน') && html.includes('ตรวจแล้วถูกต้อง'));
    assert.strictEqual(await printPreview(d, html.split('<div class="sb-doc">').slice(0, 2).join('<div class="sb-doc">'), 'portrait', '42-signbook-signed-print.png'), 1);
    assert.strictEqual(await printPreview(d, html, 'portrait'), pages, '1 วัน = 1 หน้ากระดาษ');
    // รายงานรายวันบอกสถานะการลงนาม
    await d.click('#adminNav [data-sec="reports"]');
    await d.click('#repTypeSeg [data-val="daily"]').catch(() => {});
    await d.click('#repRunBtn');
    await d.waitForSelector('#repSignStatus:not([hidden])');
    assert.ok(/ลงนามแล้ว: .*ผู้รับรอง/.test(await d.textContent('#repSignStatus')), await d.textContent('#repSignStatus'));
  });

  await step('E49', 'iPhone: Safari ล้างการจำเครื่องเมื่อปิดแอป → หลังเข้าสู่ระบบระบบสร้าง "ไอคอนส่วนตัว" (ลิงก์มีรหัสเครื่อง) → เปิดจากไอคอนหลังข้อมูลถูกล้าง เข้าสู่ระบบอัตโนมัติ · ออกจากระบบแล้วไอคอนใช้ไม่ได้และลิงก์ถูกล้าง', async () => {
    const RE = /[?&]d=([a-f0-9]{16}\.[a-f0-9]{64})/;
    const ip = await newPage({ device: 'iPhone 13' });
    assert.ok(await ip.isChecked('#rememberMe'), 'มือถือ: เลือกจำเครื่องไว้ให้');
    assert.ok(await ip.isVisible('#loginEnvNote') && /iPhone\/iPad ลืมการเข้าสู่ระบบ/.test(await ip.textContent('#loginEnvText')), 'หน้าเข้าสู่ระบบบอกสาเหตุบน iPhone');
    await loginOk(ip, 'somsri.j', 'SomsriNew2026');
    await ip.locator('.modal', { hasText: 'เพิ่มไอคอนเข้าระบบอัตโนมัติ' }).waitFor();
    const iconUrl = ip.url();
    const m = RE.exec(iconUrl);
    assert.ok(m, 'ลิงก์ของหน้ามีรหัสเครื่อง: ' + iconUrl);
    assert.strictEqual(m[1], await ip.evaluate(() => localStorage.getItem('wsh_device')));
    await shot(ip, '43-iphone-icon-mobile.png');
    await modalAction(ip, 'เพิ่มเสร็จแล้ว');
    await toast(ip, /เปิดจากไอคอนบนหน้าจอโฮม/);
    assert.ok(!RE.test(ip.url()), 'เพิ่มเสร็จแล้ว → ซ่อนรหัสออกจากลิงก์ของแท็บนี้');
    // ปิด Safari = ข้อมูลในเฟรมถูกล้าง → เปิดจากไอคอน (ลิงก์ส่วนตัว) ในเบราว์เซอร์ใหม่ที่ไม่มีข้อมูลเดิม
    await ip.context().close();
    const again = await newPage({ device: 'iPhone 13', base: iconUrl });
    await again.waitForSelector('#view-app:not([hidden])');
    assert.strictEqual(await again.textContent('#homeName'), 'นางสาวสมศรี ใจดี');
    assert.strictEqual(await again.locator('.modal').count(), 0, 'ไม่แสดงหน้าต้อนรับ/คำแนะนำซ้ำ');
    await again.click('.tabnav [data-tab="account"]');
    await again.waitForSelector('#accDeviceText');
    assert.ok(/เปิดจากไอคอนส่วนตัว/.test(await again.textContent('#accDeviceText')), await again.textContent('#accDeviceText'));
    assert.ok(RE.test(again.url()), 'เปิดจากไอคอน: ลิงก์ยังมีรหัส (โหลดหน้าใหม่แล้วยังเข้าได้)');
    await again.reload();
    await again.waitForSelector('#view-app:not([hidden])');
    // ออกจากระบบ → ไอคอนนี้ใช้ไม่ได้อีก และลิงก์ถูกล้าง
    await again.click('.tabnav [data-tab="account"]');
    await again.click('#logoutBtn2');
    await modalAction(again, 'ออกจากระบบ');
    await again.waitForSelector('#view-login:not([hidden])');
    assert.ok(!RE.test(again.url()), again.url());
    await again.context().close();
    const dead = await newPage({ device: 'iPhone 13', base: iconUrl });
    await dead.waitForSelector('#loginAlert:not([hidden])');
    assert.ok(/ไอคอนนี้เข้าสู่ระบบอัตโนมัติไม่ได้แล้ว/.test(await dead.textContent('#loginAlertText')));
    assert.ok(!RE.test(dead.url()), 'ลิงก์ที่หมดอายุถูกล้างออก');
    // เข้าสู่ระบบใหม่ → แนะนำให้สร้างไอคอนใหม่แทนไอคอนเดิม
    await loginOk(dead, 'somsri.j', 'SomsriNew2026');
    await dead.locator('.modal', { hasText: 'ไอคอนเดิมใช้ไม่ได้แล้ว' }).waitFor();
    assert.ok(RE.test(dead.url()));
    await dead.click('.modal [data-close]'); // ปิดด้วย ✕ ก็ลบรหัสออกจากลิงก์ของแท็บนี้
    await dead.waitForFunction(() => !/[?&]d=/.test(location.href));
    await dead.click('.tabnav [data-tab="account"]');
    assert.ok(/สร้างไอคอนเข้าระบบอัตโนมัติ/.test(await dead.textContent('#accRememberBtn')) && await dead.isVisible('#accRememberBtn'));
    await dead.context().close();
    // Android (Chrome เก็บข้อมูลได้ตามปกติ): ไม่ใส่รหัสในลิงก์
    const an = await newPage();
    await loginOk(an, 'somsri.j', 'SomsriNew2026');
    assert.ok(!RE.test(an.url()) && await an.locator('.modal', { hasText: 'เพิ่มไอคอนเข้าระบบอัตโนมัติ' }).count() === 0);
    await an.context().close();
  });

  await step('E50', 'ต้องลงชื่อใหม่ทุกครั้ง: เปิดผ่าน LINE → บอกให้เปิดใน Safari/Chrome · เบราว์เซอร์ที่ไม่ให้เก็บข้อมูล → ใช้ไอคอนส่วนตัว (เปิดใหม่เข้าระบบเอง) · Android สร้างไอคอนส่วนตัวได้ และลิงก์ถูกล้างทันทีเมื่อเครื่องเก็บข้อมูลได้', async () => {
    const RE = /[?&]d=([a-f0-9]{16}\.[a-f0-9]{64})/;
    // 1) เบราว์เซอร์ในแอป LINE
    const ln = await newPage({ ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36 Line/14.6.1/IAB' });
    await ln.waitForSelector('#loginEnvNote:not([hidden])');
    assert.ok(/กำลังเปิดผ่านแอป LINE/.test(await ln.textContent('#loginEnvText')) && /เปิดในเบราว์เซอร์/.test(await ln.textContent('#loginEnvText')));
    await shot(ln, '44-line-login-note-mobile.png');
    await ln.context().close();
    // 2) เบราว์เซอร์ที่บล็อกข้อมูลของเว็บที่ฝังอยู่ (เช่น บล็อกคุกกี้ของบุคคลที่สาม): localStorage/sessionStorage ใช้ไม่ได้
    const block = () => { ['localStorage', 'sessionStorage'].forEach(k => Object.defineProperty(window, k, { configurable: true, get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); } })); };
    const bl = await newPage({ init: block });
    assert.ok(/เบราว์เซอร์นี้ไม่ให้เว็บจำการเข้าสู่ระบบ/.test(await bl.textContent('#loginEnvText')) && await bl.isVisible('#loginEnvNote'));
    await loginOk(bl, 'somsri.j', 'SomsriNew2026');
    await bl.locator('.modal', { hasText: 'เพิ่มไอคอนเข้าระบบอัตโนมัติ' }).waitFor();
    assert.ok(/เพิ่มลงในหน้าจอหลัก/.test(await bl.textContent('.modal')), 'ขั้นตอนของ Android');
    const blUrl = bl.url();
    assert.ok(RE.test(blUrl), blUrl);
    await modalAction(bl, 'เพิ่มเสร็จแล้ว');
    await bl.context().close();
    const bl2 = await newPage({ init: block, base: blUrl });
    await bl2.waitForSelector('#view-app:not([hidden])');
    assert.ok(RE.test(bl2.url()), 'เก็บข้อมูลไม่ได้ → คงรหัสไว้ในลิงก์ (โหลดหน้าใหม่ยังเข้าได้)');
    await bl2.reload();
    await bl2.waitForSelector('#view-app:not([hidden])');
    await bl2.context().close();
    // 3) Android ปกติ: บัญชี → เพิ่มไอคอนบนหน้าจอ = ไอคอนส่วนตัว · เปิดจากไอคอนแม้ข้อมูลในเครื่องหาย (เช่น หลังอัปเดตระบบ) → เข้าเองและล้างรหัสออกจากลิงก์
    const an = await newPage();
    assert.ok(await an.isHidden('#loginEnvNote'), 'Chrome ปกติไม่มีคำเตือน');
    await loginOk(an, 'somsri.j', 'SomsriNew2026');
    await an.click('.tabnav [data-tab="account"]');
    await an.click('#accHomeIconBtn');
    await an.locator('.modal', { hasText: 'เพิ่มไอคอนเข้าระบบอัตโนมัติ' }).waitFor();
    const anUrl = an.url();
    assert.ok(RE.test(anUrl), anUrl);
    await modalAction(an, 'เพิ่มเสร็จแล้ว');
    await an.waitForFunction(() => !/[?&]d=/.test(location.href));
    await an.context().close();
    const an2 = await newPage({ base: anUrl });
    await an2.waitForSelector('#view-app:not([hidden])');
    await an2.waitForFunction(() => !/[?&]d=/.test(location.href));
    assert.ok(/^[a-f0-9]{16}\./.test(await an2.evaluate(() => localStorage.getItem('wsh_device')) || ''), 'เก็บรหัสไว้ในเครื่องแทน');
    await an2.context().close();
  });

  await step('E51', 'iPhone + บัตรเข้าใช้งาน (รหัสชั่วคราว): ตั้งรหัสใหม่แล้วแสดง "เพิ่มไอคอนเข้าระบบอัตโนมัติ" ทันที · ไอคอนที่ได้เปิดในเบราว์เซอร์ใหม่ (Safari ล้างข้อมูลแล้ว) เข้าสู่ระบบเอง', async () => {
    const RE = /[?&]d=([a-f0-9]{16}\.[a-f0-9]{64})/;
    const ip = await newPage({ device: 'iPhone 13' });
    await login(ip, slips[1][1], slips[1][2]);
    await ip.waitForSelector('#view-force-password:not([hidden])');
    await ip.fill('#fpCurrent', slips[1][2]);
    await ip.fill('#fpNew', 'Iphone2026new'); await ip.fill('#fpConfirm', 'Iphone2026new');
    await ip.click('#forcePwForm button[type=submit]');
    await ip.waitForSelector('#view-app:not([hidden])');
    await ip.locator('.modal', { hasText: 'เพิ่มไอคอนเข้าระบบอัตโนมัติ' }).waitFor();
    const iconUrl = ip.url();
    assert.ok(RE.test(iconUrl), iconUrl);
    await modalAction(ip, 'เพิ่มเสร็จแล้ว');
    await ip.context().close();
    const again = await newPage({ device: 'iPhone 13', base: iconUrl });
    await again.waitForSelector('#view-app:not([hidden])');
    await again.click('.tabnav [data-tab="account"]');
    assert.ok(/เปิดจากไอคอนส่วนตัว/.test(await again.textContent('#accDeviceText')));
    await again.context().close();
  });

  await step('E52', 'หน้าเว็บของโรงเรียน (เช่น GitHub Pages): iPhone เปิดเป็นเว็บปกติ เข้าสู่ระบบครั้งเดียว ปิดแล้วเปิดใหม่ไม่ต้องลงชื่อซ้ำ (ไม่ต้องใช้ไอคอนส่วนตัว) · ตั้งลิงก์ในหน้าตั้งค่าแล้ว QR/LINE ใช้ลิงก์ใหม่ · ลิงก์ /exec เดิมบน iPhone มีปุ่มไปลิงก์ใหม่', async () => {
    const API = 'https://script.google.com/macros/s/TESTDEPLOY_0123456789abcdef/exec';
    const SCHOOL = 'https://school.example/shcheck/app/';
    const appDir = path.join(__dirname, '..', 'docs', 'app');
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.json': 'application/json', '.png': 'image/png' };
    const cfgReqs = []; // คำขอ config.js แต่ละครั้ง (ต้องมี ?t= เพื่อไม่ใช้สำเนาเก่าในเครื่อง)
    // เว็บของโรงเรียน (โดเมนแยก) + ลิงก์ /exec ของ Google → ส่งต่อไปเซิร์ฟเวอร์ทดสอบ พร้อม CORS แบบเดียวกับ Apps Script
    const wire = async (ctx) => {
      await ctx.route('https://school.example/**', async r => {
        const u = new URL(r.request().url());
        let f = u.pathname.replace(/^\/shcheck\/app\/?/, '') || 'index.html';
        if (f === 'config.js') cfgReqs.push(u.search);
        if (f === 'config.js') return r.fulfill({ contentType: types['.js'], body: 'window.APP_API_URL = ' + JSON.stringify(API) + ';' });
        const file = path.join(appDir, path.basename(f));
        if (!fs.existsSync(file)) return r.fulfill({ status: 404, body: 'not found' });
        return r.fulfill({ contentType: types[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
      });
      await ctx.route(API + '*', async r => {
        const req = r.request(), u = new URL(req.url());
        const resp = await fetch(base + '/exec' + u.search, { method: req.method(), headers: { 'content-type': 'text/plain;charset=utf-8' }, body: req.method() === 'POST' ? req.postData() : undefined });
        await r.fulfill({ status: resp.status, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json; charset=utf-8' }, body: await resp.text() });
      });
    };
    // 1) iPhone เปิดหน้าเว็บของโรงเรียน: เป็นเว็บปกติ ไม่มีคำเตือน ไม่ต้องสร้างไอคอน
    const ip = await newPage({ device: 'iPhone 13', base: SCHOOL, routes: wire });
    await ip.waitForSelector('#view-login:not([hidden])');
    assert.ok(await ip.isHidden('#loginEnvNote'), 'หน้าเว็บของโรงเรียนจำการเข้าสู่ระบบได้ → ไม่มีคำเตือน');
    assert.strictEqual(await ip.evaluate(() => !!(window.google && window.google.script)), false, 'ไม่ได้อยู่ในเฟรมของ Google');
    await loginOk(ip, 'somsri.j', 'SomsriNew2026');
    await ip.waitForTimeout(400);
    assert.strictEqual(await ip.locator('.modal', { hasText: 'เพิ่มไอคอนเข้าระบบอัตโนมัติ' }).count(), 0, 'ไม่ต้องใช้ไอคอนส่วนตัว');
    assert.ok(!/[?&]d=/.test(ip.url()));
    await ip.click('#checkInBtn').catch(() => {}); // ลงเวลาผ่านหน้าเว็บของโรงเรียนได้ (เรียกระบบผ่าน HTTPS)
    await shot(ip, '45-school-page-mobile.png');
    // ปิด Safari แล้วเปิดใหม่: ข้อมูลของเว็บปกติยังอยู่ → เข้าระบบเองทันที
    const ctx = ip.context();
    await ip.close();
    const p2 = await ctx.newPage();
    p2.on('pageerror', e => pageErrors.push(e.message));
    await p2.goto(SCHOOL);
    await p2.waitForSelector('#view-app:not([hidden])');
    assert.strictEqual(await p2.textContent('#homeName'), 'นางสาวสมศรี ใจดี');
    assert.ok(cfgReqs.length >= 2 && cfgReqs.every(q => /^\?t=\d+$/.test(q)) && new Set(cfgReqs).size === cfgReqs.length,
      'โหลด config.js ใหม่ทุกครั้งที่เปิด (เปลี่ยนลิงก์ /exec แล้วมีผลทันที): ' + cfgReqs.join(' '));
    await ctx.close();
    // 2) ผู้ดูแลตั้ง "ลิงก์หน้าเว็บของโรงเรียน" → แชร์ระบบ/QR ใช้ลิงก์ใหม่
    const d = await newPage({ desktop: true });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="settings"]');
    await d.waitForFunction(() => document.querySelector('#sRemember').value !== ''); // รอโหลดค่าตั้งเดิมก่อนแก้
    await d.fill('#sPublicUrl', SCHOOL);
    await d.click('#setForm button[type=submit]');
    await toast(d, /บันทึก/);
    await d.click('#adminNav [data-sec="share"]');
    await d.waitForFunction((u) => document.querySelector('#shareUrl').value === u, SCHOOL);
    assert.ok((await d.inputValue('#shareMsg')).includes(SCHOOL + '?openExternalBrowser=1'));
    assert.ok(/ใช้ ลิงก์หน้าเว็บของโรงเรียน/.test(await d.textContent('#sharePublicText')));
    await d.context().close();
    // 3) iPhone เปิดลิงก์ /exec เดิม → แนะนำ/มีปุ่มไปลิงก์ใหม่
    const old = await newPage({ device: 'iPhone 13' });
    await old.waitForSelector('#loginEnvNote:not([hidden])');
    assert.ok(/ลิงก์ใหม่ของโรงเรียน/.test(await old.textContent('#loginEnvText')));
    assert.strictEqual(await old.getAttribute('#betterLinkBtn', 'href'), SCHOOL);
    await loginOk(old, 'somsri.j', 'SomsriNew2026');
    await old.locator('.modal', { hasText: 'ใช้ลิงก์ใหม่ของโรงเรียน' }).waitFor();
    await old.context().close();
    // คืนค่าเดิม
    const d2 = await newPage({ desktop: true });
    await loginOk(d2, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d2.click('#toAdminBtn');
    await d2.waitForSelector('#view-admin:not([hidden])');
    await d2.click('#adminNav [data-sec="settings"]');
    await d2.waitForFunction(() => document.querySelector('#sPublicUrl').value !== '');
    await d2.fill('#sPublicUrl', '');
    await d2.click('#setForm button[type=submit]');
    await toast(d2, /บันทึก/);
    await d2.context().close();
  });

  await step('E53', 'กดแอดมินได้แม้เครื่องเคยเก็บหน้าผู้ดูแลที่ผิดไว้ (โหลดใหม่เอง) · ถ้าไฟล์ Admin ในโปรเจกต์ผิด แจ้งวิธีแก้แทนหน้าค้าง', async () => {
    const ver = app.env.context.APP.VERSION;
    // เครื่องที่เคยเก็บหน้าที่ผิด (เนื้อหาของ Index) ไว้ในเวอร์ชันเดียวกัน
    const bad = JSON.stringify({ v: ver, html: '<div id="bootScreen">&lt;?= app.nameTh ?&gt;</div>', script: '' });
    const d = await newPage({ desktop: true, init: (b) => { try { localStorage.setItem('wsh_admin_ui', b); } catch (e) { /* ignore */ } }, initArg: bad });
    await loginOk(d, DEFAULTS.adminUser, ADMIN_NEW_PW);
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden]) #adminNav');
    assert.ok(/window\.Admin = \(function/.test(await d.evaluate(() => localStorage.getItem('wsh_admin_ui'))), 'เก็บหน้าที่ถูกต้องแทน');
    await d.context().close();
    // ไฟล์ Admin ในโปรเจกต์ผิด → หน้าต่างบอกวิธีแก้ ไม่รันสคริปต์ของหน้าที่ผิด
    const H = app.env.context.HtmlService, orig = H.createHtmlOutputFromFile;
    H.createHtmlOutputFromFile = (name) => orig.call(H, ['Admin', 'AdminDashboard', 'AdminScript'].includes(name) ? 'Index' : name);
    try {
      const d2 = await newPage({ desktop: true });
      await loginOk(d2, DEFAULTS.adminUser, ADMIN_NEW_PW);
      await d2.click('#toAdminBtn');
      await d2.locator('.modal', { hasText: 'เปิดหน้าผู้ดูแลระบบไม่ได้' }).waitFor();
      assert.ok(/dist\/Admin\.html/.test(await d2.textContent('.modal')));
      assert.ok(await d2.isHidden('#view-admin'));
      assert.strictEqual(await d2.evaluate(() => localStorage.getItem('wsh_admin_ui')), null);
      await d2.context().close();
    } finally { H.createHtmlOutputFromFile = orig; }
  });

  await step('E54', 'กิจกรรมนอกโรงเรียน (เข้าค่ายลูกเสือ): ผอ. เพิ่มในปฏิทิน (เลือกได้เฉพาะประเภทนี้ แก้วันหยุดไม่ได้) → ครูที่อยู่ค่ายห่างโรงเรียน ~25 กม. เห็นแถบแจ้งและลงเวลาได้ (บันทึกตำแหน่งเป็นหลักฐาน)', async () => {
    await setClock('2026-12-02 07:10:00'); // พุธ
    const adminTok = app.env.call('login', DEFAULTS.adminUser, ADMIN_NEW_PW, { ua: 'e2e' }).data.token;
    const reg = app.env.call('register', { fullName: 'นายวิชัย ผู้อำนวยการ', staffCode: '09001', position: 'ผู้อำนวยการ', username: 'director.wichai', password: 'Director2026ok', confirmPassword: 'Director2026ok', acceptPrivacy: true });
    assert.ok(reg.ok, JSON.stringify(reg));
    const ap = app.env.call('api', adminTok, 'emp.approve', { employeeId: reg.data.reference, role: 'EXECUTIVE' });
    assert.ok(ap.ok, JSON.stringify(ap));
    // ครูผู้กำกับลูกเสือที่ไปค่าย
    const reg2 = app.env.call('register', { fullName: 'นางสาวกานดา ผู้กำกับลูกเสือ', staffCode: '01009', position: 'ครู', username: 'kanda.scout', password: 'KandaScout2026', confirmPassword: 'KandaScout2026', acceptPrivacy: true });
    assert.ok(reg2.ok && app.env.call('api', adminTok, 'emp.approve', { employeeId: reg2.data.reference, role: 'USER' }).ok, JSON.stringify(reg2));
    const d = await newPage({ desktop: true });
    await loginOk(d, 'director.wichai', 'Director2026ok');
    await d.click('#toAdminBtn');
    await d.waitForSelector('#view-admin:not([hidden])');
    await d.click('#adminNav [data-sec="calendar"]');
    await d.waitForSelector('#calList table');
    await d.waitForSelector('#calFormCard:not([hidden])');
    assert.strictEqual(await d.textContent('#calFormTitle'), 'เพิ่มกิจกรรมนอกโรงเรียน');
    assert.strictEqual(await d.inputValue('#calType'), 'OFFSITE_ACTIVITY');
    assert.deepStrictEqual(await d.evaluate(() => Array.from(document.querySelectorAll('#calType option')).filter(o => !o.disabled).map(o => o.value)), ['OFFSITE_ACTIVITY']);
    assert.ok(await d.isHidden('#calFixedBtn') && await d.isHidden('[data-cal-preset="break2"]') && await d.isVisible('#calOffsiteNote'));
    assert.strictEqual(await d.locator('#calList [data-del-cal]').count(), 0, 'วันหยุดเดิม ผอ. แก้ไข/ลบไม่ได้');
    await d.click('[data-cal-preset="camp"]');
    assert.strictEqual(await d.inputValue('#calTitle'), 'เข้าค่ายลูกเสือ-เนตรนารี');
    await d.fill('#calStart', '2026-12-02'); await d.dispatchEvent('#calStart', 'change');
    await d.fill('#calEnd', '2026-12-04');
    await d.click('#calForm button[type=submit]');
    await toast(d, /บันทึกกิจกรรมนอกโรงเรียน “เข้าค่ายลูกเสือ-เนตรนารี” แล้ว \(3 วัน\)/);
    const row = d.locator('#calList tr', { hasText: 'เข้าค่ายลูกเสือ-เนตรนารี' });
    await row.first().waitFor();
    const rowText = await row.textContent();
    assert.ok(/2 ธ\.ค\. – 4 ธ\.ค\. 2569/.test(rowText) && /3 วัน/.test(rowText) && /ลงเวลาได้ทุกที่/.test(rowText), rowText);
    assert.strictEqual(await row.locator('[data-del-cal]').count(), 1, 'ผอ. แก้ไข/ลบกิจกรรมได้');
    await d.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await d.locator('#calFormCard').scrollIntoViewIfNeeded();
    await shot(d, '46-calendar-offsite-desktop.png');
    // ครูอยู่ที่ค่าย ห่างโรงเรียน ~25 กม. และสัญญาณ GPS ไม่แม่นยำ (±600 ม.)
    const CAMP = { latitude: SCHOOL.lat + 0.22, longitude: SCHOOL.lng + 0.08, accuracy: 600 };
    const tp = await newPage({ geo: CAMP });
    await loginOk(tp, 'kanda.scout', 'KandaScout2026');
    await tp.waitForSelector('#offsiteAlert:not([hidden])');
    assert.ok(/วันนี้มีกิจกรรมนอกโรงเรียน: เข้าค่ายลูกเสือ-เนตรนารี/.test(await tp.textContent('#offsiteAlert')));
    assert.ok(/วันนี้ลงได้ทุกที่/.test(await tp.textContent('#checkInSub')));
    await shot(tp, '47-offsite-home-mobile.png');
    await tp.click('#checkInBtn');
    await tp.waitForSelector('.modal .result-hero.ok', { timeout: 25000 });
    const body = await tp.textContent('.modal');
    assert.ok(/ลงเวลาเข้างานสำเร็จ/.test(body) && /กิจกรรมนอกโรงเรียน: เข้าค่ายลูกเสือ-เนตรนารี/.test(body) && /ห่างจากโรงเรียน \d+(\.\d+)? กม\./.test(body), body);
    assert.ok(!/นอกพื้นที่โรงเรียน/.test(body), body);
    await shot(tp, '48-offsite-checkin-mobile.png');
    const logs = app.env.SpreadsheetApp.openById(app.env.state.props.SPREADSHEET_ID).getSheetByName('AttendanceLogs')._records();
    const log = logs.find(l => l.Date === '2026-12-02' && l.Type === 'IN' && l.FullName === 'นางสาวกานดา ผู้กำกับลูกเสือ');
    assert.ok(log && log.Note === 'กิจกรรมนอกโรงเรียน: เข้าค่ายลูกเสือ-เนตรนารี' && Number(log.DistanceM) > 20000 && Number(log.Accuracy) === 600, JSON.stringify(log));
    // ผอ. เห็นกิจกรรมของวันนี้ในหน้าภาพรวม
    await d.click('#adminNav [data-sec="overview"]');
    await d.waitForFunction(() => /กิจกรรมนอกโรงเรียน: เข้าค่ายลูกเสือ-เนตรนารี/.test(document.querySelector('#ovDate').textContent));
    await tp.context().close();
    await d.context().close();
  });

  await step('E20', 'ไม่มี JavaScript error ในทุกหน้าที่ทดสอบ', async () => {
    assert.deepStrictEqual(pageErrors, []);
  });

  await browser.close();
  app.server.close();
  const passed = results.filter(r => r.ok).length;
  console.log(`\n${passed}/${results.length} passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  fs.mkdirSync(path.join(__dirname, 'results'), { recursive: true });
  const variant = (process.env.GAS_SRC || 'src') === 'dist' ? '-dist' : '';
  fs.writeFileSync(path.join(__dirname, 'results', 'e2e-results' + variant + '.md'), [
    '# ผลการทดสอบ End-to-End (Chromium + GPS จำลอง)' + (variant ? ' — ชุดติดตั้งแบบง่าย (dist/ 3 ไฟล์)' : ''), '', `รันเมื่อ: ${new Date().toISOString()}  `, `ผลรวม: **${passed}/${results.length} ผ่าน**`, '',
    '| รหัส | รายการทดสอบ | ผล | เวลา (ms) |', '|---|---|---|---|',
    ...results.map(r => `| ${r.id} | ${r.name} | ${r.ok ? '✅ ผ่าน' : '❌ ไม่ผ่าน'} | ${r.ms} |`), ''].join('\n'));
  process.exitCode = passed === results.length ? 0 : 1;
})().catch(e => { console.error(e); process.exitCode = 1; try { browser && browser.close(); app && app.server.close(); } catch (x) { /* ignore */ } });
