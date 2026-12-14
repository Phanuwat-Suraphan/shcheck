/**
 * ============================================================================
 *  Admin.gs — Dashboard ผู้บริหาร/ผู้ดูแลระบบ, จัดการสมาชิก, ตั้งค่า, ปฏิทิน, Audit Log
 * ============================================================================
 *  ทุกฟังก์ชันในไฟล์นี้ถูกเรียกผ่าน api() เท่านั้น ซึ่งตรวจสอบ Session + Role
 *  ฝั่ง Server ก่อนทุกครั้ง (ดูตาราง getRoutes_ ใน Code.gs)
 * ============================================================================
 */

/** ส่ง HTML + JavaScript ของหน้า Admin ให้เฉพาะผู้บริหาร/ผู้ดูแลระบบ */
function getAdminView_(ctx) {
  var html, script = '';
  try {
    // ชุดติดตั้งแบบง่าย (dist/): หน้า Admin รวมอยู่ในไฟล์ Admin.html ไฟล์เดียว
    html = HtmlService.createHtmlOutputFromFile('Admin').getContent();
  } catch (e) {
    html = HtmlService.createHtmlOutputFromFile('AdminDashboard').getContent();
    script = HtmlService.createHtmlOutputFromFile('AdminScript').getContent();
  }
  // วางไฟล์ผิด (เช่น ไฟล์ Admin มีเนื้อหาของ Index) → แจ้งวิธีแก้ แทนการส่งหน้าที่ใช้ไม่ได้ไป
  // ตรวจจากโค้ดของหน้าผู้ดูแล (window.Admin = (function) — Google HtmlService ตัดหมายเหตุ HTML <!-- --> ทิ้ง
  // จึงใช้เครื่องหมาย WSH-ADMIN-UI ในหมายเหตุเป็นหลักไม่ได้ (เคยทำให้ไฟล์ที่ถูกต้องถูกปฏิเสธใน 1.23.1)
  var all = html + script;
  if (all.indexOf('WSH-ADMIN-UI') < 0 && all.indexOf('window.Admin = (function') < 0) {
    var asIndex = html.indexOf('bootScreen') >= 0;
    throw appError_('ไฟล์หน้าผู้ดูแลระบบในโปรเจกต์ Apps Script ไม่ถูกต้อง' + (asIndex ? ' (ไฟล์ Admin มีเนื้อหาเดียวกับไฟล์ Index)' : '') +
      ' — เจ้าของระบบ: เปิด Apps Script → ไฟล์ Admin → ลบเนื้อหาเดิมทั้งหมด → วางเนื้อหาไฟล์ dist/Admin.html (บรรทัดที่ 2 ต้องเขียนว่า “ไฟล์ Admin.html (หน้าผู้บริหาร/ผู้ดูแลระบบ)”) → บันทึก → Deploy เวอร์ชันใหม่', 'BAD_INSTALL');
  }
  return {
    html: html,
    script: script,
    role: ctx.user.Role,
    roleLabel: ROLE_LABELS[ctx.user.Role]
  };
}

/* ========================================================================== */
/*  Overview                                                                  */
/* ========================================================================== */

/**
 * รายการตั้งค่าเริ่มต้นที่ควรทำให้ครบ (แสดงบนหน้าภาพรวมของผู้ดูแลระบบจนกว่าจะครบ)
 * ตรวจจากข้อมูลจริงทั้งหมด ไม่ต้องติ๊กเอง
 */
/** ครูเริ่มลงเวลาแล้วหรือยัง — อ่านเฉพาะคอลัมน์รหัสบุคลากรของสรุปรายวัน และจำผลไว้เมื่อเป็นจริง (ไม่กลับเป็นเท็จ) */
function staffStartedUsing_(activeIds) {
  if (scriptProps_().FIRST_USE_AT) return true;
  var t = getTable_('DailySummary');
  var last = t.sheet.getLastRow();
  if (last < 2) return false;
  var used = t.sheet.getRange(2, t.idx.EmployeeID + 1, last - 1, 1).getValues().some(function (r) { return activeIds[valueFromCell_(r[0], 'str')]; });
  if (used) {
    try { PropertiesService.getScriptProperties().setProperty('FIRST_USE_AT', nowStamp_()); MEMO_.props = null; } catch (e) { /* ignore */ }
  }
  return used;
}

function setupChecklist_(s, allEmps, today) {
  var active = allEmps.filter(function (e) { return e.Status === EMP_STATUS.ACTIVE; });
  var activeIds = {};
  active.forEach(function (e) { if (e.Role !== ROLES.ADMIN) activeIds[e.EmployeeID] = true; });
  var y = +today.substr(0, 4);
  var cal = getCalendarMap_();
  var schoolBreak = Object.keys(cal).some(function (d) {
    return cal[d].type === 'SPECIAL_HOLIDAY' && (+d.substr(0, 4) === y || +d.substr(0, 4) === y + 1);
  });
  var items = [
    { key: 'geo', done: s.geofenceConfigured, sec: 'settings', title: 'ตั้งพิกัดโรงเรียน', hint: 'ไปที่โรงเรียนแล้วกด “ใช้ตำแหน่งปัจจุบันของฉัน” ในหน้าตั้งค่า' },
    { key: 'confirm', done: s.settingsConfirmed, sec: 'settings', title: 'ตรวจเวลาทำงานแล้วกดยืนยัน', hint: 'เวลาเริ่มงาน / ถือว่าสาย / เลิกงาน ให้ตรงกับคำสั่งของโรงเรียน' },
    { key: 'director', done: !!s.directorName, sec: 'settings', title: 'ใส่ชื่อผู้อำนวยการ', hint: 'ใช้ในช่องลงนามของใบลาและรายงาน' },
    { key: 'break', done: schoolBreak, sec: 'calendar', title: 'เพิ่มวันปิดภาคเรียน/วันหยุดของโรงเรียน', hint: 'ถ้าไม่เพิ่ม ช่วงปิดภาคเรียนครูทุกคนจะถูกนับว่าขาดงาน' },
    { key: 'staff', done: Object.keys(activeIds).length > 0, sec: 'share', title: 'เพิ่มครูและบุคลากร', hint: 'วางรายชื่อจาก Excel แล้วพิมพ์บัตรเข้าใช้งาน หรือส่งลิงก์ให้สมัครเอง' },
    { key: 'firstUse', done: staffStartedUsing_(activeIds), sec: 'share', title: 'ครูเริ่มลงเวลา', hint: 'ติดประกาศ QR Code ที่ห้องพักครู หรือส่งข้อความในกลุ่ม LINE' }
  ];
  var done = items.filter(function (i) { return i.done; }).length;
  return { items: items, done: done, total: items.length, complete: done === items.length };
}

function getAdminOverview_(ctx) {
  var s = ctx.settings;
  var today = todayStr_();
  var emps = getActiveEmployees_().filter(function (e) { return e.ActiveFrom && e.ActiveFrom <= today; });
  var res = computeAttendance_({ employees: emps, from: today, to: today });
  var c = { total: 0, present: 0, onTime: 0, late: 0, leave: 0, official: 0, absent: 0, notYet: 0, incomplete: 0, inProgress: 0, holidayWork: 0 };
  var list = [];
  res.people.forEach(function (pp) {
    var d = pp.days[0];
    if (!d) return;
    c.total++;
    if (d.status === 'PRESENT' || d.status === 'LATE') c.present++;
    if (d.status === 'PRESENT') c.onTime++;
    if (d.status === 'LATE') c.late++;
    if (d.leave) { if (d.leave.type === 'OFFICIAL') c.official++; else c.leave++; }
    if (d.status === 'ABSENT') c.absent++;
    if (d.status === 'NOT_YET') c.notYet++;
    if (d.missingIn || d.missingOut) c.incomplete++;
    if (d.inProgress) c.inProgress++;
    if (d.status === 'HOLIDAY_WORK') c.holidayWork++;
    list.push({
      employeeId: pp.emp.employeeId, staffCode: pp.emp.staffCode, fullName: pp.emp.fullName, position: pp.emp.position,
      checkIn: d.checkIn ? d.checkIn.substr(0, 5) : '', checkOut: d.checkOut ? d.checkOut.substr(0, 5) : '',
      status: d.status, statusLabel: d.statusLabel, note: d.note, lateMinutes: d.lateMinutes, missingOut: d.missingOut, missingIn: d.missingIn,
      leaveType: d.leave ? d.leave.type : '',
      leaveLabel: d.leave ? d.leave.typeLabel + (d.leave.period !== 'FULL' ? ' ' + d.leave.periodLabel : '') : ''
    });
  });
  list.sort(function (a, b) {
    if (a.checkIn && b.checkIn) return a.checkIn < b.checkIn ? 1 : -1;
    if (a.checkIn) return -1;
    if (b.checkIn) return 1;
    return String(a.staffCode).localeCompare(String(b.staffCode), 'th', { numeric: true });
  });
  // แนวโน้ม 7 วันทำงานล่าสุด
  var trendRes = computeAttendance_({ employees: emps, from: addDays_(today, -20), to: today });
  var workdates = trendRes.dates.filter(function (d) { return trendRes.infos[d].isWorkday; }).slice(-7);
  var trend = { labels: [], onTime: [], late: [], leave: [], official: [], absent: [] };
  workdates.forEach(function (date) {
    var t = { onTime: 0, late: 0, leave: 0, official: 0, absent: 0 };
    trendRes.people.forEach(function (pp) {
      pp.days.forEach(function (d) {
        if (d.date !== date) return;
        if (d.status === 'PRESENT') t.onTime++;
        else if (d.status === 'LATE') t.late++;
        else if (d.status === 'LEAVE') t.leave++;
        else if (d.status === 'OFFICIAL') t.official++;
        else if (d.status === 'ABSENT') t.absent++;
      });
    });
    trend.labels.push(thaiDate_(date, 'short').replace(/ \d+$/, ''));
    trend.onTime.push(t.onTime); trend.late.push(t.late); trend.leave.push(t.leave); trend.official.push(t.official); trend.absent.push(t.absent);
  });
  var allEmps = getEmployees_();
  var warnings = [];
  if (!s.geofenceConfigured) warnings.push('ยังไม่ได้ตั้งค่าพิกัดโรงเรียน บุคลากรจะยังไม่สามารถลงเวลาได้');
  // ผู้ดูแลระบบเห็นรายการนี้ในการ์ด "ตั้งค่าเริ่มต้นให้ครบ" แล้ว
  if (!s.settingsConfirmed && ctx.user.Role !== ROLES.ADMIN) warnings.push('การตั้งค่าเวลาทำงาน/รัศมี GPS ยังเป็นค่าตัวอย่าง กรุณาตรวจสอบให้ตรงกับระเบียบของโรงเรียนแล้วกดยืนยันในหน้าตั้งค่า');
  holidayDataWarnings_(today).forEach(function (w) { warnings.push(w); });
  if (ctx.user.Role === ROLES.ADMIN && maintenanceStale_()) {
    warnings.push('งานอัตโนมัติตอนกลางคืน (สำรองข้อมูล, ลบพิกัด GPS ที่ครบกำหนด, เพิ่มวันหยุดปีถัดไป) ไม่ได้ทำงานมาหลายวัน — กรุณาเปิดหน้าตั้งค่า → สถานะระบบ แล้วกด “ติดตั้งงานอัตโนมัติ”');
  }
  var storage = driveStorageInfo_();
  if (storage && storage.percent >= 85) {
    warnings.push('พื้นที่ Google Drive ของบัญชีระบบใช้ไปแล้ว ' + storage.percent + '% (' + storage.usedLabel + ' จาก ' + storage.limitLabel +
      ') หากเต็ม ระบบจะบันทึกการลงเวลาไม่ได้ กรุณาลบไฟล์ที่ไม่ใช้/ล้างถังขยะ/ลบอีเมลเก่า หรือเพิ่มพื้นที่');
  }
  var info = getDayInfo_(today, s);
  return {
    setup: ctx.user.Role === ROLES.ADMIN ? setupChecklist_(s, allEmps, today) : null,
    announcement: getAnnouncement_(),
    approvals: approvalCounts_(ctx.user),
    date: today,
    dateLabel: thaiDate_(today, 'long'),
    nowLabel: nowTimeStr_().substr(0, 5),
    school: APP.SCHOOL_FULL,
    isWorkday: info.isWorkday,
    holidayName: info.holidayName,
    offsite: info.offsite,
    serverNow: nowMs_(),
    workEnd: s.workEnd,
    counts: c,
    storage: storage,
    pending: {
      registrations: allEmps.filter(function (e) { return e.Status === EMP_STATUS.PENDING; }).length,
      leaves: readAll_('LeaveRequests').filter(function (r) { return r.Status === 'PENDING'; }).length,
      corrections: readAll_('CorrectionRequests').filter(function (r) { return r.Status === 'PENDING'; }).length,
      passwordResets: ctx.user.Role === ROLES.ADMIN ? allEmps.filter(function (e) { return e.Status === EMP_STATUS.ACTIVE && e.ResetRequestedAt; }).length : 0
    },
    totalStaff: allEmps.filter(function (e) { return e.Status === EMP_STATUS.ACTIVE; }).length,
    trend: trend,
    today: list,
    warnings: warnings
  };
}

