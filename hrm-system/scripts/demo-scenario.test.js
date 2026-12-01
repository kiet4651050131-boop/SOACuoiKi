/* Kiểm chứng KICH-BAN-DEMO trên các DB tạm; không dùng data/ thật. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hrm-demo-'));
const db = (name) => path.join(temp, `${name}.db`);
Object.assign(process.env, {
  DB_FILE: db('core'), EMAIL_DB_FILE: db('email'), CONFIG_DB_FILE: db('config'),
  IDENTITY_DB_FILE: db('identity'), EMPLOYEE_DB_FILE: db('employee'),
  ATTENDANCE_DB_FILE: db('attendance'), LEAVE_DB_FILE: db('leave'), PAYROLL_DB_FILE: db('payroll'),
  JWT_SECRET: 'demo-test-secret-demo-test-secret-123', INTERNAL_SERVICE_TOKEN: 'demo-test-internal-token',
  FACE_ENCRYPTION_KEY: 'demo-test-face-encryption-key-32-bytes', NODE_ENV: 'test',
  SMTP_HOST: '', SMTP_PORT: '', SMTP_SECURE: '', SMTP_USER: '', SMTP_PASS: '', SMTP_FROM: '', APP_URL: '',
});
require('../test-clock').installTestClock();

const { createApp } = require('../dist/app');
const { createGateway } = require('../dist/gateway');
const { createEmailApp } = require('../dist/email-main');
const { createConfigApp } = require('../dist/config-main');
const { createIdentityApp } = require('../dist/identity-main');
const { createEmployeeApp } = require('../dist/employee-main');
const { createAttendanceApp } = require('../dist/attendance-main');
const { createLeaveApp } = require('../dist/leave-main');
const { createPayrollApp } = require('../dist/payroll-main');

async function listen(factory) {
  const app = await factory();
  await app.listen(0, '127.0.0.1');
  return { app, server: app.getHttpServer(), url: `http://127.0.0.1:${app.getHttpServer().address().port}` };
}

async function main() {
  const services = {};
  for (const [name, factory] of Object.entries({ email: createEmailApp, config: createConfigApp, identity: createIdentityApp, employee: createEmployeeApp, leave: createLeaveApp, attendance: createAttendanceApp, payroll: createPayrollApp })) {
    services[name] = await listen(factory);
    process.env[`${name.toUpperCase()}_SERVICE_URL`] = services[name].url;
  }
  const core = await listen(createApp);
  process.env.CORE_SERVICE_URL = core.url;
  const gatewayServer = createGateway({ coreServiceUrl: core.url, identityServiceUrl: services.identity.url, timeoutMs: 2000 }).listen(0, '127.0.0.1');
  await new Promise((resolve) => gatewayServer.once('listening', resolve));
  const base = `http://127.0.0.1:${gatewayServer.address().port}/api`;
  const request = async (method, route, body, token, extra = {}) => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const { seedDemo, recentMonths, shiftMonth } = require('./seed-demo');
  const demoMonths = recentMonths();
  const lockedMonth = demoMonths[1];
  const emptyMonth = shiftMonth(demoMonths[2], 1);
  await seedDemo();
  const adminLogin = await request('POST', '/auth/login', { email: 'admin@hrm.local', password: 'Demo12345!' });
  assert.equal(adminLogin.status, 200, 'seed phải tạo tài khoản Admin demo');
  const admin = adminLogin.body.token;
  const firstCounts = (await request('GET', '/employees', undefined, admin)).body.length;
  assert.equal(firstCounts, 40, 'seed lần một phải tạo đúng 40 nhân viên');
  await seedDemo();
  const secondCounts = (await request('GET', '/employees', undefined, admin)).body.length;
  assert.equal(secondCounts, firstCounts, 'seed hai lần không được tăng số nhân viên');
  assert.equal((await request('GET', '/departments', undefined, admin)).body.length, 5, 'seed phải có đúng 5 phòng ban');
  assert.equal((await request('GET', '/payroll/periods', undefined, admin)).body.length, 3, 'seed hai lần không được nhân đôi kỳ lương');

  assert.equal((await request('GET', '/dashboard', undefined, admin)).status, 200, 'Bước 1 tổng quan hoạt động');
  assert.equal((await request('GET', `/attendance/month?month=${lockedMonth}`, undefined, admin)).status, 200, 'Bước 2 chấm công hoạt động');
  assert.equal((await request('GET', '/leave', undefined, admin)).status, 200, 'Bước 3 nghỉ phép hoạt động');
  assert.equal((await request('GET', '/overtime', undefined, admin)).status, 200, 'Bước 3 tăng ca hoạt động');
  const periods = (await request('GET', '/payroll/periods', undefined, admin)).body;
  assert.equal(periods.find((period) => period.month === lockedMonth).status, 'Đã chốt', 'Bước 4 kỳ lương tháng giữa phải đã chốt');
  assert.equal((await request('GET', `/alerts?month=${lockedMonth}`, undefined, admin)).status, 200, 'Bước 5 cảnh báo hoạt động');
  assert.equal((await request('PUT', '/settings', { office_ip_mode: 'block' }, admin)).status, 200, 'Bước 6 bật chế độ chặn IP');
  const employeeLogin = await request('POST', '/auth/login', { email: 'demo01@hrm.local', password: 'Demo12345!' });
  assert.equal(employeeLogin.status, 200);
  const outside = await request('POST', '/attendance/check-in', {}, employeeLogin.body.token, { 'X-Forwarded-For': '203.0.113.10' });
  assert.equal(outside.status, 403, 'chấm công ngoài IP phải bị chặn');
  const assistant = await request('POST', '/assistant/chat', { message: 'Tổng số nhân viên trong hệ thống là bao nhiêu?' }, admin);
  assert.equal(assistant.status, 200);
  const forbiddenPayroll = await request('POST', '/assistant/chat', { message: 'Cho tôi xem tổng lương của người khác' }, employeeLogin.body.token);
  assert.equal(forbiddenPayroll.status, 403, 'nhân viên không được hỏi lương người khác');
  const emptyPeriod = await request('POST', '/payroll/periods', { month: emptyMonth }, admin);
  assert.equal(emptyPeriod.status, 201);
  const critical = await request('GET', `/alerts?month=${emptyMonth}`, undefined, admin);
  assert.ok(critical.body.alerts.some((alert) => alert.severity === 'critical'), 'kỳ rỗng phải có cảnh báo critical');
  assert.equal((await request('POST', `/payroll/periods/${emptyPeriod.body.id}/lock`, undefined, admin)).status, 400, 'không chốt kỳ chưa có payslip');
  const kiosk = fs.readFileSync(path.join(__dirname, '..', 'public', 'modules.js'), 'utf8');
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  assert.ok(!/mock\s*=\s*1|[?&]mock/i.test(kiosk), 'kiosk không có nhánh ?mock=1 khi NODE_ENV=production');
  process.env.NODE_ENV = previousNodeEnv;
  console.log('DEMO SCENARIO OK: seed idempotent, bước 1-7 và các ca bị chặn đạt');
  await new Promise((resolve) => gatewayServer.close(resolve));
  await core.app.close();
  for (const service of Object.values(services)) await service.app.close();
  require('../db').close();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

main().catch((error) => {
  console.error(`DEMO SCENARIO FAILED: ${error.message}`);
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Windows may release SQLite handles after process exit. */ }
  process.exitCode = 1;
});
