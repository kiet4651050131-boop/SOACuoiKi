const { employeeByEmail, employeeQuery, organization } = require('./employee-client');
const { summarizeEmployees } = require('./attendance-client');
const { leaveBalance, requestsForEmployees } = require('./leave-client');
const { payrollPeriods, payrollPayslips, payrollAdvanceSummary, payrollCost } = require('./payroll-client');
const { db } = require('./db');

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const yearPattern = /^\d{4}$/;

function requireRole(user, roles, message = 'Bạn không có quyền xem dữ liệu này') {
  if (!roles.includes(user?.role)) {
    const error = new Error(message);
    error.statusCode = 403;
    error.status = 403;
    throw error;
  }
}

function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function currentYear() {
  return String(new Date().getFullYear());
}

function validateMonth(value) {
  const month = value || currentMonth();
  if (!monthPattern.test(String(month))) throw new Error('Tháng phải có dạng YYYY-MM');
  return String(month);
}

function validateYear(value) {
  const year = String(value || currentYear());
  if (!yearPattern.test(year)) throw new Error('Năm phải có dạng YYYY');
  return year;
}

function previousMonth() {
  const date = new Date();
  date.setDate(1);
  date.setMonth(date.getMonth() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

async function myEmployee(user) {
  const employee = await employeeByEmail(user.email);
  if (!employee) throw new Error('Không tìm thấy hồ sơ nhân viên của tài khoản này');
  return employee;
}

async function getMyAttendance(user, args = {}) {
  const month = validateMonth(args.month);
  const employee = await myEmployee(user);
  const [row] = await summarizeEmployees(month, [employee]);
  return { month, employee: { id: employee.id, code: employee.code, name: employee.name }, ...(row || { summary: {}, days: [] }) };
}

async function getMyLeaveBalance(user, args = {}) {
  const year = validateYear(args.year);
  const employee = await myEmployee(user);
  const settings = await require('./config-client').configSettings();
  const quota = Number(settings.annual_leave_days);
  return { year, employee: { id: employee.id, code: employee.code, name: employee.name }, ...(await leaveBalance(employee.id, year, quota)) };
}

async function getMyPayslip(user, args = {}) {
  const month = validateMonth(args.month);
  const employee = await myEmployee(user);
  const periods = await payrollPeriods(employee.id);
  const officialPeriod = periods.find((period) => period.month === month && period.status === 'Đã chốt');
  if (officialPeriod) {
    const [payslip] = await payrollPayslips(officialPeriod.id, employee.id);
    return { month, estimate: false, period: officialPeriod, payslip: payslip || null };
  }
  const estimate = await payrollAdvanceSummary(employee.id, month, undefined, undefined);
  return {
    month,
    estimate: true,
    period: { month, status: estimate.locked ? 'Đã chốt' : 'Chưa chốt' },
    estimate_data: estimate,
    payslip: null,
  };
}

async function explainMyPayslip(user, args = {}) {
  const result = await getMyPayslip(user, args);
  if (!result.payslip) return result;
  const p = result.payslip;
  return {
    ...result,
    explanation: {
      gross: p.gross,
      deductions: { insurance: p.insurance, tax: p.tax, penalty: p.penalty, advance: p.advance },
      net: p.net,
      overtime: { hours: p.overtime_hours, pay: p.overtime_pay },
    },
  };
}

async function getEmployeeOverview(user) {
  requireRole(user, ['admin', 'hr', 'manager']);
  const employees = await employeeQuery({}, user);
  const byStatus = employees.reduce((result, employee) => {
    const status = employee.status || 'Khác';
    result[status] = (result[status] || 0) + 1;
    return result;
  }, {});
  const byDepartment = employees.reduce((result, employee) => {
    const department = employee.department || 'Chưa phân phòng ban';
    result[department] = (result[department] || 0) + 1;
    return result;
  }, {});
  return { total: employees.length, by_status: byStatus, by_department: byDepartment };
}

async function getEmployeeDirectory(user) {
  requireRole(user, ['admin', 'hr', 'manager'], 'Nhân viên không được phép liệt kê danh sách nhân viên');
  const employees = await employeeQuery({}, user);
  return {
    total: employees.length,
    employees: employees.map((employee) => ({
      id: employee.id,
      code: employee.code,
      name: employee.name,
      email: employee.email,
      status: employee.status || 'Chưa cập nhật',
      department: employee.department || 'Chưa phân phòng ban',
      position: employee.position || '',
    })),
  };
}

async function getEmployeeSearch(user, args = {}) {
  requireRole(user, ['admin', 'hr', 'manager'], 'Bạn không có quyền tra cứu nhân viên khác');
  const query = String(args.query || '').trim().toLowerCase().slice(0, 100);
  if (!query) return { query: '', total: 0, employees: [] };
  const employees = await employeeQuery({}, user);
  const queryParts = query.split(/\s+/).filter((part) => !['tìm', 'tim', 'tra', 'cứu', 'cuu', 'nhân', 'vien', 'viên', 'người', 'nhânviên'].includes(part));
  const matches = employees.filter((employee) => {
    const haystack = [employee.name, employee.code, employee.email, employee.department, employee.position].join(' ').toLowerCase();
    return queryParts.length ? queryParts.some((part) => haystack.includes(part)) : haystack.includes(query);
  }).slice(0, 20);
  return { query, total: matches.length, employees: matches.map((employee) => ({
    id: employee.id, code: employee.code, name: employee.name, email: employee.email,
    status: employee.status || 'Chưa cập nhật', department: employee.department || 'Chưa phân phòng ban',
    position: employee.position || '', start_date: employee.start_date || null,
  })) };
}

async function getAttendanceOverview(user, args = {}) {
  requireRole(user, ['admin', 'hr', 'manager']);
  const month = validateMonth(args.month);
  const employees = await employeeQuery({}, user);
  const rows = await summarizeEmployees(month, employees);
  const total = rows.reduce((result, row) => {
    const summary = row.summary || {};
    ['present', 'paid_leave', 'unpaid_leave', 'absent', 'late', 'missing_checkout'].forEach((key) => { result[key] += Number(summary[key] || 0); });
    return result;
  }, { present: 0, paid_leave: 0, unpaid_leave: 0, absent: 0, late: 0, missing_checkout: 0 });
  return { month, employees: employees.length, total };
}

async function getAttendanceRanking(user, args = {}) {
  requireRole(user, ['admin', 'hr', 'manager']);
  const month = validateMonth(args.month);
  const metric = args.metric === 'late' ? 'late' : 'absent';
  const employees = await employeeQuery({}, user);
  const rows = await summarizeEmployees(month, employees);
  const byId = new Map(employees.map((employee) => [Number(employee.id), employee]));
  return {
    month, metric,
    ranking: rows.map((row) => ({ employee_id: row.employee_id, name: byId.get(Number(row.employee_id))?.name || `#${row.employee_id}`, code: byId.get(Number(row.employee_id))?.code || '', value: Number(row.summary?.[metric] || 0) }))
      .sort((a, b) => b.value - a.value).filter((row) => row.value > 0).slice(0, 10),
  };
}

async function getPayrollComparison(user, args = {}) {
  requireRole(user, ['admin', 'hr'], 'Chỉ HR hoặc Admin được so sánh quỹ lương toàn hệ thống');
  const month = validateMonth(args.month);
  const previous = validateMonth(args.previous_month || (() => { const date = new Date(`${month}-01T00:00:00`); date.setMonth(date.getMonth() - 1); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`; })());
  const [currentRows, previousRows] = await Promise.all([payrollCost(month), payrollCost(previous)]);
  const total = (rows) => rows.reduce((result, row) => ({ headcount: result.headcount + Number(row.headcount || 0), gross: result.gross + Number(row.gross || 0), net: result.net + Number(row.net || 0) }), { headcount: 0, gross: 0, net: 0 });
  const current = total(currentRows), prior = total(previousRows);
  return { month, previous_month: previous, current, previous: prior, delta: { headcount: current.headcount - prior.headcount, gross: current.gross - prior.gross, net: current.net - prior.net } };
}

async function getUnresolvedAlerts(user, args = {}) {
  requireRole(user, ['admin', 'hr'], 'Chỉ HR hoặc Admin được xem cảnh báo toàn hệ thống');
  const month = args.month ? validateMonth(args.month) : null;
  const rows = db.prepare(`SELECT alert_key, month, type, severity, employee_code, employee_name, message, details, updated_at
    FROM hr_alerts WHERE resolved_at IS NULL ${month ? 'AND month = ?' : ''} ORDER BY CASE severity WHEN 'high' THEN 0 ELSE 1 END, updated_at DESC LIMIT 100`)
    .all(...(month ? [month] : []));
  return { month, total: rows.length, alerts: rows.map((row) => ({ ...row, details: JSON.parse(row.details || '{}') })) };
}

async function getEmployeeHistory(user, args = {}) {
  requireRole(user, ['admin', 'hr', 'manager'], 'Bạn không có quyền xem lịch sử nhân viên khác');
  const month = validateMonth(args.month);
  const query = String(args.query || '').trim().toLowerCase();
  const queryParts = query.split(/\s+/).filter((part) => !['lịch', 'su', 'sử', 'lịch_sử', 'của', 'cua', 'nhân', 'viên', 'nhânviên'].includes(part));
  const employees = await employeeQuery({}, user);
  const employee = employees.find((item) => {
    const haystack = [item.name, item.code, item.email].join(' ').toLowerCase();
    return queryParts.length ? queryParts.some((part) => haystack.includes(part)) : haystack.includes(query);
  });
  if (!employee) return { month, query, employee: null, attendance: [], leave: [] };
  const [attendance, leave] = await Promise.all([
    summarizeEmployees(month, [employee]),
    requestsForEmployees([employee.id]),
  ]);
  return {
    month, query,
    employee: { id: employee.id, code: employee.code, name: employee.name, department: employee.department || '' },
    attendance: attendance[0] || { summary: {}, days: [] },
    leave: leave.filter((request) => String(request.from_date || '').slice(0, 7) === month || String(request.to_date || '').slice(0, 7) === month),
  };
}

async function getPendingLeaveOverview(user) {
  const employees = await employeeQuery({}, user);
  const requests = employees.length ? await requestsForEmployees(employees.map((employee) => employee.id)) : [];
  const employeeById = new Map(employees.map((employee) => [Number(employee.id), employee]));
  const pending = requests.filter((request) => ['Chờ HR', 'Chờ quản lý'].includes(request.status));
  const byStatus = pending.reduce((result, request) => {
    result[request.status] = (result[request.status] || 0) + 1;
    return result;
  }, {});
  return {
    total: pending.length,
    by_status: byStatus,
    requests: pending.map((request) => {
      const employee = employeeById.get(Number(request.employee_id));
      return {
        id: request.id,
        employee_id: request.employee_id,
        employee_name: employee?.name || `Nhân viên #${request.employee_id}`,
        status: request.status,
        from_date: request.from_date,
        to_date: request.to_date,
        days: request.days,
        reason: request.reason,
      };
    }),
  };
}

async function getDepartmentOverview(user) {
  const [departments, employees] = await Promise.all([organization('departments'), employeeQuery({}, user)]);
  const visibleDepartments = user.role === 'manager'
    ? new Set(employees.map((employee) => Number(employee.department_id)).filter(Boolean))
    : null;
  const scopedDepartments = visibleDepartments
    ? departments.filter((department) => visibleDepartments.has(Number(department.id)))
    : departments;
  const counts = employees.reduce((result, employee) => {
    const name = employee.department || 'Chưa phân phòng ban';
    result[name] = (result[name] || 0) + 1;
    return result;
  }, {});
  return { total: scopedDepartments.length, departments: scopedDepartments.map((department) => ({ id: department.id, name: department.name, employee_count: counts[department.name] || 0 })) };
}

async function getPayrollOverview(user, args = {}) {
  if (!['admin', 'hr'].includes(user.role)) {
    const error = new Error('Chỉ HR hoặc Admin được xem tổng quỹ lương toàn hệ thống');
    error.statusCode = 403;
    error.status = 403;
    throw error;
  }
  const month = validateMonth(args.month || previousMonth());
  const rows = await payrollCost(month);
  return {
    month,
    locked: rows.length > 0,
    headcount: rows.reduce((sum, row) => sum + Number(row.headcount || 0), 0),
    gross: rows.reduce((sum, row) => sum + Number(row.gross || 0), 0),
    net: rows.reduce((sum, row) => sum + Number(row.net || 0), 0),
    by_department: rows,
  };
}

const tools = {
  get_my_attendance: getMyAttendance,
  get_my_leave_balance: getMyLeaveBalance,
  get_my_payslip: getMyPayslip,
  explain_my_payslip: explainMyPayslip,
  get_employee_overview: getEmployeeOverview,
  get_employee_directory: getEmployeeDirectory,
  get_employee_search: getEmployeeSearch,
  get_attendance_overview: getAttendanceOverview,
  get_attendance_ranking: getAttendanceRanking,
  get_payroll_comparison: getPayrollComparison,
  get_unresolved_alerts: getUnresolvedAlerts,
  get_employee_history: getEmployeeHistory,
  get_department_overview: getDepartmentOverview,
  get_pending_leave_overview: getPendingLeaveOverview,
  get_payroll_overview: getPayrollOverview,
};

async function runTool(name, user, args) {
  if (!tools[name]) throw new Error('Tool không được phép');
  return tools[name](user, args);
}

module.exports = { runTool, tools };