/** พื้นที่ Google Drive ของบัญชีที่ใช้ติดตั้งระบบ (ใช้ร่วมกับ Gmail/Google Photos) */
function driveStorageInfo_(fresh) {
  var cache = CacheService.getScriptCache();
  if (!fresh) {
    try { var hit = cache.get('drive_storage_v1'); if (hit) return JSON.parse(hit).info; } catch (e0) { /* ignore */ }
  }
  var info = null;
  try {
    var used = DriveApp.getStorageUsed(), limit = DriveApp.getStorageLimit();
    function gb(b) { return round_(b / Math.pow(1024, 3), 2) + ' GB'; }
    // limit <= 0 = ไม่จำกัด (เช่น บางบัญชีองค์กร)
    info = limit && limit > 0 ? { used: used, limit: limit, percent: Math.round(used / limit * 100), usedLabel: gb(used), limitLabel: gb(limit) } : null;
  } catch (e) {
    return null;
  }
  // การเรียก Drive ใช้เวลานาน และพื้นที่เปลี่ยนช้า → จำไว้ 30 นาที
  try { cache.put('drive_storage_v1', JSON.stringify({ info: info }), 1800); } catch (e2) { /* ignore */ }
  return info;
}

/* ========================================================================== */
/*  Members                                                                   */
/* ========================================================================== */

function employeeView_(e, locked) {
  return {
    employeeId: e.EmployeeID, staffCode: e.StaffCode, fullName: e.FullName, position: e.Position,
    username: e.Username, role: e.Role, roleLabel: ROLE_LABELS[e.Role] || e.Role,
    status: e.Status, statusLabel: EMP_STATUS_LABELS[e.Status] || e.Status,
    mustChangePassword: !!e.MustChangePassword,
    activeFrom: e.ActiveFrom, activeFromLabel: e.ActiveFrom ? thaiDate_(e.ActiveFrom, 'short') : '',
    activeTo: e.ActiveTo,
    createdLabel: thaiStamp_(e.CreatedAt), createdBy: e.CreatedBy,
    approvedBy: e.ApprovedBy, approvedLabel: thaiStamp_(e.ApprovedAt),
    lastLoginLabel: thaiStamp_(e.LastLoginAt), note: e.Note,
    resetRequested: !!e.ResetRequestedAt, resetRequestedLabel: thaiStamp_(e.ResetRequestedAt), resetNote: e.ResetRequestNote || '',
    locked: !!locked
  };
}

function listEmployeesBasic_(ctx) {
  return getEmployees_().filter(function (e) { return e.Status === EMP_STATUS.ACTIVE || e.Status === EMP_STATUS.INACTIVE; })
    .sort(function (a, b) { return String(a.StaffCode).localeCompare(String(b.StaffCode), 'th', { numeric: true }); })
    .map(function (e) {
      return { employeeId: e.EmployeeID, staffCode: e.StaffCode, fullName: e.FullName, position: e.Position, status: e.Status };
    });
}

function listEmployees_(ctx, p) {
  var q = cleanLine_(p.q, 60).toLowerCase();
  var status = String(p.status || 'ALL');
  var role = String(p.role || 'ALL');
  var list = getEmployees_().filter(function (e) {
    if (status !== 'ALL' && e.Status !== status) return false;
    if (role !== 'ALL' && e.Role !== role) return false;
    if (q && (e.FullName + ' ' + e.StaffCode + ' ' + e.Username).toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) {
    if (a.Status !== b.Status) return a.Status === 'PENDING' ? -1 : (b.Status === 'PENDING' ? 1 : (a.Status < b.Status ? -1 : 1));
    return String(a.StaffCode).localeCompare(String(b.StaffCode), 'th', { numeric: true });
  });
  var keys = list.map(function (e) { return loginFailKey_(e.Username); });
  var states = keys.length ? CacheService.getScriptCache().getAll(keys) : {};
  return list.map(function (e, i) {
    var raw = states[keys[i]];
    var locked = false;
    if (raw) { try { locked = JSON.parse(raw).lockedUntil > nowMs_(); } catch (x) { locked = false; } }
    return employeeView_(e, locked);
  });
}

function requireTargetEmployee_(id) {
  var e = findOne_('Employees', 'EmployeeID', String(id || ''));
  if (!e) throw appError_('ไม่พบข้อมูลบุคลากร', 'NOT_FOUND');
  return e;
}

function assertNotSelf_(ctx, target, what) {
  if (target.EmployeeID === ctx.user.EmployeeID) throw appError_('ไม่สามารถ' + what + 'บัญชีของตนเองได้', 'FORBIDDEN');
}

/** ต้องเหลือผู้ดูแลระบบที่ใช้งานอย่างน้อย 1 คน */
function assertKeepsAnAdmin_(targetId) {
  var others = readAll_('Employees').filter(function (e) {
    return e.EmployeeID !== targetId && e.Role === ROLES.ADMIN && e.Status === EMP_STATUS.ACTIVE;
  });
  if (!others.length) throw appError_('ต้องมีผู้ดูแลระบบที่ใช้งานอยู่อย่างน้อย 1 คน', 'FORBIDDEN');
}

function snapshotEmployee_(e) {
  return {
    staffCode: e.StaffCode, fullName: e.FullName, position: e.Position, username: e.Username,
    role: e.Role, status: e.Status, activeFrom: e.ActiveFrom, activeTo: e.ActiveTo
  };
}

function validRole_(r) {
  if (!ROLES[r]) throw appError_('ประเภทผู้ใช้งานไม่ถูกต้อง', 'VALIDATION', { field: 'role' });
  return r;
}

/** เพิ่มสมาชิกโดยผู้ดูแลระบบ — ระบบสุ่มรหัสผ่านชั่วคราว (แสดงครั้งเดียว) และบังคับเปลี่ยนเมื่อเข้าสู่ระบบ */
function createEmployee_(ctx, p) {
  var data = validateEmployeeInput_(p, { requirePassword: false, autoCode: true });
  var role = validRole_(String(p.role || ROLES.USER));
  var temp = generateTempPassword_(12);
  var hash = hashPassword_(temp);
  var rec = withLock_(function () {
    if (!data.staffCode) data.staffCode = nextStaffCode_();
    assertUniqueEmployee_(data.username, data.staffCode, null);
    var r = {
      EmployeeID: newId_('EMP'), StaffCode: data.staffCode, FullName: data.fullName, Position: data.position,
      Username: data.username, PasswordHash: hash, Role: role, Status: EMP_STATUS.ACTIVE,
      MustChangePassword: true, SessionVersion: 1, ActiveFrom: todayStr_(), ActiveTo: '',
      CreatedAt: nowStamp_(), CreatedBy: ctx.user.FullName, UpdatedAt: nowStamp_(),
      ApprovedBy: ctx.user.FullName, ApprovedAt: nowStamp_(), LastLoginAt: '', Note: cleanLine_(p.note, 200)
    };
    appendRecord_('Employees', r);
    return r;
  });
  writeAudit_(ctx, 'EMPLOYEE_CREATE', 'Employee', rec.EmployeeID, snapshotEmployee_(rec));
  return {
    employee: employeeView_(rec, false),
    tempPassword: temp,
    message: 'เพิ่มบุคลากรเรียบร้อย กรุณาแจ้งรหัสผ่านชั่วคราวแก่เจ้าของบัญชีโดยตรง (แสดงเพียงครั้งเดียว)'
  };
}

/* ---------- เพิ่มบุคลากรหลายคนพร้อมกัน (วางรายชื่อจาก Excel) ---------- */

/** แปลงชื่อตำแหน่งที่พิมพ์มา (เช่น ครูชำนาญการ, ธุรการ) เป็นตำแหน่งในระบบ */
function mapPosition_(raw) {
  var t = cleanLine_(raw, 60);
  if (!t) return 'ครู';
  if (POSITIONS.indexOf(t) >= 0) return t;
  if (/^(ผู้อำนวยการ|ผอ\.?)/.test(t)) return 'ผู้อำนวยการ';
  if (/ครู/.test(t)) return 'ครู';
  if (/ธุรการ|บุคลากร|การเงิน|พัสดุ|บรรณารักษ์|รองผู้อำนวยการ/.test(t)) return 'บุคลากรทางการศึกษา';
  return 'เจ้าหน้าที่อื่น ๆ';
}

/** สร้างชื่อผู้ใช้จากรหัสบุคลากร (เช่น T001 → t001, 1234 → t1234) ไม่ซ้ำกับ taken */
function suggestUsername_(staffCode, taken) {
  var b = String(staffCode || '').toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!/^[a-z]/.test(b)) b = 't' + b;
  if (b.length < 4) b = 'user' + b;
  b = b.substr(0, 26);
  var u = b, n = 2;
  while (taken[u]) u = b + '.' + (n++);
  taken[u] = true;
  return u;
}

