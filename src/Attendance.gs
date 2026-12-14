/**
 * ============================================================================
 *  Attendance.gs — ลงเวลาเข้า/ออกงานด้วย GPS, Geofencing และ Dashboard บุคลากร
 * ============================================================================
 *  หลักการ:
 *   - ใช้เวลาจาก Server (Asia/Bangkok) เท่านั้น ไม่เชื่อเวลาจากโทรศัพท์
 *   - Browser ส่งมาเฉพาะ latitude, longitude, accuracy → Server คำนวณระยะทาง
 *     ด้วยสูตร Haversine และตัดสินผลเอง
 *   - ใช้ LockService + ตรวจรายการซ้ำใน DailySummary → 1 วัน เข้า 1 ครั้ง ออก 1 ครั้ง
 *   - ใช้ GPS เฉพาะตอนกดลงเวลา/ตรวจสอบตำแหน่งเท่านั้น (ไม่มีการติดตามตำแหน่ง)
 *  ข้อจำกัด: การตรวจ GPS ผ่านเว็บไม่สามารถป้องกันแอปปลอมพิกัด (Fake GPS) ได้ทั้งหมด
 * ============================================================================
 */

var EARTH_RADIUS_M_ = 6371008.8;

/** ระยะทางระหว่างสองพิกัด (เมตร) ด้วยสูตร Haversine */
function haversineM_(lat1, lon1, lat2, lon2) {
  var toRad = Math.PI / 180;
  var dLat = (lat2 - lat1) * toRad;
  var dLon = (lon2 - lon1) * toRad;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * EARTH_RADIUS_M_ * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** ตรวจสอบรูปแบบพิกัดที่ส่งมาจาก Browser */
function parseLocationInput_(p) {
  var lat = toNumber_(p && p.lat), lng = toNumber_(p && p.lng), acc = toNumber_(p && p.accuracy);
  if (!isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw appError_('ไม่ได้รับข้อมูลตำแหน่ง GPS ที่ถูกต้อง กรุณาลองใหม่อีกครั้ง', 'GPS_INVALID');
  }
  if (!isFinite(acc) || acc <= 0 || acc > 100000) {
    throw appError_('ไม่ได้รับค่าความแม่นยำของ GPS กรุณาเปิดตำแหน่งแบบแม่นยำสูงแล้วลองใหม่', 'GPS_INVALID');
  }
  return { lat: lat, lng: lng, accuracy: acc };
}

/** ประเมินตำแหน่งเทียบกับพื้นที่โรงเรียน */
function evaluateLocation_(loc, s) {
  if (!s.geofenceConfigured) {
    throw appError_('ผู้ดูแลระบบยังไม่ได้ตั้งค่าพิกัดโรงเรียน จึงยังไม่สามารถลงเวลาได้', 'GEOFENCE_NOT_SET');
  }
  var distance = haversineM_(s.schoolLat, s.schoolLng, loc.lat, loc.lng);
  var inZone = distance <= s.radiusM;
  var accuracyOk = loc.accuracy <= s.maxAccuracyM;
  var result = {
    distanceM: Math.round(distance),
    accuracyM: Math.round(loc.accuracy),
    radiusM: s.radiusM,
    maxAccuracyM: s.maxAccuracyM,
    inZone: inZone,
    accuracyOk: accuracyOk,
    ok: inZone && accuracyOk,
    maps: mapLinks_(loc.lat, loc.lng),
    schoolMaps: mapLinks_(s.schoolLat, s.schoolLng)
  };
  if (!accuracyOk) {
    result.message = 'สัญญาณ GPS ยังไม่แม่นยำพอ (คลาดเคลื่อน ±' + result.accuracyM + ' ม. เกณฑ์ไม่เกิน ' +
      s.maxAccuracyM + ' ม.) กรุณาเปิดตำแหน่งแบบแม่นยำสูง ออกไปบริเวณที่โล่ง รอสักครู่แล้วลองใหม่';
  } else if (!inZone) {
    result.message = 'ท่านอยู่นอกพื้นที่โรงเรียน (ห่าง ' + formatDistance_(result.distanceM) +
      ' เกินรัศมีที่กำหนด ' + s.radiusM + ' ม.)';
  } else {
    result.message = 'อยู่ในพื้นที่โรงเรียน (ห่างจากจุดศูนย์กลาง ' + formatDistance_(result.distanceM) + ')';
  }
  return result;
}

function formatDistance_(m) {
  return m >= 1000 ? round_(m / 1000, 2) + ' กม.' : Math.round(m) + ' ม.';
}

/**
 * วันกิจกรรมนอกโรงเรียน: ลงเวลาได้ทุกที่ — บันทึกพิกัดและระยะห่างจากโรงเรียนไว้เป็นหลักฐาน แต่ไม่ตรวจรัศมี/ความแม่นยำ
 * (ยังไม่ได้ตั้งพิกัดโรงเรียนก็ลงเวลาได้ ระยะทางเป็นค่าว่าง)
 */
function offsiteLocation_(loc, s, title) {
  var r = s.geofenceConfigured ? evaluateLocation_(loc, s) : {
    distanceM: null, accuracyM: Math.round(loc.accuracy), radiusM: s.radiusM, maxAccuracyM: s.maxAccuracyM,
    inZone: null, accuracyOk: true, maps: mapLinks_(loc.lat, loc.lng), schoolMaps: null
  };
  r.ok = true;
  r.offsite = title;
  r.message = 'วันนี้มีกิจกรรมนอกโรงเรียน (' + title + ') ลงเวลาได้ทุกที่' +
    (r.distanceM !== null ? ' · ตำแหน่งของท่านห่างจากโรงเรียน ' + formatDistance_(r.distanceM) : '') + ' — ระบบบันทึกตำแหน่งไว้เป็นหลักฐาน';
  return r;
}

/** ตรวจสอบตำแหน่งโดยไม่บันทึก (ผู้ใช้กดปุ่ม "ตรวจสอบตำแหน่ง" เอง) */
function previewLocation_(ctx, p) {
  var loc = parseLocationInput_(p);
  var offsite = getDayInfo_(todayStr_(), ctx.settings).offsite;
  return offsite ? offsiteLocation_(loc, ctx.settings, offsite) : evaluateLocation_(loc, ctx.settings);
}

/** สถานะของรายการเข้า/ออกตามเวลาที่ตั้งค่า */
function computeLogStatus_(type, time, dayInfo, s) {
  if (!dayInfo.isWorkday) return { status: 'HOLIDAY', isLate: false, lateMinutes: 0, early: false };
  if (type === 'IN') {
    var late = timeToMin_(time) > timeToMin_(s.lateAfter) + (59 / 60); // หลัง 08:30:59 ถือว่าสาย
    var lateMin = late ? Math.max(0, Math.floor(timeToMin_(time) - timeToMin_(s.workStart))) : 0;
    return { status: late ? 'LATE' : 'ON_TIME', isLate: late, lateMinutes: lateMin, early: false };
  }
  var early = timeToMin_(time) < timeToMin_(s.workEnd);
  return { status: early ? 'EARLY' : 'NORMAL', isLate: false, lateMinutes: 0, early: early };
}

function summaryKey_(date, empId) { return date + '|' + empId; }

/** สร้าง/ปรับปรุงแถว DailySummary (เรียกภายใต้ Lock) */
/** found: ระเบียนที่ค้นแล้ว (null = รู้แล้วว่ายังไม่มี) — ไม่ส่ง = ค้นหาเอง */
function upsertDailySummary_(date, emp, patch, found) {
  var key = summaryKey_(date, emp.EmployeeID);
  var existing = found !== undefined ? found : findOne_('DailySummary', 'Key', key);
  var base = existing || {
    Key: key, Date: date, EmployeeID: emp.EmployeeID, StaffCode: emp.StaffCode, FullName: emp.FullName,
    CheckInTime: '', CheckOutTime: '', CheckInLogID: '', CheckOutLogID: '', InDistanceM: null, OutDistanceM: null,
    IsLate: false, LateMinutes: 0, EarlyLeave: false, WorkMinutes: null, DayType: '', Corrected: false, UpdatedAt: ''
  };
  var merged = {};
  for (var k in base) if (k !== '_row') merged[k] = base[k];
  for (var p in patch) merged[p] = patch[p];
  if (merged.CheckInTime && merged.CheckOutTime) {
    merged.WorkMinutes = Math.max(0, Math.round(timeToMin_(merged.CheckOutTime) - timeToMin_(merged.CheckInTime)));
  } else {
    merged.WorkMinutes = null;
  }
  merged.UpdatedAt = nowStamp_();
  if (existing) updateRecord_('DailySummary', existing._row, merged);
  else appendRecord_('DailySummary', merged);
  return merged;
}

/**
 * ลงเวลาเข้า/ออกงาน
 * @param {Object} ctx Session context
 * @param {'IN'|'OUT'} type
 * @param {{lat:number,lng:number,accuracy:number}} p
 */
function recordAttendance_(ctx, type, p) {
  var s = ctx.settings;
  var emp = ctx.user;
  // ลงเวลาเข้าต้องตรวจ GPS เสมอ; ลงเวลาออกตรวจเฉพาะเมื่อเปิดการตั้งค่า CHECKOUT_REQUIRES_GPS
  var needGps = type === 'IN' || s.checkoutRequiresGps;
  // วันกิจกรรมนอกโรงเรียน (เช่น เข้าค่ายลูกเสือ): ยังต้องส่งตำแหน่งมาเป็นหลักฐาน แต่ไม่ตรวจว่าอยู่ในรัศมีโรงเรียน
  var offsite = getDayInfo_(todayStr_(), s).offsite;
  var loc = null, ev = null;
  if (needGps) {
    loc = parseLocationInput_(p);
    ev = offsite ? offsiteLocation_(loc, s, offsite) : evaluateLocation_(loc, s);
    if (!ev.ok) {
      writeAudit_(ctx, type === 'IN' ? 'CHECKIN_REJECTED' : 'CHECKOUT_REJECTED', 'Attendance', '',
        { distanceM: ev.distanceM, accuracyM: ev.accuracyM, inZone: ev.inZone, accuracyOk: ev.accuracyOk });
      throw appError_(ev.message, ev.accuracyOk ? 'OUT_OF_ZONE' : 'GPS_ACCURACY', ev);
    }
  } else if (p && p.lat !== undefined && p.lat !== null && p.lat !== '') {
    // ไม่บังคับตรวจ แต่ถ้าเบราว์เซอร์ส่งพิกัดมา (หน้าเว็บรุ่นเก่า) ให้บันทึกระยะไว้เป็นข้อมูลประกอบ
    try { loc = parseLocationInput_(p); ev = offsite ? offsiteLocation_(loc, s, offsite) : (s.geofenceConfigured ? evaluateLocation_(loc, s) : null); } catch (e) { loc = null; ev = null; }
  }

  // เตรียมก่อนเข้าคิว: เปิดไฟล์ อ่านหัวตาราง และปฏิทินไว้ก่อน — ช่วงที่ผู้อื่นต้องรอ (ถือ Lock) จึงสั้นที่สุด
  getTable_('AttendanceLogs'); getTable_('DailySummary'); getCalendarMap_();
  var result = withLock_(function () {
    // เวลาจาก Server (อ่านภายใน Lock เพื่อให้ลำดับเวลาถูกต้อง)
    var date = todayStr_();
    var time = nowTimeStr_();
    var dayInfo = getDayInfo_(date, s);
    if (!dayInfo.isWorkday && !s.allowHolidayCheckin && !dayInfo.offsite) { // วันหยุดที่มีกิจกรรมนอกโรงเรียน ลงเวลาได้ (นับเป็นปฏิบัติงานวันหยุด)
      throw appError_('วันนี้เป็นวันหยุด (' + dayInfo.holidayName + ') ระบบไม่เปิดให้ลงเวลา', 'HOLIDAY');
    }
    if (type === 'IN' && timeToMin_(time) < timeToMin_(s.checkinEarliest)) {
      throw appError_('ยังไม่ถึงเวลาเปิดให้ลงเวลาเข้างาน (เปิดตั้งแต่ ' + s.checkinEarliest + ' น.)', 'TOO_EARLY');
    }
    if (emp.ActiveFrom && date < emp.ActiveFrom) {
      throw appError_('บัญชีของท่านเริ่มนับสถิติตั้งแต่ ' + thaiDate_(emp.ActiveFrom), 'NOT_ACTIVE_YET');
    }
    var summary = findOne_('DailySummary', 'Key', summaryKey_(date, emp.EmployeeID));
    if (type === 'IN' && summary && summary.CheckInTime) {
      throw appError_('ท่านลงเวลาเข้างานของวันนี้แล้ว เมื่อเวลา ' + summary.CheckInTime.substr(0, 5) + ' น.', 'DUPLICATE');
    }
    if (type === 'OUT') {
      // ลืมลงเวลาเข้าแต่ยื่นคำร้องแก้ไขเวลาเข้าของวันนี้แล้ว → ลงเวลาออกได้ตามปกติ
      if ((!summary || !summary.CheckInTime) && !hasPendingInCorrection_(emp.EmployeeID, date)) {
        throw appError_('ยังไม่มีการลงเวลาเข้างานของวันนี้ กรุณาลงเวลาเข้างานก่อน (หากลืมลงเวลาเข้า ให้ยื่นคำร้องแก้ไขเวลา)', 'NO_CHECKIN');
      }
      if (summary && summary.CheckOutTime) {
        throw appError_('ท่านลงเวลาออกงานของวันนี้แล้ว เมื่อเวลา ' + summary.CheckOutTime.substr(0, 5) + ' น.', 'DUPLICATE');
      }
    }
    var st = computeLogStatus_(type, time, dayInfo, s);
    var log = {
      AttendanceID: newId_(type === 'IN' ? 'IN' : 'OUT'),
      EmployeeID: emp.EmployeeID, StaffCode: emp.StaffCode, FullName: emp.FullName,
      Type: type, Date: date, Time: time, Timestamp: date + ' ' + time,
      Latitude: loc ? round_(loc.lat, 7) : '', Longitude: loc ? round_(loc.lng, 7) : '', Accuracy: loc ? round_(loc.accuracy, 1) : '',
      DistanceM: ev ? ev.distanceM : '', Status: st.status, Source: loc ? 'GPS' : 'NO_GPS', IsActive: true,
      SupersededBy: '', RefID: '', Note: dayInfo.offsite ? 'กิจกรรมนอกโรงเรียน: ' + dayInfo.offsite : (needGps ? '' : 'ลงเวลาออกโดยไม่บังคับตรวจตำแหน่ง')
    };
    appendRecord_('AttendanceLogs', log);
    var patch = { DayType: dayInfo.isWorkday ? 'WORKDAY' : 'HOLIDAY' };
    if (type === 'IN') {
      patch.CheckInTime = time; patch.CheckInLogID = log.AttendanceID; patch.InDistanceM = ev.distanceM;
      patch.IsLate = st.isLate; patch.LateMinutes = st.lateMinutes;
    } else {
      patch.CheckOutTime = time; patch.CheckOutLogID = log.AttendanceID; patch.OutDistanceM = ev ? ev.distanceM : null;
      patch.EarlyLeave = st.early;
    }
    upsertDailySummary_(date, emp, patch, summary); // ใช้แถวที่ค้นไว้แล้ว ไม่ค้นซ้ำ
    return { log: log, status: st, dayInfo: dayInfo };
  });

  var log = result.log;
  return {
    attendanceId: log.AttendanceID,
    type: type,
    typeLabel: ATT_TYPES[type],
    date: log.Date,
    dateLabel: thaiDate_(log.Date, 'long'),
    time: log.Time,
    status: log.Status,
    statusLabel: ATT_STATUS_LABELS[log.Status],
    lateMinutes: result.status.lateMinutes,
    gpsChecked: needGps,
    distanceM: ev ? ev.distanceM : null,
    accuracyM: ev ? ev.accuracyM : null,
    radiusM: s.radiusM,
    inZone: ev ? ev.inZone : null,
    maps: ev ? ev.maps : null,
    offsite: result.dayInfo.offsite, // ชื่อกิจกรรมนอกโรงเรียน (ลงเวลาได้ทุกที่)
    message: (type === 'IN' ? 'ลงเวลาเข้างานสำเร็จ' : 'ลงเวลาออกงานสำเร็จ') + ' เวลา ' + log.Time.substr(0, 5) + ' น.'
  };
}

/* ========================================================================== */
/*  Personal dashboard / history                                              */
/* ========================================================================== */

/** ข้อมูลหน้า Dashboard ของบุคลากร (เรียกครั้งเดียวต่อการเปิดหน้า เพื่อประหยัดโควตา) */
function getMyDashboard_(ctx) {
  var s = ctx.settings;
  var emp = ctx.user;
  var today = todayStr_();
  var dayInfo = getDayInfo_(today, s);
  var y = +today.substr(0, 4), m = +today.substr(5, 2);
  var month = computeAttendance_({ employees: [emp], from: monthStart_(y, m), to: monthEnd_(y, m) });
  var me = month.people[0];
  var todayRow = null;
  for (var i = 0; i < me.days.length; i++) if (me.days[i].date === today) todayRow = me.days[i];
  var recent = me.days.filter(function (d) { return d.date <= today && (d.checkIn || d.checkOut || d.status === 'LEAVE' || d.status === 'OFFICIAL' || d.status === 'ABSENT'); })
    .slice(-7).reverse();
  if (recent.length < 7) {
    // เติมจากเดือนก่อนหน้าให้ครบ 7 รายการ
    var prevEnd = addDays_(monthStart_(y, m), -1);
    var prev = computeAttendance_({ employees: [emp], from: addDays_(prevEnd, -20), to: prevEnd }).people[0];
    var extra = prev.days.filter(function (d) { return d.checkIn || d.checkOut || d.status === 'LEAVE' || d.status === 'OFFICIAL' || d.status === 'ABSENT'; }).reverse();
    recent = recent.concat(extra).slice(0, 7);
  }
  var myLeaves = readAll_('LeaveRequests').filter(function (r) { return r.EmployeeID === emp.EmployeeID && r.Status === 'PENDING'; }).length;
  var myCorr = readAll_('CorrectionRequests').filter(function (r) { return r.EmployeeID === emp.EmployeeID && r.Status === 'PENDING'; }).length;
  return {
    profile: publicUser_(emp),
    serverNow: nowMs_(),
    today: {
      date: today,
      dateLabel: thaiDate_(today, 'long'),
      isWorkday: dayInfo.isWorkday,
      holidayName: dayInfo.holidayName,
      offsite: dayInfo.offsite, // กิจกรรมนอกโรงเรียน: วันนี้ลงเวลาได้ทุกที่
      row: todayRow
    },
    settings: clientSettings_(s),
    month: { year: y, month: m, label: thaiMonthYear_(y, m), totals: me.totals },
    recent: recent,
    pending: { leaves: myLeaves, corrections: myCorr, todayIn: hasPendingInCorrection_(emp.EmployeeID, today) },
    approvals: approvalCounts_(emp),
    decisions: myRecentDecisions_(emp),
    evalWarn: myEvalWarning_(emp),
    announcement: getAnnouncement_(),
    issues: myAttendanceIssues_(emp, s, today)
  };
}

/**
 * งานที่ผู้บริหาร/ผู้ดูแลต้องพิจารณา (ไม่นับคำขอของตนเองซึ่งพิจารณาเองไม่ได้) — บุคลากรทั่วไปได้ null
 */
function approvalCounts_(emp) {
  if (emp.Role !== ROLES.ADMIN && emp.Role !== ROLES.EXECUTIVE) return null;
  var notMine = function (r) { return r.Status === REQUEST_STATUS.PENDING && r.EmployeeID !== emp.EmployeeID; };
  var out = {
    leaves: readAll_('LeaveRequests').filter(notMine).length,
    corrections: readAll_('CorrectionRequests').filter(notMine).length,
    registrations: 0, passwordResets: 0
  };
  if (emp.Role === ROLES.ADMIN) {
    getEmployees_().forEach(function (e) {
      if (e.Status === EMP_STATUS.PENDING) out.registrations++;
      if (e.Status === EMP_STATUS.ACTIVE && e.ResetRequestedAt) out.passwordResets++;
    });
  }
  out.total = out.leaves + out.corrections + out.registrations + out.passwordResets;
  return out;
}

/**
 * ผลการพิจารณาล่าสุด (14 วัน) ของใบลา/คำร้องของตนเองที่ผู้อื่นเป็นผู้ตัดสิน — แจ้งบนหน้าแรกจนกว่าจะกด "รับทราบ"
 * ไม่รวมการยกเลิกเองและการอนุมัติอัตโนมัติ (ผู้ใช้รู้อยู่แล้ว)
 */
function myRecentDecisions_(emp) {
  var since = msToStamp_(nowMs_() - 14 * 86400000), out = [];
  var decided = function (r) {
    return r.EmployeeID === emp.EmployeeID && r.ReviewedAt && r.ReviewedAt >= since && r.ReviewedBy && r.ReviewedBy !== 'AUTO' &&
      r.ReviewedBy !== emp.EmployeeID && (r.Status === 'APPROVED' || r.Status === 'REJECTED' || r.Status === 'CANCELLED');
  };
  var byAdmin = function (r) { return r.RecordedBy && r.RecordedBy !== 'SELF'; };
  readAll_('LeaveRequests').filter(decided).forEach(function (l) {
    var range = thaiDate_(l.StartDate, 'short') + (l.EndDate !== l.StartDate ? ' – ' + thaiDate_(l.EndDate, 'short') : '');
    out.push({
      kind: 'leave', id: l.LeaveID, at: l.ReviewedAt, atLabel: thaiStamp_(l.ReviewedAt), status: l.Status, by: l.ReviewedByName || '',
      title: leaveTypeLabel_(l) + ' ' + range,
      outcome: l.Status === 'APPROVED' ? (byAdmin(l) ? 'บันทึกการลาให้ท่านแล้ว' : 'อนุมัติแล้ว') : (l.Status === 'REJECTED' ? 'ไม่อนุมัติ' : 'ยกเลิกการอนุมัติ'),
      note: byAdmin(l) ? '' : (l.ReviewNote || '')
    });
  });
  readAll_('CorrectionRequests').filter(decided).forEach(function (c) {
    out.push({
      kind: 'correction', id: c.RequestID, at: c.ReviewedAt, atLabel: thaiStamp_(c.ReviewedAt), status: c.Status, by: c.ReviewedByName || '',
      title: 'แก้ไข' + (ATT_TYPES[c.Type] ? 'เวลา' + ATT_TYPES[c.Type] : 'เวลา') + ' ' + thaiDate_(c.Date, 'short') + ' เป็น ' + String(c.RequestedTime || '').substr(0, 5) + ' น.',
      outcome: c.Status === 'APPROVED' ? (byAdmin(c) ? 'บันทึกเวลาให้ท่านแล้ว' : 'อนุมัติและปรับเวลาแล้ว') : 'ไม่อนุมัติ',
      note: byAdmin(c) ? '' : (c.ReviewNote || '')
    });
  });
  return out.sort(function (a, b) { return a.at < b.at ? 1 : -1; }).slice(0, 6);
}

/**
 * เตือนบนหน้าแรกเมื่อสถิติในรอบการประเมินปัจจุบัน ใกล้ถึง/ครบ/เกินเกณฑ์การเลื่อนเงินเดือนที่โรงเรียนตั้งไว้
 * (ใบลาที่อนุมัติล่วงหน้าภายในรอบนับรวมด้วย เพื่อให้วางแผนได้)
 */
function myEvalWarning_(emp) {
  var crit = evalCriteria_();
  if (!crit.any) return null;
  var today = todayStr_();
  var r = fiscalRange_(fiscalYearOf_(today), roundOf_(today));
  var lt = leaveTotals_(readAll_('LeaveRequests').filter(function (l) { return l.EmployeeID === emp.EmployeeID; }), r.from, r.to);
  var late = 0;
  if (crit.lateTimes) {
    var p = computeAttendance_({ employees: [emp], from: r.from, to: today }).people[0];
    (p ? p.days : []).forEach(function (d) { if (d.status === 'LATE') late++; });
  }
  var items = evalCheckTotals_(crit, lt, late).filter(function (x) { return x.level !== 'ok'; });
  if (!items.length) return null;
  return { round: r.round, fiscalYear: r.fiscalYear, label: r.label, rangeLabel: r.rangeLabel, items: items };
}

/** มีคำร้องแก้ไข "เวลาเข้า" ของวันที่ระบุรอพิจารณาอยู่หรือไม่ */
function hasPendingInCorrection_(empId, date) {
  return readAll_('CorrectionRequests').some(function (c) {
    return c.EmployeeID === empId && c.Date === date && c.Type === 'IN' && c.Status === REQUEST_STATUS.PENDING;
  });
}

/**
 * วันที่ลงเวลาไม่ครบในช่วงที่ยื่นคำร้องแก้ไขได้ (ไม่เกิน 14 วันล่าสุด ไม่รวมวันนี้)
 * ไม่แสดงวันที่มีคำร้องแก้ไขเวลา/ใบลารออนุมัติอยู่แล้ว
 */
function myAttendanceIssues_(emp, s, today) {
  var to = addDays_(today, -1);
  var from = addDays_(today, -Math.min(14, s.correctionMaxDays));
  if (emp.ActiveFrom && from < emp.ActiveFrom) from = emp.ActiveFrom;
  if (s.statsStartDate && from < s.statsStartDate) from = s.statsStartDate;
  if (from > to) return [];
  var person = computeAttendance_({ employees: [emp], from: from, to: to }).people[0];
  if (!person) return [];
  var pendingCorr = {};
  readAll_('CorrectionRequests').forEach(function (c) {
    if (c.EmployeeID === emp.EmployeeID && c.Status === REQUEST_STATUS.PENDING) pendingCorr[c.Date + '|' + c.Type] = true;
  });
  var pendingLeave = readAll_('LeaveRequests').filter(function (l) {
    return l.EmployeeID === emp.EmployeeID && l.Status === REQUEST_STATUS.PENDING && l.EndDate >= from && l.StartDate <= to;
  });
  var out = [];
  person.days.forEach(function (d) {
    if (!d.isWorkday) return;
    var kind = d.status === 'ABSENT' ? 'ABSENT' : (d.missingIn ? 'MISSING_IN' : (d.missingOut ? 'MISSING_OUT' : ''));
    if (!kind) return;
    var leavePending = pendingLeave.some(function (l) { return l.StartDate <= d.date && l.EndDate >= d.date; });
    if (leavePending) return;
    if (kind === 'MISSING_IN' && pendingCorr[d.date + '|IN']) return;
    if (kind === 'MISSING_OUT' && pendingCorr[d.date + '|OUT']) return;
    if (kind === 'ABSENT' && pendingCorr[d.date + '|IN']) return;
    out.push({
      date: d.date, dateLabel: thaiDate_(d.date, 'short'), dayName: THAI_DAYS_SHORT[dayOfWeek_(d.date)],
      kind: kind, checkIn: d.checkIn ? d.checkIn.substr(0, 5) : '', checkOut: d.checkOut ? d.checkOut.substr(0, 5) : ''
    });
  });
  return out.reverse().slice(0, 5);
}

/** การตั้งค่าที่ฝั่ง Browser จำเป็นต้องรู้ (ไม่มีข้อมูลลับ) */
function clientSettings_(s) {
  return {
    workStart: s.workStart, lateAfter: s.lateAfter, workEnd: s.workEnd, checkinEarliest: s.checkinEarliest,
    radiusM: s.radiusM, maxAccuracyM: s.maxAccuracyM, geofenceConfigured: s.geofenceConfigured,
    sessionTimeoutMin: s.sessionTimeoutMin, gpsRetentionDays: s.gpsRetentionDays,
    correctionMaxDays: s.correctionMaxDays, workDays: s.workDays, leaveRequiresApproval: s.leaveRequiresApproval,
    checkoutRequiresGps: s.checkoutRequiresGps,
    schoolMaps: s.geofenceConfigured ? mapLinks_(s.schoolLat, s.schoolLng) : null
  };
}

/** ประวัติการลงเวลารายเดือนของตนเอง */
function getMyHistory_(ctx, p) {
  var ym = parseYearMonth_(p);
  var res = computeAttendance_({ employees: [ctx.user], from: monthStart_(ym.y, ym.m), to: monthEnd_(ym.y, ym.m) });
  var me = res.people[0];
  var today = todayStr_();
  return {
    year: ym.y, month: ym.m, label: thaiMonthYear_(ym.y, ym.m),
    signer: { name: ctx.settings.directorName, position: ctx.settings.directorPosition },
    printedAt: thaiDate_(today) + ' เวลา ' + nowTimeStr_().substr(0, 5) + ' น.',
    totals: me.totals,
    days: me.days.filter(function (d) { return d.date <= today; }).reverse()
  };
}

function parseYearMonth_(p) {
  var today = todayStr_();
  var y = parseInt(p && p.year, 10), m = parseInt(p && p.month, 10);
  if (!isFinite(y) || y < 2000 || y > 2200) y = +today.substr(0, 4);
  if (!isFinite(m) || m < 1 || m > 12) m = +today.substr(5, 2);
  return { y: y, m: m };
}
