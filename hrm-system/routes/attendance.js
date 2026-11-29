const router = require('express').Router();
const { audit, notifyUser } = require('../db');
const { auth, need, wrap } = require('../middleware');
const L = require('../lib');
const { employeeById, employeesByCodes, organization } = require('../employee-client');
const {
  attendanceByDate, attendanceForEmployees, summarizeEmployees, upsertAttendance, deleteAttendance, importAttendance,
  manualAttendanceRequests, createManualAttendanceRequest, decideManualAttendanceRequest, reviewEmergencyAttendance,
} = require('../attendance-client');
const { userByEmail, usersByRoles } = require('../identity-client');
const { approvedLeavesForEmployees } = require('../leave-client');
const { isPayrollLocked } = require('../payroll-client');
const { configSettings, officeNetworks } = require('../config-client');
const { normalizeIp, ipStatus } = require('../office-network');
const kioskProof = require('../kiosk-proof');

router.use(auth);

async function selfServiceIp(req, employee) {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : req.ip;
  const ip = normalizeIp(rawIp) || rawIp || null;
  const settings = await configSettings();
  const mode = settings.office_ip_mode || 'off';
  const networks = mode === 'off' ? [] : (await officeNetworks()).filter((network) => Number(network.enabled) === 1);
  const status = ipStatus(ip, networks, mode, Number(employee.remote_work) === 1);
  if (mode === 'block' && status === 'outside') {
    const error = new Error('Bạn đang ở ngoài mạng văn phòng, không thể chấm công. Hãy kết nối mạng văn phòng hoặc liên hệ HR.');
    error.statusCode = 403;
    throw error;
  }
  return { ip, ip_status: status };
}

async function attendanceMode() {
  const settings = await configSettings();
  if (settings.attendance_mode !== 'emergency') return { mode: 'face_required', settings };
  const until = Date.parse(settings.attendance_emergency_until || '');
  if (!Number.isFinite(until) || until <= Date.now()) return { mode: 'face_required', settings };
  return { mode: 'emergency', settings, until };
}

async function requireAllowedSelfService(req) {
  const state = await attendanceMode();
  if (state.mode === 'face_required' && req.body?.kiosk !== true) {
    const error = new Error('Chấm công bằng tay đang bị tắt. Hãy chấm công bằng khuôn mặt tại Kiosk.');
    error.statusCode = 403;
    throw error;
  }
  return state;
}

// Chấm công của chính mình hôm nay
router.get('/today', wrap(async (req, res) => {
  const e = await L.meEmp(req.user);
  if (!e) return res.json({ employee: false });
  const a = await attendanceByDate(e.id, L.today());
  res.json({ employee: true, date: L.today(), check_in: a ? a.check_in : null, check_out: a ? a.check_out : null });
}));