/** รหัสผ่านชั่วคราว (สุ่ม 12 ตัว) ใช้รอบ PBKDF2 น้อยลงเพื่อสร้างหลายบัญชีได้เร็ว — ระบบบังคับเปลี่ยนรหัสเมื่อเข้าครั้งแรก */
var BULK_TEMP_ITERATIONS_ = 20000;

/**
 * เพิ่มบุคลากรหลายคน: ตรวจทุกแถวก่อน ถ้ามีแถวผิดจะไม่สร้างบัญชีใดเลย (แก้แล้วส่งใหม่ได้ทันที)
 * @param {{rows: Array<{staffCode, fullName, position}>, role?: string}} p
 */
function bulkCreateEmployees_(ctx, p) {
  var rows = Array.isArray(p.rows) ? p.rows : [];
  if (!rows.length) throw appError_('กรุณาวางรายชื่อบุคลากรอย่างน้อย 1 คน', 'VALIDATION');
  if (rows.length > 50) throw appError_('เพิ่มได้ครั้งละไม่เกิน 50 คน กรุณาแบ่งส่งเป็นหลายครั้ง', 'VALIDATION');
  var role = validRole_(String(p.role || ROLES.USER));
  var existing = readAll_('Employees');
  var takenUser = {}, takenCode = {};
  existing.forEach(function (e) { takenUser[normalizeUsername_(e.Username)] = true; takenCode[normalizeStaffCode_(e.StaffCode)] = 'มีในระบบแล้ว'; });
  var errors = [], items = [];
  rows.forEach(function (r, i) {
    r = r || {};
    try {
      var code = normalizeStaffCode_(r.staffCode);
      if (code && takenCode[code]) throw appError_('รหัสบุคลากร ' + code + ' ' + (takenCode[code] === true ? 'ซ้ำในรายการ' : takenCode[code]), 'DUPLICATE');
      var data = validateEmployeeInput_({ fullName: r.fullName, staffCode: code, position: mapPosition_(r.position), username: 'placeholder' }, { autoCode: true });
      if (!data.staffCode) data.staffCode = nextStaffCode_(takenCode);
      data.username = suggestUsername_(data.staffCode, takenUser);
      takenCode[data.staffCode] = true;
      items.push(data);
    } catch (e) {
      errors.push({ line: i + 1, message: e.message || String(e) });
    }
  });
  if (errors.length) {
    throw appError_('ข้อมูลไม่ถูกต้อง ' + errors.length + ' แถว — ยังไม่ได้สร้างบัญชีใด ๆ กรุณาแก้ไขแล้วกดใหม่', 'VALIDATION', { rows: errors });
  }
  items.forEach(function (it) {
    it.temp = generateTempPassword_(12);
    it.hash = hashPassword_(it.temp, Math.min(getConfiguredIterations_(), BULK_TEMP_ITERATIONS_));
  });
  var recs = withLock_(function () {
    // ตรวจซ้ำอีกครั้งภายใต้ Lock (กันการสมัครพร้อมกัน)
    items.forEach(function (it) { assertUniqueEmployee_(it.username, it.staffCode, null); });
    var now = nowStamp_(), today = todayStr_();
    var list = items.map(function (it) {
      return {
        EmployeeID: newId_('EMP'), StaffCode: it.staffCode, FullName: it.fullName, Position: it.position,
        Username: it.username, PasswordHash: it.hash, Role: role, Status: EMP_STATUS.ACTIVE,
        MustChangePassword: true, SessionVersion: 1, ActiveFrom: today, ActiveTo: '',
        CreatedAt: now, CreatedBy: ctx.user.FullName, UpdatedAt: now,
        ApprovedBy: ctx.user.FullName, ApprovedAt: now, LastLoginAt: '', Note: 'เพิ่มแบบหลายคน'
      };
    });
    appendRecords_('Employees', list);
    return list;
  });
  writeAudit_(ctx, 'EMPLOYEE_BULK_CREATE', 'Employee', '', {
    count: recs.length, role: role, staff: recs.map(function (r) { return r.StaffCode + ' ' + r.FullName; })
  });
  return {
    created: recs.map(function (r, i) {
      return { employeeId: r.EmployeeID, staffCode: r.StaffCode, fullName: r.FullName, position: r.Position, username: r.Username, tempPassword: items[i].temp };
    }),
    message: 'เพิ่มบุคลากร ' + recs.length + ' คนเรียบร้อย — พิมพ์บัตรเข้าใช้งานหรือคัดลอกรหัสผ่านชั่วคราวก่อนปิดหน้าต่าง (แสดงครั้งเดียว)'
  };
}

/* ---------- ประกาศถึงบุคลากร (แสดงบนหน้าแรกของทุกคน) ---------- */

/** ประกาศที่ยังไม่หมดอายุ หรือ null (เก็บใน Script Properties — ไม่ต้องอ่านชีตเพิ่ม) */
function getAnnouncement_() {
  var raw = scriptProps_().ANNOUNCEMENT;
  if (!raw) return null;
  var a;
  try { a = JSON.parse(raw); } catch (e) { return null; }
  if (!a || !a.text || (a.until && a.until < todayStr_())) return null;
  return { id: a.id, text: a.text, until: a.until, untilLabel: thaiDate_(a.until), by: a.by, atLabel: thaiStamp_(a.at) };
}

/** ผู้บริหาร/ผู้ดูแลระบบประกาศข้อความถึงบุคลากรทุกคน (แทนประกาศเดิม) */
function saveAnnouncement_(ctx, p) {
  var text = cleanText_(p.text, 1000);
  if (text.length < 2) throw appError_('กรุณาพิมพ์ข้อความประกาศ', 'VALIDATION', { field: 'text' });
  if (text.length > 300) throw appError_('ข้อความประกาศต้องไม่เกิน 300 ตัวอักษร', 'VALIDATION', { field: 'text' });
  var until = String(p.until || ''), today = todayStr_();
  if (!isValidYmd_(until)) throw appError_('กรุณาเลือกวันสุดท้ายที่แสดงประกาศ', 'VALIDATION', { field: 'until' });
  if (until < today) throw appError_('วันสุดท้ายที่แสดงต้องไม่ก่อนวันนี้', 'VALIDATION', { field: 'until' });
  if (until > addDays_(today, 90)) throw appError_('แสดงประกาศได้นานไม่เกิน 90 วัน', 'VALIDATION', { field: 'until' });
  var a = { id: newId_('AN'), text: text, until: until, by: ctx.user.FullName, at: nowStamp_() };
  PropertiesService.getScriptProperties().setProperty('ANNOUNCEMENT', JSON.stringify(a));
  MEMO_.props = null;
  writeAudit_(ctx, 'ANNOUNCEMENT_SAVE', 'Announcement', a.id, { text: text, until: until });
  return { announcement: getAnnouncement_(), message: 'ประกาศแล้ว — บุคลากรจะเห็นบนหน้าแรกถึงวันที่ ' + thaiDate_(until) };
}

function clearAnnouncement_(ctx) {
  var cur = getAnnouncement_();
  PropertiesService.getScriptProperties().deleteProperty('ANNOUNCEMENT');
  MEMO_.props = null;
  writeAudit_(ctx, 'ANNOUNCEMENT_CLEAR', 'Announcement', cur ? cur.id : '', cur ? { text: cur.text } : null);
  return { announcement: null, message: 'ลบประกาศแล้ว' };
}

/* ---------- สำรองฐานข้อมูล ---------- */

function backupNow_(ctx) {
  var r = backupDatabase_();
  writeAudit_(ctx, 'BACKUP', 'SYSTEM', '', r);
  return { backup: backupInfo_(), message: 'สำรองข้อมูลแล้ว (' + r.name + ') — เก็บไว้ ' + r.kept + ' ชุดล่าสุด' };
}

/** ลิงก์เว็บแอปสำหรับแชร์/ทำ QR Code (ใช้ /exec เสมอ) */
function getAppLink_(ctx) {
  var url = '';
  try { url = String(ScriptApp.getService().getUrl() || ''); } catch (e) { url = ''; }
  url = url.replace(/\/dev(\?.*)?$/, '/exec');
  var pub = ctx.settings.publicAppUrl;
  // มีหน้าเว็บของโรงเรียน → ใช้เป็นลิงก์หลักใน QR/ข้อความ LINE (iPhone จำการเข้าสู่ระบบได้)
  return { url: pub || url, execUrl: url, publicUrl: pub, school: APP.SCHOOL_FULL, nameTh: APP.NAME_TH, allowRegistration: ctx.settings.allowRegistration };
}

