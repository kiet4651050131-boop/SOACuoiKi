const router = require('express').Router();
const { auth, wrap } = require('../middleware');
const L = require('../lib');
const { organization } = require('../employee-client');
const { summarizeEmployees } = require('../attendance-client');
const { reportForEmployees } = require('../leave-client');
const { payrollCost } = require('../payroll-client');

router.use(auth);

const cache = new Map();
const CACHE_MS = 60 * 1000;
const validMetric = new Set(['headcount', 'attendance_rate', 'late', 'absent', 'overtime_hours', 'payroll_cost_per_head']);

function cacheKey(user, month, departmentId) {
  return `${user.id}:${month}:${departmentId || 'all'}`;
}

function monthBefore(month) {
  const [year, number] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, number - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function emptyAttendance() {
  return { present: 0, paid_leave: 0, unpaid_leave: 0, absent: 0, late: 0, missing_checkout: 0 };
}

async function buildReport(user, month, departmentId) {
  const employees = await L.employeesInScope(user, departmentId ? { department_id: departmentId } : {});
  const active = employees.filter((employee) => employee.status !== 'Nghỉ việc');
  const attendance = emptyAttendance();
  const summaryRows = await summarizeEmployees(month, active);
  summaryRows.forEach(({ summary }) => {
    Object.keys(attendance).forEach((key) => { attendance[key] += Number(summary[key] || 0); });
  });
  const range = L.monthRange(month);
  const requests = employees.length
    ? await reportForEmployees(employees.map((employee) => employee.id), range.from, range.to)
    : { leave: [], overtime: { requests: 0, hours: 0 } };
  const payroll = L.isHr(user) ? await payrollCost(month) : [];
  const byDepartment = new Map();
  active.forEach((employee) => {
    const name = employee.department || 'Chưa phân bổ';
    const row = byDepartment.get(name) || { name, headcount: 0, employeeIds: [] };
    row.headcount += 1;
    row.employeeIds.push(employee.id);
    byDepartment.set(name, row);
  });
  const totalWorkDays = active.length ? Math.max(1, attendance.present + attendance.paid_leave + attendance.unpaid_leave + attendance.absent) : 0;
  const attendanceRate = totalWorkDays ? (attendance.present / totalWorkDays) * 100 : null;
  const payrollByDepartment = new Map(payroll.map((row) => [row.department || 'Chưa phân bổ', row]));
  const summaryByEmployee = new Map(summaryRows.map((row) => [row.employee_id, row.summary]));
  const departments = [...byDepartment.values()].map((row) => {
    const pay = payrollByDepartment.get(row.name);
    const departmentAttendance = emptyAttendance();
    row.employeeIds.forEach((employeeId) => {
      const summary = summaryByEmployee.get(employeeId) || {};
      Object.keys(departmentAttendance).forEach((key) => { departmentAttendance[key] += Number(summary[key] || 0); });
    });
    const departmentWorkDays = departmentAttendance.present + departmentAttendance.paid_leave
      + departmentAttendance.unpaid_leave + departmentAttendance.absent;
    return {
      name: row.name,
      headcount: row.headcount,
      attendance_rate: departmentWorkDays ? (departmentAttendance.present / departmentWorkDays) * 100 : null,
      late: departmentAttendance.late,
      absent: departmentAttendance.absent,
      overtime_hours: Number(requests.overtime?.hours || 0),
      ...(L.isHr(user) ? { payroll: pay || null } : {}),
    };
  });
  return {
    month,
    previous_month: monthBefore(month),
    headcount: active.length,
    attendance_rate: attendanceRate,
    attendance,
    overtime: requests.overtime,
    leave: requests.leave,
    departments,
    ...(L.isHr(user) ? { payroll, data_quality: { employees_without_department: active.filter((employee) => !employee.department_id).length } } : {}),
  };
}

async function getReport(req, month, departmentId) {
  const key = cacheKey(req.user, month, departmentId);
  const refresh = req.query.refresh === '1' && L.isHr(req.user);
  const hit = cache.get(key);
  if (!refresh && hit && hit.expires > Date.now()) return hit.value;
  const value = await buildReport(req.user, month, departmentId);
  cache.set(key, { value, expires: Date.now() + CACHE_MS });
  return value;
}

function parseMonth(req, res) {
  const month = String(req.query.month || L.curMonth());
  if (!L.validMonth(month)) {
    res.status(400).json({ error: 'Tháng không hợp lệ (YYYY-MM)' });
    return null;
  }
  return month;
}

router.get('/overview', wrap(async (req, res) => {
  if (req.user.role === 'employee') return res.status(403).json({ error: 'Bạn không đủ quyền xem phân tích HR' });
  const month = parseMonth(req, res);
  if (!month) return;
  res.json(await getReport(req, month));
}));

router.get('/departments/:id', wrap(async (req, res) => {
  if (req.user.role === 'employee') return res.status(403).json({ error: 'Bạn không đủ quyền xem phân tích HR' });
  const departmentId = Number(req.params.id);
  const departments = await organization('departments');
  if (!Number.isInteger(departmentId) || !departments.some((department) => department.id === departmentId)) {
    return res.status(404).json({ error: 'Không tìm thấy phòng ban' });
  }
  const me = await L.meEmp(req.user);
  if (req.user.role === 'manager' && (!me || me.department_id !== departmentId)) {
    return res.status(403).json({ error: 'Bạn chỉ được xem phòng ban của mình' });
  }
  const month = parseMonth(req, res);
  if (!month) return;
  const report = await getReport(req, month, departmentId);
  const employees = await L.employeesInScope(req.user, { department_id: departmentId });
  res.json({ ...report, department: departments.find((department) => department.id === departmentId), employees: employees.map(({ id, code, name, position, status }) => ({ id, code, name, position, status })) });
}));

router.get('/compare', wrap(async (req, res) => {
  if (req.user.role === 'employee') return res.status(403).json({ error: 'Bạn không đủ quyền xem phân tích HR' });
  const metric = String(req.query.metric || 'headcount');
  if (!validMetric.has(metric)) return res.status(400).json({ error: 'Chỉ số so sánh không hợp lệ' });
  const month = parseMonth(req, res);
  if (!month) return;
  const report = await getReport(req, month);
  const rows = report.departments.map((row) => ({ name: row.name, value: metric === 'payroll_cost_per_head' ? (row.payroll ? Number(row.payroll.net || 0) / Math.max(1, row.headcount) : null) : row[metric] ?? null }));
  rows.sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
  res.json({ month, metric, departments: rows });
}));

module.exports = router;