router.get('/export', wrap(async (req, res) => {
  const month = String(req.query.month || L.curMonth());
  if (!L.validMonth(month)) return res.status(400).json({ error: 'Tháng không hợp lệ (YYYY-MM)' });
  let departmentId;
  if (req.query.department_id) {
    departmentId = Number(req.query.department_id);
    const departments = await organization('departments');
    if (!Number.isInteger(departmentId) || !departments.some((department) => department.id === departmentId)) {
      return res.status(400).json({ error: 'Phòng ban không hợp lệ' });
    }
  }
  const employees = await L.employeesInScope(req.user, departmentId ? { department_id: departmentId } : {});
  const rows = [['Mã nhân viên', 'Họ tên', 'Phòng ban', 'Ngày', 'Giờ vào', 'Giờ ra', 'Số giờ', 'Trạng thái', 'Ghi chú']];
  const summaries = await summarizeEmployees(month, employees);
  const summaryById = new Map(summaries.map((summary) => [summary.employee_id, summary]));
  employees.forEach((employee) => {
    summaryById.get(employee.id).days.forEach((day) => {
      rows.push([
        employee.code, employee.name, employee.department, day.date, day.check_in, day.check_out,
        day.hours == null ? '' : day.hours.toFixed(2), day.status, day.note,
      ]);
    });
  });
  audit(req.user, `Xuất bảng chấm công ${month}: ${employees.length} nhân viên`);
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="bang-cham-cong-${month}.csv"`,
  });
  res.send('\uFEFF' + rows.map((row) => row.map(L.csvCell).join(',')).join('\r\n'));
}));

router.post('/check-in', wrap(async (req, res) => {
  const mode = await requireAllowedSelfService(req);
  const kiosk = req.body && req.body.kiosk === true;
  const trustScore = kiosk ? Math.max(0, Math.min(100, Number(req.body.trust_score) || 0)) : null;
  if (kiosk && trustScore < 70) return res.status(400).json({ error: 'Trust Score kiosk chua dat nguong an toan' });
  const e = await L.meEmp(req.user);
  if (kiosk && !kioskProof.consume(req.body?.kiosk_proof, { userId: req.user.id, employeeId: e?.id, action: 'check-in' })) {
    return res.status(403).json({ error: 'Bằng chứng xác minh khuôn mặt không hợp lệ hoặc đã hết hạn' });
  }
  if (!e) return res.status(404).json({ error: 'Tài khoản chưa có hồ sơ nhân viên' });
  if (e.status === 'Nghỉ việc') return res.status(403).json({ error: 'Hồ sơ đã ở trạng thái nghỉ việc' });
  const network = await selfServiceIp(req, e);
  const d = L.today();
  if (await isPayrollLocked(d.slice(0, 7))) return res.status(409).json({ error: 'Kỳ lương tháng này đã chốt, không thể chấm công bổ sung' });
  const leaves = await approvedLeavesForEmployees([e.id], d, d);
  if (leaves.some((leave) => !leave.half)) return res.status(400).json({ error: 'Bạn đã được duyệt nghỉ cả ngày hôm nay, không thể check-in' });
  const cur = await attendanceByDate(e.id, d);
  if (cur && cur.check_in) return res.status(400).json({ error: `Hôm nay bạn đã check-in lúc ${cur.check_in}` });
  const checkIn = L.nowHM();
  await upsertAttendance({
    employee_id: e.id, date: d, check_in: checkIn, check_out: cur ? cur.check_out : null,
    note: cur ? cur.note : '', source: kiosk ? 'kiosk' : 'manual-emergency', ...network,
  });
  audit(req.user, `Check-in ${d}${kiosk ? ` kiosk (trust ${trustScore})` : ''}`);
  res.json({ ok: true, check_in: checkIn, source: kiosk ? 'kiosk' : 'manual-emergency', emergency: mode.mode === 'emergency', trust_score: trustScore, ip_status: network.ip_status });
}));

router.post('/check-out', wrap(async (req, res) => {
  const mode = await requireAllowedSelfService(req);
  const kiosk = req.body && req.body.kiosk === true;
  const trustScore = kiosk ? Math.max(0, Math.min(100, Number(req.body.trust_score) || 0)) : null;
  if (kiosk && trustScore < 70) return res.status(400).json({ error: 'Trust Score kiosk chua dat nguong an toan' });
  const e = await L.meEmp(req.user);
  if (kiosk && !kioskProof.consume(req.body?.kiosk_proof, { userId: req.user.id, employeeId: e?.id, action: 'check-out' })) {
    return res.status(403).json({ error: 'Bằng chứng xác minh khuôn mặt không hợp lệ hoặc đã hết hạn' });
  }
  if (!e) return res.status(404).json({ error: 'Tài khoản chưa có hồ sơ nhân viên' });
  const network = await selfServiceIp(req, e);
  const d = L.today();
  if (await isPayrollLocked(d.slice(0, 7))) return res.status(409).json({ error: 'Kỳ lương tháng này đã chốt, không thể sửa chấm công' });
  const cur = await attendanceByDate(e.id, L.today());
  if (!cur || !cur.check_in) return res.status(400).json({ error: 'Bạn chưa check-in hôm nay' });
  if (cur.check_out) return res.status(400).json({ error: `Bạn đã check-out lúc ${cur.check_out}. Cần sửa hãy liên hệ HR` });
  const checkOut = L.nowHM();
  await upsertAttendance({
    employee_id: e.id, date: d, check_in: cur.check_in, check_out: checkOut,
    note: cur.note, source: kiosk ? 'kiosk' : 'manual-emergency', ...network,
  });
  audit(req.user, `Check-out ${L.today()}${kiosk ? ` kiosk (trust ${trustScore})` : ''}`);
  res.json({ ok: true, check_out: checkOut, source: kiosk ? 'kiosk' : 'manual-emergency', emergency: mode.mode === 'emergency', trust_score: trustScore, ip_status: network.ip_status });
}));

// Nhân viên có thể xin chấm công thủ công cho một ngày cụ thể khi Kiosk gặp sự cố.
router.get('/manual-requests', wrap(async (req, res) => {
  const scoped = await L.employeesInScope(req.user);
  const rows = await manualAttendanceRequests(scoped.map((employee) => employee.id), req.query.status);
  const employees = await Promise.all(rows.map((row) => employeeById(row.employee_id)));
  res.json(rows.map((row, index) => ({ ...row, employee_name: employees[index]?.name || `#${row.employee_id}` })));
}));