function updateEmployee_(ctx, p) {
  var data = validateEmployeeInput_(p, { requirePassword: false });
  var note = p.note !== undefined ? cleanLine_(p.note, 200) : undefined;
  var out = withLock_(function () {
    var e = requireTargetEmployee_(p.employeeId);
    assertUniqueEmployee_(data.username, data.staffCode, e.EmployeeID);
    var patch = {
      StaffCode: data.staffCode, FullName: data.fullName, Position: data.position, Username: data.username, UpdatedAt: nowStamp_()
    };
    if (note !== undefined) patch.Note = note;
    return { before: e, after: updateRecord_('Employees', e._row, patch) };
  });
  writeAudit_(ctx, 'EMPLOYEE_UPDATE', 'Employee', out.after.EmployeeID, {
    before: snapshotEmployee_(out.before), after: snapshotEmployee_(out.after)
  });
  return { employee: employeeView_(out.after, false), message: 'บันทึกข้อมูลบุคลากรแล้ว' };
}

function setEmployeeStatus_(ctx, p) {
  var status = String(p.status || '');
  if (status !== EMP_STATUS.ACTIVE && status !== EMP_STATUS.INACTIVE) throw appError_('สถานะไม่ถูกต้อง', 'VALIDATION');
  var out = withLock_(function () {
    var e = requireTargetEmployee_(p.employeeId);
    assertNotSelf_(ctx, e, 'เปลี่ยนสถานะ');
    if (e.Status === EMP_STATUS.PENDING || e.Status === EMP_STATUS.REJECTED) {
      throw appError_('บัญชีนี้ยังไม่ผ่านการอนุมัติ กรุณาใช้เมนูอนุมัติสมาชิก', 'VALIDATION');
    }
    if (status === EMP_STATUS.INACTIVE && e.Role === ROLES.ADMIN) assertKeepsAnAdmin_(e.EmployeeID);
    var patch = { Status: status, UpdatedAt: nowStamp_(), SessionVersion: (Number(e.SessionVersion) || 0) + 1 };
    if (status === EMP_STATUS.INACTIVE) patch.ActiveTo = todayStr_();
    else { patch.ActiveTo = ''; if (!e.ActiveFrom) patch.ActiveFrom = todayStr_(); }
    return { before: e, after: updateRecord_('Employees', e._row, patch) };
  });
  writeAudit_(ctx, status === EMP_STATUS.ACTIVE ? 'EMPLOYEE_ACTIVATE' : 'EMPLOYEE_DEACTIVATE', 'Employee', out.after.EmployeeID,
    { before: out.before.Status, after: out.after.Status });
  return { employee: employeeView_(out.after, false), message: status === EMP_STATUS.ACTIVE ? 'เปิดใช้งานบัญชีแล้ว' : 'ปิดใช้งานบัญชีแล้ว (ผู้ใช้ถูกออกจากระบบทันที)' };
}

function setEmployeeRole_(ctx, p) {
  var role = validRole_(String(p.role || ''));
  var out = withLock_(function () {
    var e = requireTargetEmployee_(p.employeeId);
    assertNotSelf_(ctx, e, 'เปลี่ยนประเภทผู้ใช้งานของ');
    if (e.Role === ROLES.ADMIN && role !== ROLES.ADMIN) assertKeepsAnAdmin_(e.EmployeeID);
    return { before: e, after: updateRecord_('Employees', e._row, { Role: role, UpdatedAt: nowStamp_() }) };
  });
  writeAudit_(ctx, 'EMPLOYEE_ROLE_CHANGE', 'Employee', out.after.EmployeeID, { before: out.before.Role, after: out.after.Role });
  return { employee: employeeView_(out.after, false), message: 'เปลี่ยนประเภทผู้ใช้งานเป็น ' + ROLE_LABELS[role] + ' แล้ว' };
}

function approveRegistration_(ctx, p) {
  var role = validRole_(String(p.role || ROLES.USER));
  var out = withLock_(function () {
    var e = requireTargetEmployee_(p.employeeId);
    if (e.Status !== EMP_STATUS.PENDING) throw appError_('บัญชีนี้ไม่ได้อยู่ในสถานะรออนุมัติ', 'VALIDATION');
    return {
      before: e,
      after: updateRecord_('Employees', e._row, {
        Status: EMP_STATUS.ACTIVE, Role: role, ActiveFrom: todayStr_(), ActiveTo: '',
        ApprovedBy: ctx.user.FullName, ApprovedAt: nowStamp_(), UpdatedAt: nowStamp_()
      })
    };
  });
  writeAudit_(ctx, 'REGISTRATION_APPROVE', 'Employee', out.after.EmployeeID, { role: role, fullName: out.after.FullName });
  return { employee: employeeView_(out.after, false), message: 'อนุมัติบัญชี ' + out.after.FullName + ' แล้ว' };
}

function rejectRegistration_(ctx, p) {
  var note = cleanLine_(p.note, 200);
  var out = withLock_(function () {
    var e = requireTargetEmployee_(p.employeeId);
    if (e.Status !== EMP_STATUS.PENDING) throw appError_('บัญชีนี้ไม่ได้อยู่ในสถานะรออนุมัติ', 'VALIDATION');
    return {
      before: e,
      after: updateRecord_('Employees', e._row, {
        Status: EMP_STATUS.REJECTED, ApprovedBy: ctx.user.FullName, ApprovedAt: nowStamp_(), UpdatedAt: nowStamp_(),
        Note: note ? 'ไม่อนุมัติ: ' + note : 'ไม่อนุมัติ'
      })
    };
  });
  writeAudit_(ctx, 'REGISTRATION_REJECT', 'Employee', out.after.EmployeeID, { fullName: out.after.FullName, note: note });
  return { employee: employeeView_(out.after, false), message: 'ปฏิเสธการสมัครของ ' + out.after.FullName + ' แล้ว' };
}

/** ลบบัญชี — อนุญาตเฉพาะบัญชีที่ไม่มีประวัติการลงเวลา/ใบลา/คำร้อง (มีประวัติให้ปิดใช้งานแทน) */
function deleteEmployee_(ctx, p) {
  var snap = withLock_(function () {
    var e = requireTargetEmployee_(p.employeeId);
    assertNotSelf_(ctx, e, 'ลบ');
    if (e.Role === ROLES.ADMIN && e.Status === EMP_STATUS.ACTIVE) assertKeepsAnAdmin_(e.EmployeeID);
    var hasHistory = findRowNumbers_('AttendanceLogs', 'EmployeeID', e.EmployeeID).length ||
      findRowNumbers_('LeaveRequests', 'EmployeeID', e.EmployeeID).length ||
      findRowNumbers_('CorrectionRequests', 'EmployeeID', e.EmployeeID).length;
    if (hasHistory) {
      throw appError_('บัญชีนี้มีประวัติการลงเวลา/การลา จึงลบไม่ได้เพื่อรักษาความโปร่งใสของข้อมูล กรุณาใช้ "ปิดใช้งาน" แทน', 'HAS_HISTORY');
    }
    deleteRowNumber_('Employees', e._row);
    return e;
  });
  writeAudit_(ctx, 'EMPLOYEE_DELETE', 'Employee', snap.EmployeeID, snapshotEmployee_(snap));
  return { deleted: true, message: 'ลบบัญชี ' + snap.FullName + ' แล้ว' };
}

/** รีเซ็ตรหัสผ่าน: สุ่มรหัสผ่านชั่วคราว + บังคับเปลี่ยน + ออกจากระบบทุกอุปกรณ์ + ปลดล็อก */
function resetEmployeePassword_(ctx, p) {
  var temp = generateTempPassword_(12);
  var hash = hashPassword_(temp);
  var e = withLock_(function () {
    var t = requireTargetEmployee_(p.employeeId);
    assertNotSelf_(ctx, t, 'รีเซ็ตรหัสผ่าน (กรุณาใช้เมนูเปลี่ยนรหัสผ่าน) ของ');
    return updateRecord_('Employees', t._row, {
      PasswordHash: hash, MustChangePassword: true,
      SessionVersion: (Number(t.SessionVersion) || 0) + 1, UpdatedAt: nowStamp_(),
      ResetRequestedAt: '', ResetRequestNote: ''
    });
  });
  clearLoginFailures_(normalizeUsername_(e.Username));
  writeAudit_(ctx, 'PASSWORD_RESET_BY_ADMIN', 'Employee', e.EmployeeID, { fullName: e.FullName });
  return {
    tempPassword: temp,
    employee: employeeView_(e, false),
    message: 'รีเซ็ตรหัสผ่านแล้ว กรุณาแจ้งรหัสผ่านชั่วคราวแก่ ' + e.FullName + ' โดยตรง ผู้ใช้จะต้องเปลี่ยนรหัสผ่านเมื่อเข้าสู่ระบบ'
  };
}

/** ยกเลิกคำขอรีเซ็ตรหัสผ่าน (เช่น ไม่ใช่เจ้าของบัญชีเป็นผู้ขอ) */
function dismissResetRequest_(ctx, p) {
  var e = withLock_(function () {
    var t = requireTargetEmployee_(p.employeeId);
    return updateRecord_('Employees', t._row, { ResetRequestedAt: '', ResetRequestNote: '' });
  });
  writeAudit_(ctx, 'PASSWORD_RESET_REQUEST_DISMISS', 'Employee', e.EmployeeID, { fullName: e.FullName });
  return { message: 'ยกเลิกคำขอรีเซ็ตรหัสผ่านของ ' + e.FullName + ' แล้ว' };
}

function unlockEmployee_(ctx, p) {
  var e = requireTargetEmployee_(p.employeeId);
  clearLoginFailures_(normalizeUsername_(e.Username));
  writeAudit_(ctx, 'ACCOUNT_UNLOCK', 'Employee', e.EmployeeID, null);
  return { message: 'ปลดล็อกบัญชี ' + e.FullName + ' แล้ว' };
}

/* ========================================================================== */
/*  Settings                                                                  */
/* ========================================================================== */

