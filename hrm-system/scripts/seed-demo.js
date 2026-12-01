/* Tạo dữ liệu demo an toàn, có thể chạy lại. Yêu cầu các service đang chạy (npm start). */
const bcrypt = require('bcryptjs');

const token = process.env.INTERNAL_SERVICE_TOKEN || 'dev-only-internal-service-token';
const base = {
  identity: process.env.IDENTITY_SERVICE_URL || 'http://127.0.0.1:3001',
  employee: process.env.EMPLOYEE_SERVICE_URL || 'http://127.0.0.1:3002',
  leave: process.env.LEAVE_SERVICE_URL || 'http://127.0.0.1:3004',
  attendance: process.env.ATTENDANCE_SERVICE_URL || 'http://127.0.0.1:3003',
  payroll: process.env.PAYROLL_SERVICE_URL || 'http://127.0.0.1:3005',
};

async function call(service, path, method, body) {
  const response = await fetch(new URL(path, `${base[service]}/`), {
    method: method || 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Service-Token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${service} ${method || 'GET'} ${path}: HTTP ${response.status} ${JSON.stringify(data)}`);
  return data;
}

function dates(month) {
  const [year, number] = month.split('-').map(Number);
  const last = new Date(year, number, 0).getDate();
  return Array.from({ length: last }, (_, index) => {
    const date = new Date(Date.UTC(year, number - 1, index + 1));
    return { date: date.toISOString().slice(0, 10), weekday: date.getUTCDay() };
  });
}

function shiftMonth(month, offset) {
  const [year, number] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, number - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function recentMonths(asOf = new Date()) {
  const current = `${asOf.getFullYear()}-${String(asOf.getMonth() + 1).padStart(2, '0')}`;
  return [shiftMonth(current, -2), shiftMonth(current, -1), current];
}

function monthDate(month, day) {
  return `${month}-${String(day).padStart(2, '0')}`;
}

function makeData(asOf = new Date()) {
  const departments = [{ id: 101, name: 'Kinh doanh' }, { id: 102, name: 'Kỹ thuật' }, { id: 103, name: 'Hành chính' }, { id: 104, name: 'Nhân sự' }, { id: 105, name: 'Tài chính - Kế toán' }];
  const positions = [{ id: 101, name: 'Nhân viên' }, { id: 102, name: 'Trưởng nhóm' }, { id: 103, name: 'Trưởng phòng' }];
  const employees = [];
  const users = [];
  for (let index = 1; index <= 40; index++) {
    const id = 1000 + index;
    const email = `demo${String(index).padStart(2, '0')}@hrm.local`;
    const name = `Nhân viên Demo ${String(index).padStart(2, '0')}`;
    const departmentId = 101 + ((index - 1) % 5);
    const positionId = index % 15 === 0 ? 103 : (index % 5 === 0 ? 102 : 101);
    employees.push({ id, code: `DM${String(index).padStart(3, '0')}`, name, email, phone: `090${String(index).padStart(7, '0')}`, department_id: departmentId, position_id: positionId, status: index % 13 === 0 ? 'Thử việc' : 'Chính thức', start_date: '2025-01-06', created_at: '2025-01-01T08:00:00.000Z' });
    users.push({ id, email, name, password_hash: bcrypt.hashSync('Demo12345!', 10), role: positionId === 103 ? 'manager' : 'employee', must_change_password: 0, created_at: '2025-01-01T08:00:00.000Z' });
  }
  users.push({ id: 9999, email: 'admin@hrm.local', name: 'Admin Demo', password_hash: bcrypt.hashSync('Demo12345!', 10), role: 'admin', must_change_password: 0, created_at: '2025-01-01T08:00:00.000Z' });
  const attendance = [];
  let attendanceId = 1;
  const months = recentMonths(asOf);
  months.forEach((month, monthIndex) => dates(month).forEach(({ date, weekday }) => {
    if (weekday === 0 || weekday === 6) return;
    employees.forEach((employee, employeeIndex) => {
      if ((employeeIndex + monthIndex + Number(date.slice(-2))) % 23 === 0) return;
      const late = (employeeIndex + Number(date.slice(-2))) % 17 === 0;
      attendance.push({ id: attendanceId++, employee_id: employee.id, date, check_in: late ? '08:25' : '08:00', check_out: '17:00', note: late ? 'Demo đi muộn' : '', source: 'import' });
    });
  }));
  const leaveRequests = [
    { id: 10001, employee_id: 1001, type_id: 1, from_date: monthDate(months[1], 12), to_date: monthDate(months[1], 13), half: 0, days: 2, reason: 'Nghỉ phép demo', status: 'Đã duyệt', manager_note: '', decided_by: 'demo10@hrm.local', created_at: `${monthDate(months[1], 1)}T08:00:00.000Z` },
    { id: 10002, employee_id: 1002, type_id: 1, from_date: monthDate(months[2], 5), to_date: monthDate(months[2], 5), half: 0, days: 1, reason: 'Nghỉ phép demo', status: 'Đã duyệt', manager_note: '', decided_by: 'demo10@hrm.local', created_at: `${monthDate(months[2], 1)}T08:00:00.000Z` },
    { id: 10003, employee_id: 1003, type_id: 2, from_date: monthDate(months[0], 21), to_date: monthDate(months[0], 21), half: 0, days: 1, reason: 'Việc riêng demo', status: 'Chờ quản lý', manager_note: '', decided_by: '', created_at: `${monthDate(months[0], 15)}T08:00:00.000Z` },
  ];
  const overtimeRequests = [{ id: 11001, employee_id: 1001, date: monthDate(months[1], 16), hours: 2, reason: 'Demo tăng ca', status: 'Đã duyệt', manager_note: '', decided_by: 'demo10@hrm.local', created_at: `${monthDate(months[1], 16)}T18:00:00.000Z` }];
  const salaries = employees.map((employee, index) => ({ employee_id: employee.id, base_salary: 9000000 + (index % 5) * 500000, allowance: 1000000, exempt_allowance: 500000, dependents: index % 4 === 0 ? 1 : 0, insured: 1, insured_salary: 9000000 + (index % 5) * 500000 }));
  const periods = months.map((month, index) => ({ id: 1001 + index, month, status: 'Nháp', created_by: 'demo@hrm.local', created_at: `${month}-01T08:00:00.000Z`, locked_at: null }));
  return { departments, positions, employees, users, attendance, leaveRequests, overtimeRequests, salaries, periods };
}

async function seedDemo() {
  const data = makeData();
  console.log('Đang nạp 30 tài khoản, nhân viên, công, nghỉ phép và lương demo...');
  await call('identity', '/internal/v1/migrate', 'POST', { users: data.users, password_reset_tokens: [] });
  await call('employee', '/internal/v1/migrate', 'POST', { departments: data.departments, positions: [], employees: [], employee_history: [] });
  await call('employee', '/internal/v1/migrate', 'POST', { departments: [], positions: data.positions, employees: [], employee_history: [] });
  const departments = await call('employee', '/internal/v1/departments');
  const positions = await call('employee', '/internal/v1/positions');
  const departmentIds = new Map(departments.map((row) => [row.name, row.id]));
  const positionIds = new Map(positions.map((row) => [row.name, row.id]));
  const employees = data.employees.map((employee) => ({
    ...employee,
    department_id: departmentIds.get(data.departments.find((row) => row.id === employee.department_id)?.name),
    position_id: positionIds.get(data.positions.find((row) => row.id === employee.position_id)?.name),
  }));
  await call('employee', '/internal/v1/migrate', 'POST', { departments: [], positions: [], employees, employee_history: [] });
  await call('leave', '/internal/v1/migrate', 'POST', { leave_requests: data.leaveRequests, overtime_requests: data.overtimeRequests });
  for (let index = 0; index < data.attendance.length; index += 100) await call('attendance', '/internal/v1/migrate', 'POST', { records: data.attendance.slice(index, index + 100) });
  await call('payroll', '/internal/v1/migrate', 'POST', { salaries: data.salaries, periods: data.periods, payslips: [], adjustments: [], advances: [] });
  const periods = await call('payroll', '/internal/v1/payroll/periods');
  for (const month of data.periods.map((period) => period.month)) {
    const period = periods.find((item) => item.month === month);
    if (!period) continue;
    if (period.status === 'Nháp') await call('payroll', `/internal/v1/payroll/periods/${period.id}/calculate`, 'POST');
    if (month === data.periods[1].month && period.status === 'Nháp') await call('payroll', `/internal/v1/payroll/periods/${period.id}/lock`, 'POST');
  }
  console.log('Hoàn tất dữ liệu demo. Tài khoản: demo01@hrm.local ... demo30@hrm.local | Mật khẩu: Demo12345!');
}

if (require.main === module) seedDemo().catch((error) => { console.error(error.message); process.exitCode = 1; });

module.exports = { makeData, seedDemo, recentMonths, shiftMonth };