router.post('/manual-requests', wrap(async (req, res) => {
  const employee = await L.meEmp(req.user);
  if (!employee) return res.status(404).json({ error: 'Tài khoản chưa có hồ sơ nhân viên' });
  const body = req.body || {};
  const requestedDate = String(body.date || '');
  if (!L.validDate(requestedDate) || requestedDate > L.today()) return res.status(400).json({ error: 'Ngày chấm công phải hợp lệ và không được ở tương lai' });
  if (await isPayrollLocked(requestedDate.slice(0, 7))) return res.status(409).json({ error: 'Kỳ lương của ngày này đã chốt, không thể gửi yêu cầu' });
  const result = await createManualAttendanceRequest({
    employee_id: employee.id,
    date: requestedDate,
    check_in: String(body.check_in || ''),
    check_out: body.check_out ? String(body.check_out) : null,
    reason: String(body.reason || ''),
  });
  audit(req.user, `Gửi yêu cầu chấm công thủ công #${result.id} ngày ${result.date}`);
  const reviewers = await usersByRoles(['admin', 'hr']);
  reviewers.forEach((user) => notifyUser(user.id, 'Có yêu cầu chấm công thủ công', `${employee.name} cần xác nhận chấm công ngày ${result.date}.`, '/att'));
  res.status(201).json(result);
}));

router.put('/manual-requests/:id/decide', wrap(async (req, res) => {
  if (!['admin', 'hr', 'manager'].includes(req.user.role)) return res.status(403).json({ error: 'Bạn không có quyền duyệt yêu cầu này' });
  const all = await manualAttendanceRequests();
  const request = all.find((row) => String(row.id) === String(req.params.id));
  if (!request) return res.status(404).json({ error: 'Không tìm thấy yêu cầu chấm công' });
  const employee = await employeeById(request.employee_id);
  if (!employee) return res.status(404).json({ error: 'Không tìm thấy nhân viên' });
  if (req.user.role === 'manager' && !(await L.canSeeEmp(req.user, employee.id))) return res.status(403).json({ error: 'Bạn không quản lý nhân viên này' });
  const action = String(req.body?.action || '');
  if (!['approve', 'reject'].includes(action)) return res.status(400).json({ error: 'Hành động không hợp lệ' });
  const decided = await decideManualAttendanceRequest(request.id, {
    status: action === 'approve' ? 'approved' : 'rejected', decided_by: req.user.email, note: String(req.body?.note || ''),
  });
  if (action === 'approve') {
    await upsertAttendance({ employee_id: employee.id, date: request.date, check_in: request.check_in, check_out: request.check_out, note: `Yêu cầu thủ công: ${request.reason}`, source: 'manual-request' });
  }
  audit(req.user, `${action === 'approve' ? 'Duyệt' : 'Từ chối'} yêu cầu chấm công thủ công #${request.id}`);
  const owner = await userByEmail(employee.email);
  if (owner) notifyUser(owner.id, `Yêu cầu chấm công ${action === 'approve' ? 'đã được duyệt' : 'bị từ chối'}`, `${request.date}${req.body?.note ? ` · ${req.body.note}` : ''}`, '/att');
  res.json(decided);
}));