var SETTING_RULES_ = {
  SCHOOL_LAT: { type: 'coord', min: -90, max: 90, label: 'ละติจูด' },
  SCHOOL_LNG: { type: 'coord', min: -180, max: 180, label: 'ลองจิจูด' },
  GEOFENCE_RADIUS_M: { type: 'int', min: 10, max: 5000, label: 'รัศมีที่อนุญาต' },
  MAX_GPS_ACCURACY_M: { type: 'int', min: 5, max: 500, label: 'ค่าความแม่นยำ GPS สูงสุด' },
  CHECKOUT_REQUIRES_GPS: { type: 'bool', label: 'ลงเวลาออกงานต้องตรวจ GPS' },
  WORK_START_TIME: { type: 'time', label: 'เวลาเริ่มปฏิบัติงาน' },
  LATE_AFTER_TIME: { type: 'time', label: 'เวลาที่ถือว่ามาสาย' },
  WORK_END_TIME: { type: 'time', label: 'เวลาเลิกงาน' },
  CHECKIN_EARLIEST_TIME: { type: 'time', label: 'เวลาเปิดให้ลงเวลาเข้า' },
  WORK_DAYS: { type: 'workdays', label: 'วันทำงานประจำสัปดาห์' },
  ALLOW_HOLIDAY_CHECKIN: { type: 'bool', label: 'อนุญาตลงเวลาวันหยุด' },
  STATS_START_DATE: { type: 'optdate', notFuture: true, label: 'วันที่เริ่มใช้ระบบจริง' },
  PUBLIC_APP_URL: { type: 'opturl', label: 'ลิงก์หน้าเว็บของโรงเรียน' },
  SESSION_TIMEOUT_MIN: { type: 'int', min: 5, max: 360, label: 'หมดเวลาการใช้งาน (นาที)' },
  MAX_LOGIN_ATTEMPTS: { type: 'int', min: 3, max: 20, label: 'จำนวนครั้งที่ใส่รหัสผิดได้' },
  LOCKOUT_MIN: { type: 'int', min: 1, max: 1440, label: 'ระยะเวลาล็อกบัญชี (นาที)' },
  REMEMBER_DEVICE_DAYS: { type: 'int', min: 0, max: 90, label: 'จดจำการเข้าสู่ระบบ (วัน)' },
  GPS_RETENTION_DAYS: { type: 'int', min: 30, max: 3650, label: 'ระยะเวลาเก็บพิกัด GPS (วัน)' },
  CORRECTION_MAX_DAYS: { type: 'int', min: 1, max: 365, label: 'ยื่นคำร้องย้อนหลังได้ (วัน)' },
  ALLOW_REGISTRATION: { type: 'bool', label: 'เปิดรับสมัครสมาชิก' },
  LEAVE_REQUIRES_APPROVAL: { type: 'bool', label: 'การลาที่บุคลากรบันทึกเองต้องรออนุมัติ' },
  EVAL_LEAVE_MAX_TIMES: { type: 'optint', min: 1, max: 99, label: 'เกณฑ์จำนวนครั้งที่ลา' },
  EVAL_LEAVE_MAX_DAYS: { type: 'optint', min: 1, max: 99, label: 'เกณฑ์จำนวนวันลา' },
  EVAL_LATE_MAX_TIMES: { type: 'optint', min: 1, max: 99, label: 'เกณฑ์จำนวนครั้งที่มาสาย' },
  DIRECTOR_NAME: { type: 'text', max: 80, label: 'ชื่อผู้อำนวยการ' },
  DIRECTOR_POSITION: { type: 'text', max: 100, label: 'ตำแหน่งผู้ลงนาม' },
  SCHOOL_AFFILIATION: { type: 'text', max: 100, label: 'สังกัด' },
  SETTINGS_CONFIRMED: { type: 'bool', label: 'ยืนยันการตั้งค่า' }
};

function getSettingsForAdmin_(ctx) {
  var s = getSettings_();
  var desc = {};
  DEFAULT_SETTINGS_.forEach(function (d) { desc[d[0]] = d[2]; });
  readAll_('Settings').forEach(function (r) { if (r.Key && r.Description) desc[r.Key] = r.Description; });
  var values = {};
  Object.keys(SETTING_RULES_).forEach(function (k) { values[k] = s.raw[k] === undefined ? '' : String(s.raw[k]); });
  return {
    values: values,
    descriptions: desc,
    schoolMaps: s.geofenceConfigured ? mapLinks_(s.schoolLat, s.schoolLng) : null,
    storage: driveStorageInfo_(),
    backup: backupInfo_(),
    serverTime: thaiDate_(todayStr_(), 'long') + ' ' + nowTimeStr_() + ' น.',
    timezone: APP.TZ
  };
}

