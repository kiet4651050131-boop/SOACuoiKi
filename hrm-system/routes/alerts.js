const router = require('express').Router();
const { db, audit } = require('../db');
const { auth, need, wrap } = require('../middleware');
const L = require('../lib');
const { summarizeEmployees, attendanceForEmployees, manualAttendanceRequests } = require('../attendance-client');
const { approvedOvertimeHours } = require('../leave-client');
const { payrollPeriods, payrollSalaries } = require('../payroll-client');
const { configSettings } = require('../config-client');

router.use(auth, need('admin', 'hr'));

router.get('/', wrap(async (req, res) => {
  const month = String(req.query.month || L.curMonth());
  if (!L.validMonth(month)) return res.status(400).json({ error: 'Tháng không hợp lệ (YYYY-MM)' });
  const employees = (await L.employeesInScope(req.user)).filter((employee) => employee.status !== 'Nghỉ việc');
  const [summaries, overtime, salaries, periods, attendanceRows, manualRequests, settings] = await Promise.all([
    summarizeEmployees(month, employees), approvedOvertimeHours(month),
    payrollSalaries(employees.map((employee) => employee.id)), payrollPeriods(),
    attendanceForEmployees(employees.map((employee) => employee.id), L.monthRange(month).from, L.monthRange(month).to),
    manualAttendanceRequests(employees.map((employee) => employee.id)), configSettings(),
  ]);
  const salaryIds = new Set(salaries.map((salary) => Number(salary.employee_id)));
  const byId = new Map(employees.map((employee) => [employee.id, employee]));
  const alerts = [];
  const limit = Number(process.env.ALERT_OVERTIME_HOURS || 40);
  const add = (type, severity, employee, message, details = {}) => alerts.push({
    id: `${type}-${employee ? employee.id : 'period'}-${month}`, type, severity,
    employee_id: employee ? employee.id : null, employee_code: employee ? employee.code : null,
    employee_name: employee ? employee.name : null, message, details,
  });
  summaries.forEach((row) => {
    const employee = byId.get(row.employee_id); if (!employee) return;
    const summary = row.summary || {};
    if (Number(summary.missing_checkout) > 0) add('missing_checkout', 'warning', employee, `${employee.code} có ${summary.missing_checkout} ngày thiếu check-out`, { count: summary.missing_checkout });
    if (Number(summary.late) >= 3) add('late', 'info', employee, `${employee.code} đi muộn ${summary.late} lần trong tháng`, { count: summary.late });
    if (Number(summary.absent) >= 3) add('absence', 'warning', employee, `${employee.code} vắng ${summary.absent} ngày làm việc`, { count: summary.absent });
    const hours = Number(overtime.get(employee.id) || 0);
    if (hours > limit) add('overtime', 'warning', employee, `${employee.code} có ${hours} giờ tăng ca đã duyệt`, { hours, limit });
    if (!salaryIds.has(employee.id)) add('missing_salary', 'critical', employee, `${employee.code} chưa được thiết lập lương`);
  });
  const emergencyUntil = Date.parse(settings.attendance_emergency_until || '');
  const emergencyEnded = settings.attendance_mode !== 'emergency' || !Number.isFinite(emergencyUntil) || emergencyUntil <= Date.now();
  const emergencyRecords = emergencyEnded ? attendanceRows.filter((row) => row.source === 'manual-emergency' && row.review_status !== 'reviewed') : [];
  if (emergencyRecords.length) {
    const byEmployee = new Map();
    emergencyRecords.forEach((row) => {
      const employee = byId.get(row.employee_id);
      if (!employee) return;
      const dates = byEmployee.get(employee.id) || [];
      dates.push(row.date);
      byEmployee.set(employee.id, dates);
    });
    byEmployee.forEach((dates, employeeId) => {
      const employee = byId.get(employeeId);
      add('manual_emergency_review', 'warning', employee,
        `${employee.code} có ${dates.length} lượt chấm công trong chế độ khẩn cấp cần HR rà soát`,
        { count: dates.length, dates: dates.slice(0, 31), source: 'manual-emergency' });
    });
  }
  const requestCounts = new Map();
  const monthStart = L.monthRange(month).from, monthEnd = L.monthRange(month).to;
  manualRequests.filter((request) => request.date >= monthStart && request.date <= monthEnd).forEach((request) => {
    if (request.status === 'rejected') return;
    requestCounts.set(request.employee_id, (requestCounts.get(request.employee_id) || 0) + 1);
  });
  requestCounts.forEach((count, employeeId) => {
    if (count < 2) return;
    const employee = byId.get(employeeId);
    if (employee) add('manual_request_frequency', 'warning', employee, `${employee.code} có ${count} yêu cầu chấm công thủ công trong tháng`, { count });
  });
  const period = periods.find((item) => item.month === month);
  if (period && period.status === 'Nháp' && Number(period.headcount || 0) === 0) add('payroll_empty', 'critical', null, `Kỳ lương ${month} chưa có phiếu lương, chưa thể chốt`, { period_id: period.id });
  const now = new Date().toISOString();
  const saveAlert = db.prepare(`INSERT INTO hr_alerts(alert_key, month, type, severity, employee_id, employee_code, employee_name, message, details, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(alert_key) DO UPDATE SET severity=excluded.severity, message=excluded.message, details=excluded.details, updated_at=excluded.updated_at`);
  alerts.forEach((alert) => saveAlert.run(alert.id, month, alert.type, alert.severity, alert.employee_id, alert.employee_code, alert.employee_name, alert.message, JSON.stringify(alert.details), now));
  const persisted = db.prepare('SELECT alert_key, resolved_at, created_at, updated_at FROM hr_alerts WHERE month = ?').all(month);
  const persistedByKey = new Map(persisted.map((row) => [row.alert_key, row]));
  alerts.forEach((alert) => {
    const row = persistedByKey.get(alert.id);
    alert.status = row && row.resolved_at ? 'resolved' : 'open';
    alert.resolved_at = row ? row.resolved_at : null;
    alert.created_at = row ? row.created_at : now;
    alert.updated_at = row ? row.updated_at : now;
  });
  const critical = alerts.filter((alert) => alert.severity === 'critical').length;
  const unresolvedCritical = alerts.filter((alert) => alert.severity === 'critical' && alert.status !== 'resolved').length;
  res.json({ month, generated_at: new Date().toISOString(), period: period ? { id: period.id, month: period.month, status: period.status, headcount: period.headcount || 0 } : null,
    thresholds: { late: 3, absence: 3, overtime_hours: limit },
    summary: { total: alerts.length, critical, unresolved_critical: unresolvedCritical, warning: alerts.filter((alert) => alert.severity === 'warning').length, info: alerts.filter((alert) => alert.severity === 'info').length },
    can_lock: Boolean(period && period.status === 'Nháp' && Number(period.headcount || 0) > 0 && unresolvedCritical === 0), alerts });
}));

router.put('/:id/resolve', wrap(async (req, res) => {
  const key = String(req.params.id || '');
  const resolved = req.body?.resolved !== false;
  const timestamp = new Date().toISOString();
  const result = db.prepare('UPDATE hr_alerts SET resolved_at = ?, updated_at = ? WHERE alert_key = ?')
    .run(resolved ? timestamp : null, timestamp, key);
  if (!result.changes) return res.status(404).json({ error: 'Không tìm thấy cảnh báo' });
  audit(req.user, `${resolved ? 'Đánh dấu xử lý' : 'Mở lại'} cảnh báo ${key}`);
  res.json({ ok: true, status: resolved ? 'resolved' : 'open' });
}));

module.exports = router;