router.get('/emergency-records', need('admin', 'hr'), wrap(async (req, res) => {
  const month = String(req.query.month || L.curMonth());
  if (!L.validMonth(month)) return res.status(400).json({ error: 'Tháng không hợp lệ (YYYY-MM)' });
  const employees = await L.employeesInScope(req.user);
  const rows = await attendanceForEmployees(employees.map((employee) => employee.id), L.monthRange(month).from, L.monthRange(month).to);
  res.json(rows.filter((row) => row.source === 'manual-emergency'));
}));

router.put('/emergency-records/:id/review', need('admin', 'hr'), wrap(async (req, res) => {
  const note = String(req.body?.note || '').trim();
  if (note.length < 3) return res.status(400).json({ error: 'Ghi chú rà soát là bắt buộc' });
  const row = await reviewEmergencyAttendance(req.params.id, req.user.email, note);
  if (!row) return res.status(404).json({ error: 'Không tìm thấy bản ghi chấm công khẩn cấp' });
  audit(req.user, `Rà soát bản ghi chấm công khẩn cấp #${req.params.id}`);
  res.json({ ok: true, record: row });
}));

// Bảng công tổng hợp của tất cả nhân viên trong phạm vi được xem
router.get('/month', wrap(async (req, res) => {
  const month = req.query.month || L.curMonth();
  if (!L.validMonth(month)) return res.status(400).json({ error: 'Tháng không hợp lệ (định dạng YYYY-MM)' });
  let departmentId;
  if (req.query.department_id) {
    departmentId = Number(req.query.department_id);
    const departments = await organization('departments');
    if (!Number.isInteger(departmentId) || !departments.some((department) => department.id === departmentId)) {
      return res.status(400).json({ error: 'Phòng ban không hợp lệ' });
    }
  }
  const emps = await L.employeesInScope(req.user, departmentId ? { department_id: departmentId } : {});
  const summaries = await summarizeEmployees(month, emps);
  const summaryById = new Map(summaries.map((summary) => [summary.employee_id, summary]));
  res.json(emps.map((e) => ({
    employee_id: e.id, code: e.code, name: e.name, department: e.department, status: e.status,
    ...summaryById.get(e.id).summary,
  })));
}));

router.get('/outside', need('admin', 'hr'), wrap(async (req, res) => {
  const month = String(req.query.month || L.curMonth());
  if (!L.validMonth(month)) return res.status(400).json({ error: 'Tháng không hợp lệ (định dạng YYYY-MM)' });
  const { from, to } = L.monthRange(month);
  const employees = await L.employeesInScope(req.user);
  const rows = await attendanceForEmployees(employees.map((employee) => employee.id), from, to);
  const employeeById = new Map(employees.map((employee) => [employee.id, employee]));
  res.json(rows.filter((row) => row.ip_status === 'outside').map((row) => ({
    ...row,
    employee: employeeById.get(row.employee_id) || null,
  })));
}));

// Chi tiết từng ngày của một nhân viên
router.get('/month/:employeeId', wrap(async (req, res) => {
  const month = req.query.month || L.curMonth();
  if (!L.validMonth(month)) return res.status(400).json({ error: 'Tháng không hợp lệ (định dạng YYYY-MM)' });
  const e = await L.canSeeEmp(req.user, req.params.employeeId);
  if (!e) return res.status(404).json({ error: 'Không tìm thấy hồ sơ' });
  const [r] = await summarizeEmployees(month, [e]);
  res.json({ employee: { id: e.id, code: e.code, name: e.name }, month, ...r });
}));