function normalizeSetting_(key, value) {
  var rule = SETTING_RULES_[key];
  var v = cleanLine_(value, 100);
  switch (rule.type) {
    case 'coord':
      if (v === '') return '';
      var c = toNumber_(v);
      if (!isFinite(c) || c < rule.min || c > rule.max) throw appError_(rule.label + 'ไม่ถูกต้อง', 'VALIDATION', { field: key });
      return String(round_(c, 7));
    case 'int':
      var n = toNumber_(v);
      if (!isFinite(n) || Math.round(n) !== n || n < rule.min || n > rule.max) {
        throw appError_(rule.label + ' ต้องเป็นจำนวนเต็มระหว่าง ' + rule.min + '–' + rule.max, 'VALIDATION', { field: key });
      }
      return String(n);
    case 'time':
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw appError_(rule.label + ' ต้องอยู่ในรูปแบบ ชั่วโมง:นาที', 'VALIDATION', { field: key });
      return v;
    case 'workdays':
      var days = v.split(',').map(function (x) { return x.trim(); }).filter(function (x) { return x !== ''; });
      var uniq = [];
      days.forEach(function (d) {
        if (!/^[0-6]$/.test(d)) throw appError_('วันทำงานไม่ถูกต้อง', 'VALIDATION', { field: key });
        if (uniq.indexOf(d) < 0) uniq.push(d);
      });
      if (!uniq.length) throw appError_('กรุณาเลือกวันทำงานอย่างน้อย 1 วัน', 'VALIDATION', { field: key });
      return uniq.sort().join(',');
    case 'opturl': // เว้นว่าง = ไม่ใช้
      v = cleanLine_(value, 200);
      if (v === '') return '';
      if (!/^https:\/\/[^\s"'<>]{4,190}$/.test(v)) throw appError_(rule.label + 'ต้องขึ้นต้นด้วย https:// (เช่น https://ชื่อผู้ใช้.github.io/shcheck/app/)', 'VALIDATION', { field: key });
      return v;
    case 'optdate': // เว้นว่าง = ไม่ใช้
      if (v === '') return '';
      if (!isValidYmd_(v)) throw appError_(rule.label + 'ไม่ถูกต้อง (รูปแบบ ปี-เดือน-วัน)', 'VALIDATION', { field: key });
      if (rule.notFuture && v > todayStr_()) throw appError_(rule.label + 'ต้องไม่เกินวันนี้ — ตั้งค่าในวันแรกที่ใช้จริงหรือหลังจากนั้น (วันก่อนหน้าจะไม่ถูกนับย้อนหลังให้เอง)', 'VALIDATION', { field: key });
      return v;
    case 'optint': // เว้นว่าง = ไม่ใช้
      if (v === '') return '';
      var o = toNumber_(v);
      if (!isFinite(o) || Math.round(o) !== o || o < rule.min || o > rule.max) {
        throw appError_(rule.label + ' ต้องเป็นจำนวนเต็มระหว่าง ' + rule.min + '–' + rule.max + ' หรือเว้นว่างเพื่อไม่ใช้', 'VALIDATION', { field: key });
      }
      return String(o);
    case 'bool':
      return (value === true || String(value).toUpperCase() === 'TRUE') ? 'TRUE' : 'FALSE';
    case 'text':
      var t = cleanLine_(value, 200);
      if (t.length > rule.max) throw appError_(rule.label + 'ต้องไม่เกิน ' + rule.max + ' ตัวอักษร', 'VALIDATION', { field: key });
      return t;
    default:
      throw appError_('การตั้งค่าไม่ถูกต้อง', 'VALIDATION');
  }
}

/** ตรวจความสัมพันธ์ของค่าที่จะบันทึก (merged = ค่าทั้งหมดหลังแก้ไข) */
function validateSettingRelations_(merged) {
  if (merged.LATE_AFTER_TIME < merged.WORK_START_TIME) throw appError_('เวลาที่ถือว่ามาสายต้องไม่ก่อนเวลาเริ่มปฏิบัติงาน', 'VALIDATION', { field: 'LATE_AFTER_TIME' });
  if (merged.WORK_END_TIME <= merged.LATE_AFTER_TIME) throw appError_('เวลาเลิกงานต้องหลังเวลาที่ถือว่ามาสาย', 'VALIDATION', { field: 'WORK_END_TIME' });
  if (merged.CHECKIN_EARLIEST_TIME > merged.WORK_START_TIME) throw appError_('เวลาเปิดให้ลงเวลาเข้าต้องไม่หลังเวลาเริ่มปฏิบัติงาน', 'VALIDATION', { field: 'CHECKIN_EARLIEST_TIME' });
  if ((merged.SCHOOL_LAT === '') !== (merged.SCHOOL_LNG === '')) throw appError_('กรุณากรอกทั้งละติจูดและลองจิจูด', 'VALIDATION', { field: 'SCHOOL_LAT' });
  if (merged.SETTINGS_CONFIRMED === 'TRUE' && merged.SCHOOL_LAT === '') {
    throw appError_('กรุณาตั้งค่าพิกัดโรงเรียนก่อนยืนยันการตั้งค่า', 'VALIDATION', { field: 'SCHOOL_LAT' });
  }
}

/** เขียนค่าที่เปลี่ยนลงชีต Settings (เรียกภายใต้ Lock) → รายการที่เปลี่ยน */
function writeSettingValues_(next, current, actorName) {
  var changes = [];
  var byKey = {};
  readAll_('Settings').forEach(function (r) { byKey[r.Key] = r; });
  Object.keys(next).forEach(function (k) {
    var before = String(current[k] === undefined ? '' : current[k]);
    if (before === next[k]) return;
    changes.push({ key: k, label: SETTING_RULES_[k].label, from: before, to: next[k] });
    if (byKey[k]) {
      updateRecord_('Settings', byKey[k]._row, { Value: next[k], UpdatedAt: nowStamp_(), UpdatedBy: actorName });
    } else {
      var desc = '';
      DEFAULT_SETTINGS_.forEach(function (d) { if (d[0] === k) desc = d[2]; });
      appendRecord_('Settings', { Key: k, Value: next[k], Description: desc, UpdatedAt: nowStamp_(), UpdatedBy: actorName });
    }
  });
  return changes;
}

function saveSettings_(ctx, p) {
  var input = p.values || {};
  var current = getSettings_().raw;
  var next = {};
  Object.keys(input).forEach(function (k) {
    if (!SETTING_RULES_[k]) return;
    next[k] = normalizeSetting_(k, input[k]);
  });
  var merged = {};
  Object.keys(SETTING_RULES_).forEach(function (k) { merged[k] = k in next ? next[k] : String(current[k] === undefined ? '' : current[k]); });
  validateSettingRelations_(merged);
  var changes = withLock_(function () { return writeSettingValues_(next, current, ctx.user.FullName); });
  if (changes.length) writeAudit_(ctx, 'SETTINGS_UPDATE', 'Settings', '', { changes: changes });
  resetMemo_();
  return { changes: changes.length, message: changes.length ? 'บันทึกการตั้งค่าแล้ว (' + changes.length + ' รายการ)' : 'ไม่มีการเปลี่ยนแปลง' };
}

/* ========================================================================== */
/*  Work calendar                                                             */
/* ========================================================================== */

/** วันหยุดราชการที่มีวันที่คงที่ทุกปี */
var FIXED_HOLIDAYS_ = [
  ['01-01', 'วันขึ้นปีใหม่'],
  ['04-06', 'วันจักรี'],
  ['04-13', 'วันสงกรานต์'],
  ['04-14', 'วันสงกรานต์'],
  ['04-15', 'วันสงกรานต์'],
  ['05-04', 'วันฉัตรมงคล'],
  ['06-03', 'วันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี'],
  ['07-28', 'วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว'],
  ['08-12', 'วันแม่แห่งชาติ'],
  ['10-13', 'วันนวมินทรมหาราช'],
  ['10-23', 'วันปิยมหาราช'],
  ['12-05', 'วันชาติ และวันพ่อแห่งชาติ'],
  ['12-10', 'วันรัฐธรรมนูญ'],
  ['12-31', 'วันสิ้นปี']
];

/**
 * วันหยุดราชการไทยรายปีที่ครบทุกวัน (รวมวันหยุดทางพุทธศาสนา วันหยุดพิเศษ และวันหยุดชดเชย)
 * วันหยุดทางพุทธศาสนาเปลี่ยนตามปฏิทินจันทรคติทุกปี จึงบันทึกเป็นรายปีจากประกาศ/ปฏิทินวันหยุดราชการที่เผยแพร่
 * ปีที่ไม่มีในรายการ ระบบใช้วันที่คงที่ + คำนวณวันหยุดชดเชยอัตโนมัติ และให้ผู้ดูแลเพิ่มวันหยุดทางพุทธศาสนาเอง
 */
var THAI_HOLIDAY_DATA_ = {
  2026: {
    note: 'วันหยุดราชการ พ.ศ. 2569 ตามปฏิทินวันหยุดราชการที่เผยแพร่ (รวมวันหยุดพิเศษ 2 ม.ค. ตามมติ ครม.)',
    days: [
      ['01-01', 'วันขึ้นปีใหม่'], ['01-02', 'วันหยุดพิเศษ (ต่อเนื่องวันขึ้นปีใหม่)'], ['03-03', 'วันมาฆบูชา'],
      ['04-06', 'วันจักรี'], ['04-13', 'วันสงกรานต์'], ['04-14', 'วันสงกรานต์'], ['04-15', 'วันสงกรานต์'],
      ['05-04', 'วันฉัตรมงคล'], ['05-31', 'วันวิสาขบูชา'], ['06-01', 'วันหยุดชดเชยวันวิสาขบูชา'],
      ['06-03', 'วันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี'],
      ['07-28', 'วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว'], ['07-29', 'วันอาสาฬหบูชา'], ['07-30', 'วันเข้าพรรษา'],
      ['08-12', 'วันแม่แห่งชาติ'], ['10-13', 'วันนวมินทรมหาราช'], ['10-23', 'วันปิยมหาราช'],
      ['12-05', 'วันชาติ และวันพ่อแห่งชาติ'], ['12-07', 'วันหยุดชดเชยวันชาติและวันพ่อแห่งชาติ'],
      ['12-10', 'วันรัฐธรรมนูญ'], ['12-31', 'วันสิ้นปี']
    ]
  },
  2027: {
    note: 'วันหยุดราชการ พ.ศ. 2570 (ร่าง) ตามปฏิทินวันหยุดที่เผยแพร่ — ยังรอมติ ครม. กรุณาตรวจสอบอีกครั้งเมื่อประกาศ',
    days: [
      ['01-01', 'วันขึ้นปีใหม่'], ['02-21', 'วันมาฆบูชา'], ['02-22', 'วันหยุดชดเชยวันมาฆบูชา'],
      ['04-06', 'วันจักรี'], ['04-13', 'วันสงกรานต์'], ['04-14', 'วันสงกรานต์'], ['04-15', 'วันสงกรานต์'],
      ['05-04', 'วันฉัตรมงคล'], ['05-20', 'วันวิสาขบูชา'], ['06-03', 'วันเฉลิมพระชนมพรรษาสมเด็จพระนางเจ้าฯ พระบรมราชินี'],
      ['07-18', 'วันอาสาฬหบูชา'], ['07-19', 'วันเข้าพรรษา'], ['07-20', 'วันหยุดชดเชยวันอาสาฬหบูชา'],
      ['07-28', 'วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว'], ['08-12', 'วันแม่แห่งชาติ'],
      ['10-13', 'วันนวมินทรมหาราช'], ['10-23', 'วันปิยมหาราช'], ['10-25', 'วันหยุดชดเชยวันปิยมหาราช'],
      ['12-05', 'วันชาติ และวันพ่อแห่งชาติ'], ['12-06', 'วันหยุดชดเชยวันชาติและวันพ่อแห่งชาติ'],
      ['12-10', 'วันรัฐธรรมนูญ'], ['12-31', 'วันสิ้นปี']
    ]
  }
};

/**
 * เตือนเมื่อปีปัจจุบัน (หรือปีหน้า ตั้งแต่เดือนตุลาคม) ไม่มีข้อมูลวันหยุดทางพุทธศาสนาในตัวระบบ
 * และผู้ดูแลยังไม่ได้เพิ่มเองในปฏิทิน — ถ้าไม่เพิ่ม วันดังกล่าวจะถูกนับเป็นวันทำงาน (ครูถูกนับว่าขาดงาน)
 */
function calendarHasBuddhistHolidays_(cal, yy) {
  return cal.some(function (c) { return +String(c.Date).substr(0, 4) === yy && /มาฆบูชา|วิสาขบูชา|อาสาฬหบูชา|เข้าพรรษา/.test(String(c.Title)); });
}

function holidayDataWarnings_(today) {
  var y = +today.substr(0, 4), m = +today.substr(5, 2);
  var years = m >= 10 ? [y, y + 1] : [y];
  var cal = null, out = [];
  years.forEach(function (yy) {
    if (THAI_HOLIDAY_DATA_[yy]) return;
    if (!cal) {
      var map = getCalendarMap_(); // ปฏิทินจากแคช
      cal = Object.keys(map).map(function (d) { return { Date: d, Title: map[d].title }; });
    }
    if (!calendarHasBuddhistHolidays_(cal, yy)) {
      out.push('ปฏิทินวันหยุดปี พ.ศ. ' + (yy + 543) + ' ยังไม่มีวันหยุดทางพุทธศาสนา (มาฆบูชา วิสาขบูชา อาสาฬหบูชา เข้าพรรษา) ซึ่งเปลี่ยนวันทุกปี — ' +
        'กรุณาเพิ่มในเมนูปฏิทินวันหยุดตามประกาศวันหยุดราชการ มิฉะนั้นวันดังกล่าวครูจะถูกนับว่าขาดงาน');
    }
  });
  return out;
}

/** รายการวันหยุดราชการไทยของปี y → {complete, note, days: [{date, title}]} */
function thaiHolidaysForYear_(y) {
  var data = THAI_HOLIDAY_DATA_[y];
  if (data) {
    return { complete: true, note: data.note, days: data.days.map(function (d) { return { date: y + '-' + d[0], title: d[1] }; }) };
  }
  var days = FIXED_HOLIDAYS_.map(function (h) { return { date: y + '-' + h[0], title: h[1] }; });
  var taken = {};
  days.forEach(function (h) { taken[h.date] = true; });
  var subs = [];
  days.forEach(function (h) {
    var dow = dayOfWeek_(h.date);
    if (dow !== 0 && dow !== 6) return;
    // ตรงกับวันเสาร์/อาทิตย์ → หยุดชดเชยวันทำการถัดไปที่ยังไม่เป็นวันหยุด
    var d = h.date;
    do { d = addDays_(d, 1); } while (dayOfWeek_(d) === 0 || dayOfWeek_(d) === 6 || taken[d]);
    taken[d] = true;
    subs.push({ date: d, title: 'วันหยุดชดเชย' + h.title });
  });
  return {
    complete: false,
    note: 'ปี พ.ศ. ' + (y + 543) + ': เพิ่มวันหยุดที่มีวันที่คงที่และวันหยุดชดเชยที่คำนวณอัตโนมัติ — วันหยุดทางพุทธศาสนา (มาฆบูชา วิสาขบูชา อาสาฬหบูชา เข้าพรรษา) และวันหยุดพิเศษตามมติ ครม. กรุณาเพิ่มเองตามประกาศ',
    days: days.concat(subs).sort(function (a, b) { return a.date < b.date ? -1 : 1; })
  };
}

/**
 * เพิ่มวันหยุดราชการไทยลงปฏิทินอัตโนมัติ (เรียกตอนติดตั้ง/อัปเดตเวอร์ชัน/งานรายคืน ภายใต้ Lock)
 * จดจำวันที่เคยเพิ่มให้แล้วใน Script Properties → ถ้าผู้ดูแลลบวันใดออก ระบบจะไม่เพิ่มกลับมาเอง
 */
function seedThaiHolidays_(years) {
  var props = PropertiesService.getScriptProperties();
  var existing = {};
  readAll_('WorkCalendar').forEach(function (r) { if (r.Type !== CAL_OFFSITE) existing[r.Date] = true; });
  var add = [];
  years.forEach(function (y) {
    var key = 'HOLIDAYS_OFFERED_' + y;
    var offered = [];
    try { offered = JSON.parse(props.getProperty(key) || '[]'); } catch (e) { offered = []; }
    var changed = false;
    thaiHolidaysForYear_(y).days.forEach(function (h) {
      if (offered.indexOf(h.date) >= 0) return;
      offered.push(h.date); changed = true;
      if (existing[h.date]) return;
      existing[h.date] = true;
      add.push({ Date: h.date, Type: 'OFFICIAL_HOLIDAY', Title: h.title, CreatedBy: 'ระบบ (วันหยุดราชการไทย)', CreatedAt: nowStamp_() });
    });
    if (changed) props.setProperty(key, JSON.stringify(offered));
  });
  if (add.length) appendRecords_('WorkCalendar', add);
  return add.length;
}

/** "1 เม.ย. – 16 พ.ค. 2570" (ข้ามปี: "28 ธ.ค. 2569 – 3 ม.ค. 2570") — รูปแบบเดียวกับรายการวันเดียว */
function calendarRangeLabel_(a, b) {
  var p = parseYmd_(a), q = parseYmd_(b);
  return p.d + ' ' + THAI_MONTHS_SHORT[p.m - 1] + (p.y !== q.y ? ' ' + (p.y + 543) : '') + ' – ' + q.d + ' ' + THAI_MONTHS_SHORT[q.m - 1] + ' ' + (q.y + 543);
}

/** 'yyyy-MM-dd' → '1 ม.ค. 2569 (พฤ.)' */
function calendarDateLabel_(ymd) {
  var p = parseYmd_(ymd);
  if (!p) return String(ymd || '');
  return p.d + ' ' + THAI_MONTHS_SHORT[p.m - 1] + ' ' + (p.y + 543) + ' (' + THAI_DAYS_SHORT[dayOfWeek_(ymd)] + ')';
}

function calendarView_(r) {
  return {
    date: r.Date, dateLabel: calendarDateLabel_(r.Date), type: r.Type, typeLabel: CALENDAR_TYPES[r.Type] || r.Type,
    title: r.Title, createdBy: r.CreatedBy, weekend: dayOfWeek_(r.Date) === 0 || dayOfWeek_(r.Date) === 6
  };
}

function listCalendar_(ctx, p) {
  var y = parseInt(p.year, 10);
  if (!isFinite(y) || y < 2000 || y > 2200) y = +todayStr_().substr(0, 4);
  var s = getSettings_();
  var info = thaiHolidaysForYear_(y);
  var entries = readAll_('WorkCalendar').filter(function (r) { return String(r.Date).substr(0, 4) === String(y); })
    .sort(function (a, b) { return a.Date < b.Date ? -1 : 1; }).map(calendarView_);
  return {
    year: y, entries: entries, groups: calendarGroups_(entries),
    workDays: s.workDays, workDayNames: s.workDays.map(function (d) { return THAI_DAYS[d]; }),
    holidayDataComplete: info.complete, holidayNote: info.note,
    canEdit: ctx.user.Role === ROLES.ADMIN, // วันหยุด/วันทำงานพิเศษ
    canEditOffsite: ctx.user.Role === ROLES.ADMIN || ctx.user.Role === ROLES.EXECUTIVE // กิจกรรมนอกโรงเรียน
  };
}

/** ผู้บริหารเพิ่ม/แก้ไข/ลบได้เฉพาะกิจกรรมนอกโรงเรียน (ตรวจก่อนตรวจข้อมูลอื่น) — วันหยุด/วันทำงานพิเศษเป็นของผู้ดูแลระบบ */
function assertCalendarTypesAllowed_(ctx, types) {
  if (ctx.user.Role === ROLES.ADMIN) return;
  types.forEach(function (t) {
    if (String(t || '') !== CAL_OFFSITE) {
      throw appError_('ผู้บริหารเพิ่ม/แก้ไข/ลบได้เฉพาะ “กิจกรรมนอกโรงเรียน” — วันหยุดและวันทำงานพิเศษ ผู้ดูแลระบบเป็นผู้จัดการ', 'FORBIDDEN');
    }
  });
}

/**
 * ตรวจช่วงวันที่ของปฏิทิน · prefix 'old' = ช่วงเดิมที่จะแก้ไข/ลบ (oldStartDate/oldEndDate/oldType/oldTitle)
 * existing = ช่วงที่มีอยู่แล้ว (ยาวได้ถึง 400 วัน เพราะอาจรวมจากการเพิ่มหลายครั้ง)
 */
function calendarInput_(p, prefix, existing) {
  var f = function (n) { return prefix ? prefix + n.charAt(0).toUpperCase() + n.substr(1) : n; };
  var start = String(p[f('startDate')] || ''), end = String(p[f('endDate')] || p[f('startDate')] || '');
  if (!isValidYmd_(start) || !isValidYmd_(end)) throw appError_('กรุณาเลือกวันที่ให้ถูกต้อง', 'VALIDATION');
  if (end < start) throw appError_('วันที่สิ้นสุดต้องไม่ก่อนวันที่เริ่มต้น', 'VALIDATION');
  if (daysBetween_(start, end) > (existing ? 400 : 120)) throw appError_('เพิ่มได้ครั้งละไม่เกิน 120 วัน', 'VALIDATION');
  var type = String(p[f('type')] || '');
  if (!CALENDAR_TYPES[type]) throw appError_('กรุณาเลือกประเภทวัน', 'VALIDATION');
  var title = existing ? String(p[f('title')] || '') : cleanLine_(p[f('title')], 150);
  if (title.length < (existing ? 1 : 2)) throw appError_('กรุณาระบุชื่อวันหยุด/รายละเอียด', 'VALIDATION');
  return { start: start, end: end, type: type, title: title };
}

/**
 * เพิ่ม/ปรับช่วงวันที่ (เรียกภายใต้ withLock_) — ช่วงหลายวันไม่ทับวันหยุดราชการเดิมในช่วงนั้น
 * กิจกรรมนอกโรงเรียนเป็นแถวแยก (ซ้อน) → เทียบ/แทนที่เฉพาะแถวกิจกรรมด้วยกัน ไม่แตะวันหยุด/วันทำงานของวันนั้น
 */
function calendarAddCore_(v, ctx) {
  var rows = readAll_('WorkCalendar');
  var byDate = {}, offsite = v.type === CAL_OFFSITE;
  rows.forEach(function (r) { if ((r.Type === CAL_OFFSITE) === offsite) byDate[r.Date] = r; });
  var added = [], updated = 0, kept = 0;
  dateList_(v.start, v.end).forEach(function (d) {
    if (byDate[d] && v.start !== v.end && byDate[d].Type === 'OFFICIAL_HOLIDAY' && v.type !== 'SPECIAL_WORKDAY') { kept++; return; }
    if (byDate[d]) {
      updateRecord_('WorkCalendar', byDate[d]._row, { Type: v.type, Title: v.title, CreatedBy: ctx.user.FullName, CreatedAt: nowStamp_() });
      updated++;
    } else {
      added.push({ Date: d, Type: v.type, Title: v.title, CreatedBy: ctx.user.FullName, CreatedAt: nowStamp_() });
    }
  });
  appendRecords_('WorkCalendar', added);
  return { added: added.length, updated: updated, kept: kept };
}

/** ลบทุกวันในช่วงที่มีชื่อ/ประเภทตรงกัน (วันหยุดอื่นในช่วงคงไว้) — เขียนตารางใหม่ครั้งเดียว · เรียกภายใต้ withLock_ */
function calendarRemoveCore_(old) {
  var rows = readAll_('WorkCalendar');
  var keep = rows.filter(function (r) { return !(r.Date >= old.start && r.Date <= old.end && r.Type === old.type && r.Title === old.title); });
  var n = rows.length - keep.length;
  if (n) rewriteRecords_('WorkCalendar', keep, lastRowOf_(rows));
  return n;
}

function calendarRangeText_(v) { return v.start + (v.end !== v.start ? '..' + v.end : ''); }

function addCalendarEntries_(ctx, p) {
  assertCalendarTypesAllowed_(ctx, [p.type]);
  var v = calendarInput_(p, '');
  var res = withLock_(function () { return calendarAddCore_(v, ctx); });
  writeAudit_(ctx, 'CALENDAR_ADD', 'WorkCalendar', calendarRangeText_(v), { type: v.type, title: v.title, added: res.added, updated: res.updated, kept: res.kept });
  return {
    added: res.added, updated: res.updated, kept: res.kept,
    message: v.type === CAL_OFFSITE
      ? 'บันทึกกิจกรรมนอกโรงเรียน “' + v.title + '” แล้ว (' + (res.added + res.updated) + ' วัน) — วันดังกล่าวครูลงเวลาได้ทุกที่'
      : 'บันทึกปฏิทินแล้ว (เพิ่ม ' + res.added + ' วัน, ปรับปรุง ' + res.updated + ' วัน' + (res.kept ? ', คงวันหยุดราชการเดิม ' + res.kept + ' วัน' : '') + ')'
  };
}

/** ลบทั้งช่วง (เช่น ปิดภาคเรียน 46 วัน) ในครั้งเดียว */
function removeCalendarRange_(ctx, p) {
  assertCalendarTypesAllowed_(ctx, [p.type]);
  var old = calendarInput_(p, '', true);
  var n = withLock_(function () { return calendarRemoveCore_(old); });
  if (!n) throw appError_('ไม่พบรายการ อาจถูกลบไปแล้ว', 'NOT_FOUND');
  writeAudit_(ctx, 'CALENDAR_REMOVE', 'WorkCalendar', calendarRangeText_(old), { type: old.type, title: old.title, removed: n });
  return { removed: n, message: 'ลบ “' + old.title + '” แล้ว (' + n + ' วัน)' };
}

/** แก้ไขทั้งช่วง: ลบช่วงเดิมแล้วบันทึกช่วงใหม่ในคิวเดียวกัน (วันที่/ชื่อ/ประเภทเปลี่ยนได้) */
function updateCalendarRange_(ctx, p) {
  assertCalendarTypesAllowed_(ctx, [p.oldType, p.type]);
  var old = calendarInput_(p, 'old', true), v = calendarInput_(p, '');
  var res = withLock_(function () {
    var removed = calendarRemoveCore_(old);
    if (!removed) throw appError_('ไม่พบรายการเดิม อาจถูกแก้ไขไปแล้ว กรุณาโหลดใหม่', 'NOT_FOUND');
    var r = calendarAddCore_(v, ctx);
    r.removed = removed;
    return r;
  });
  writeAudit_(ctx, 'CALENDAR_UPDATE', 'WorkCalendar', calendarRangeText_(v), { from: { range: calendarRangeText_(old), type: old.type, title: old.title }, type: v.type, title: v.title, removed: res.removed, added: res.added, updated: res.updated, kept: res.kept });
  return {
    removed: res.removed, added: res.added, updated: res.updated, kept: res.kept,
    message: 'บันทึกปฏิทินแล้ว (แก้ไข “' + old.title + '” → ' + (res.added + res.updated) + ' วัน' + (res.kept ? ', คงวันหยุดราชการเดิม ' + res.kept + ' วัน' : '') + ')'
  };
}

/** รวมวันที่ติดกันที่ชื่อ/ประเภทเดียวกันเป็นช่วงเดียว (วันหยุดอื่นที่คั่นอยู่ในช่วง เช่น วันจักรีกลางปิดภาคเรียน ไม่ทำให้ขาดตอน) */
function calendarGroups_(entries) {
  var has = { main: {}, offsite: {} }; // กิจกรรมนอกโรงเรียนเป็นชั้นแยก: ไม่เชื่อมช่วงวันหยุด และวันหยุดไม่เชื่อมช่วงกิจกรรม
  var layer = function (type) { return type === CAL_OFFSITE ? 'offsite' : 'main'; };
  entries.forEach(function (e) { has[layer(e.type)][e.date] = true; });
  function bridged(a, b, type) {
    var h = has[layer(type)];
    for (var d = addDays_(a, 1); d < b; d = addDays_(d, 1)) if (!h[d]) return false;
    return true;
  }
  var open = {}, groups = [];
  entries.forEach(function (e) { // เรียงตามวันที่แล้ว
    var key = e.type + '|' + e.title, g = open[key];
    if (g && bridged(g.end, e.date, e.type)) { g.end = e.date; g.days++; return; }
    g = { start: e.date, end: e.date, type: e.type, typeLabel: e.typeLabel, title: e.title, days: 1, weekend: e.weekend };
    open[key] = g; groups.push(g);
  });
  groups.forEach(function (g) {
    g.label = g.start === g.end ? calendarDateLabel_(g.start) : calendarRangeLabel_(g.start, g.end);
    if (g.days > 1) g.weekend = false;
  });
  return groups.sort(function (a, b) { return a.start < b.start ? -1 : (a.start > b.start ? 1 : 0); });
}

function removeCalendarEntry_(ctx, p) {
  var date = String(p.date || '');
  if (!isValidYmd_(date)) throw appError_('วันที่ไม่ถูกต้อง', 'VALIDATION');
  var type = String(p.type || '');
  var removed = withLock_(function () {
    var rows = readAll_('WorkCalendar').filter(function (x) { return x.Date === date; });
    var r = rows.filter(function (x) { return type ? x.Type === type : x.Type !== CAL_OFFSITE; })[0] || (type ? null : rows[0]);
    if (!r) throw appError_('ไม่พบรายการ', 'NOT_FOUND');
    deleteRowNumber_('WorkCalendar', r._row);
    return r;
  });
  writeAudit_(ctx, 'CALENDAR_REMOVE', 'WorkCalendar', date, { type: removed.Type, title: removed.Title });
  return { message: 'ลบรายการวันที่ ' + thaiDate_(date) + ' แล้ว' };
}

/** ปุ่ม "เพิ่มวันหยุดราชการไทย" ของปีที่เลือก (เพิ่มเฉพาะวันที่ยังไม่มีในปฏิทิน) */
function addFixedHolidays_(ctx, p) {
  var y = parseInt(p.year, 10);
  if (!isFinite(y) || y < 2000 || y > 2200) throw appError_('ปีไม่ถูกต้อง', 'VALIDATION');
  var info = thaiHolidaysForYear_(y);
  var res = withLock_(function () {
    var existing = {};
    readAll_('WorkCalendar').forEach(function (r) { if (r.Type !== CAL_OFFSITE) existing[r.Date] = true; });
    var add = [];
    info.days.forEach(function (h) {
      if (!existing[h.date]) add.push({ Date: h.date, Type: 'OFFICIAL_HOLIDAY', Title: h.title, CreatedBy: ctx.user.FullName, CreatedAt: nowStamp_() });
    });
    appendRecords_('WorkCalendar', add);
    var key = 'HOLIDAYS_OFFERED_' + y;
    var offered = [];
    try { offered = JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '[]'); } catch (e) { offered = []; }
    info.days.forEach(function (h) { if (offered.indexOf(h.date) < 0) offered.push(h.date); });
    PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(offered));
    return add.length;
  });
  writeAudit_(ctx, 'CALENDAR_ADD_FIXED', 'WorkCalendar', String(y), { added: res, complete: info.complete });
  return {
    added: res, complete: info.complete,
    message: 'เพิ่มวันหยุดราชการไทยปี พ.ศ. ' + (y + 543) + ' จำนวน ' + res + ' วัน' +
      (res ? '' : ' (มีครบแล้ว)') + ' — ' + info.note
  };
}

/* ========================================================================== */
/*  Audit log                                                                 */
/* ========================================================================== */

function listAuditLogs_(ctx, p) {
  var q = cleanLine_(p.q, 60).toLowerCase();
  var action = cleanLine_(p.action, 40);
  var limit = Math.min(500, Math.max(20, parseInt(p.limit, 10) || 200));
  var rows = readTail_('AuditLogs', 3000).reverse();
  var out = [];
  for (var i = 0; i < rows.length && out.length < limit; i++) {
    var r = rows[i];
    if (action && r.Action !== action) continue;
    if (q && (r.ActorName + ' ' + r.Action + ' ' + r.TargetID + ' ' + r.Details).toLowerCase().indexOf(q) < 0) continue;
    out.push({
      logId: r.LogID, time: thaiStamp_(r.Timestamp), timestamp: r.Timestamp, actor: r.ActorName, role: r.ActorRole,
      action: r.Action, targetType: r.TargetType, targetId: r.TargetID, details: r.Details
    });
  }
  return out;
}

/* ========================================================================== */
/*  Maintenance: สร้าง DailySummary ใหม่จาก AttendanceLogs                     */
/* ========================================================================== */

/**
 * คำนวณตารางสรุปรายวันของเดือนที่เลือกใหม่ จากรายการลงเวลาที่ยังใช้งาน (IsActive)
 * ใช้เมื่อมีการแก้ไขข้อมูลในชีตโดยตรง หรือเปลี่ยนเวลาทำงาน/ปฏิทินย้อนหลัง
 * (AttendanceLogs ไม่ถูกแก้ไข — DailySummary เป็นข้อมูลที่คำนวณได้ใหม่เสมอ)
 */