// HR/Admin sửa tay một ngày công (để trống cả giờ vào và giờ ra = xóa)
router.put('/', need('admin', 'hr'), wrap(async (req, res) => {
  const b = req.body || {};
  const e = await employeeById(b.employee_id);
  if (!e) return res.status(404).json({ error: 'Không tìm thấy nhân viên' });
  const reason = String(b.reason || '').trim();
  if (reason.length < 3) return res.status(400).json({ error: 'Lý do sửa công là bắt buộc' });
  if (!L.validDate(b.date)) return res.status(400).json({ error: 'Ngày không hợp lệ' });
  if (await isPayrollLocked(b.date.slice(0, 7))) return res.status(409).json({ error: `Kỳ lương tháng ${b.date.slice(0, 7)} đã chốt, không thể sửa chấm công` });
  const ci = String(b.check_in || '').trim(), co = String(b.check_out || '').trim();
  if (ci && !L.validTime(ci)) return res.status(400).json({ error: 'Giờ vào không hợp lệ (HH:MM)' });
  if (co && !L.validTime(co)) return res.status(400).json({ error: 'Giờ ra không hợp lệ (HH:MM)' });
  if (co && !ci) return res.status(400).json({ error: 'Có giờ ra thì phải có giờ vào' });
  if (ci && co && co < ci) return res.status(400).json({ error: 'Giờ ra phải sau giờ vào' });
  if (!ci && !co) {
    await deleteAttendance(e.id, b.date);
  } else {
    await upsertAttendance({
      employee_id: e.id, date: b.date, check_in: ci || null, check_out: co || null,
      note: `${reason.slice(0, 200)}${b.note ? ` · ${String(b.note).slice(0, 150)}` : ''}`, source: 'manual',
    });
  }
  audit(req.user, `Sửa công ${e.code} ngày ${b.date}: ${reason.slice(0, 120)}`);
  res.json({ ok: true });
}));

// Import file máy chấm công: mã NV, ngày, giờ vào, giờ ra (ngày dạng YYYY-MM-DD hoặc DD/MM/YYYY)
function normDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s;
}
function normTime(s) {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(s || '').trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
}
router.post('/import', need('admin', 'hr'), wrap(async (req, res) => {
  const lines = String(req.body.csv || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (!lines.length) return res.status(400).json({ error: 'Chưa có dữ liệu' });
  if (lines.length > 5000) return res.status(400).json({ error: 'Tối đa 5000 dòng mỗi lần import' });
  const errors = [];
  let imported = 0;
  const parsed = lines.map((line, index) => {
    if (index === 0 && /m[ãa]|code|date|ng[àa]y/i.test(line)) return null;
    const [code, d0, ci0, co0] = line.split(/[,;\t]/).map((value) => value.trim());
    return { code: code || '', date: normDate(d0 || ''), ci: normTime(ci0), co: normTime(co0), line: index + 1 };
  }).filter(Boolean);
  const employeeRows = await employeesByCodes(parsed.map((row) => row.code));
  const employeesByCode = new Map(employeeRows.map((employee) => [employee.code, employee]));
  const validRecords = [];
  for (const { code, date, ci, co, line } of parsed) {
    const e = employeesByCode.get(code);
    if (!e) { errors.push(`Dòng ${line}: không có mã nhân viên "${code}"`); continue; }
    if (!L.validDate(date)) { errors.push(`Dòng ${line}: ngày không hợp lệ`); continue; }
    if (await isPayrollLocked(date.slice(0, 7))) {
      errors.push(`Dòng ${line}: kỳ lương tháng ${date.slice(0, 7)} đã chốt`);
      continue;
    }
    if (!ci) { errors.push(`Dòng ${line}: thiếu hoặc sai giờ vào`); continue; }
    if (!L.validTime(ci) || (co && !L.validTime(co)) || (!co && String(lines[line - 1]).split(/[,;\t]/)[3])) {
      errors.push(`Dòng ${line}: giờ vào/ra không hợp lệ`);
      continue;
    }
    if (co && co < ci) { errors.push(`Dòng ${line}: giờ ra trước giờ vào`); continue; }
    validRecords.push({ employee_id: e.id, date, check_in: ci, check_out: co || null });
  }
  if (validRecords.length) {
    const result = await importAttendance(validRecords);
    imported = result.imported;
  }
  audit(req.user, `Import chấm công: ${imported} thành công, ${errors.length} lỗi`);
  res.json({ imported, errors });
}));

module.exports = router;