function rebuildDailySummary_(ctx, p) {
  var ym = parseYearMonth_(p);
  var from = monthStart_(ym.y, ym.m), to = monthEnd_(ym.y, ym.m);
  var s = getSettings_(), cal = getCalendarMap_();
  var count = withLock_(function () {
    var groups = {};
    readAll_('AttendanceLogs').forEach(function (g) {
      if (!g.IsActive || g.Date < from || g.Date > to) return;
      var k = summaryKey_(g.Date, g.EmployeeID);
      var grp = groups[k] || (groups[k] = { date: g.Date, empId: g.EmployeeID, staffCode: g.StaffCode, fullName: g.FullName, IN: null, OUT: null, corrected: false });
      var cur = grp[g.Type];
      if (!cur || g.Timestamp > cur.Timestamp) grp[g.Type] = g;
      if (g.Source === 'CORRECTION') grp.corrected = true;
    });
    var recs = Object.keys(groups).map(function (k) {
      var grp = groups[k];
      var info = getDayInfo_(grp.date, s, cal);
      var rec = {
        Key: k, Date: grp.date, EmployeeID: grp.empId, StaffCode: grp.staffCode, FullName: grp.fullName,
        CheckInTime: grp.IN ? grp.IN.Time : '', CheckOutTime: grp.OUT ? grp.OUT.Time : '',
        CheckInLogID: grp.IN ? grp.IN.AttendanceID : '', CheckOutLogID: grp.OUT ? grp.OUT.AttendanceID : '',
        InDistanceM: grp.IN ? grp.IN.DistanceM : null, OutDistanceM: grp.OUT ? grp.OUT.DistanceM : null,
        IsLate: false, LateMinutes: 0, EarlyLeave: false, WorkMinutes: null,
        DayType: info.isWorkday ? 'WORKDAY' : 'HOLIDAY', Corrected: grp.corrected, UpdatedAt: nowStamp_()
      };
      if (grp.IN) { var a = computeLogStatus_('IN', grp.IN.Time, info, s); rec.IsLate = a.isLate; rec.LateMinutes = a.lateMinutes; }
      if (grp.OUT) rec.EarlyLeave = computeLogStatus_('OUT', grp.OUT.Time, info, s).early;
      if (rec.CheckInTime && rec.CheckOutTime) rec.WorkMinutes = Math.max(0, Math.round(timeToMin_(rec.CheckOutTime) - timeToMin_(rec.CheckInTime)));
      return rec;
    });
    var keep = readAll_('DailySummary').filter(function (r) { return r.Date < from || r.Date > to; });
    var t = getTable_('DailySummary');
    var all = keep.map(function (r) { var c = {}; for (var x in r) if (x !== '_row') c[x] = r[x]; return c; }).concat(recs)
      .sort(function (a, b) { return a.Date === b.Date ? (a.StaffCode < b.StaffCode ? -1 : 1) : (a.Date < b.Date ? -1 : 1); });
    var last = t.sheet.getLastRow();
    if (last >= 2) t.sheet.getRange(2, 1, last - 1, t.width).clearContent();
    if (all.length) {
      ensureRows_(t.sheet, all.length + 1);
      t.sheet.getRange(2, 1, all.length, t.width).setValues(all.map(function (r) { return recordToRow_(t, r, null); }));
    }
    markDirty_('DailySummary');
    return recs.length;
  });
  writeAudit_(ctx, 'SUMMARY_REBUILD', 'DailySummary', from.substr(0, 7), { rows: count });
  return { message: 'คำนวณสรุปรายวันเดือน' + thaiMonthYear_(ym.y, ym.m) + ' ใหม่แล้ว (' + count + ' รายการ)' };
}
