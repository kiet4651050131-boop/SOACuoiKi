import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

interface ExitResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForService(
  url: string,
  serviceName: string,
  serviceExit: Promise<ExitResult>,
  timeoutMs = 15000,
  requestTimeoutMs = 1000,
) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'health check did not succeed';
  while (Date.now() < deadline) {
    const result = await Promise.race([
      fetch(url, { signal: AbortSignal.timeout(requestTimeoutMs) })
        .then((response) => response.ok ? 'ready' : `health check returned HTTP ${response.status}`)
        .catch((error: unknown) => {
          lastError = error instanceof Error ? error.message : String(error);
          return 'retry';
        }),
      serviceExit.then((exit) => {
        throw new Error(`${serviceName} exited before becoming ready (${exit.code ?? exit.signal})`);
      }),
    ]);
    if (result === 'ready') return;
    if (result !== 'retry') lastError = result;
    await delay(200);
  }
  throw new Error(`${serviceName} did not become ready: ${lastError}`);
}

async function assertFaceServiceAuthorized(url: string, token: string, timeoutMs = 5000) {
  const response = await fetch(new URL('/internal/v1/health', url), {
    headers: { 'X-Internal-Service-Token': token },
    signal: AbortSignal.timeout(timeoutMs),
  });
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) {
    throw new Error('Face Service rejected INTERNAL_SERVICE_TOKEN; ensure it matches the Core configuration and restart HRM');
  }
  if (!response.ok) {
    throw new Error(`Face Service internal API readiness check returned HTTP ${response.status}`);
  }
}

function startNode(file: string, env: NodeJS.ProcessEnv) {
  return spawn(process.execPath, [path.join(__dirname, file)], {
    env: { ...env, HRM_LAUNCHER_MANAGED: '1' },
    stdio: 'inherit',
  });
}

function startFaceService(env: NodeJS.ProcessEnv) {
  const repositoryRoot = path.resolve(__dirname, '..');
  const pythonDirectory = process.platform === 'win32' ? 'Scripts' : 'bin';
  const pythonExecutable = process.platform === 'win32' ? 'python.exe' : 'python';
  const python = env.FACE_SERVICE_PYTHON
    || path.join(repositoryRoot, 'face-service', '.venv', pythonDirectory, pythonExecutable);
  return spawn(python, [path.join(repositoryRoot, 'face-service', 'run.py')], {
    cwd: repositoryRoot,
    env,
    stdio: 'inherit',
  });
}

function withoutEnv(source: NodeJS.ProcessEnv, keys: string[]) {
  const env = { ...source };
  keys.forEach((key) => { delete env[key]; });
  return env;
}

async function run() {
  require('dotenv').config();
  process.env.TZ = process.env.TZ || 'Asia/Ho_Chi_Minh';
  const internalToken = process.env.INTERNAL_SERVICE_TOKEN
    || (process.env.NODE_ENV === 'production' ? '' : 'dev-only-internal-service-token');
  if (process.env.NODE_ENV === 'production'
    && (internalToken === 'dev-only-internal-service-token' || Buffer.byteLength(internalToken) < 32)) {
    throw new Error('INTERNAL_SERVICE_TOKEN must be a non-default value with at least 32 bytes in production');
  }
  process.env.INTERNAL_SERVICE_TOKEN = internalToken;
  const emailPort = Number(process.env.EMAIL_PORT ?? 3200);
  const emailHost = process.env.EMAIL_HOST ?? '127.0.0.1';
  const emailUrl = process.env.EMAIL_SERVICE_URL ?? `http://${emailHost}:${emailPort}`;
  const configPort = Number(process.env.CONFIG_PORT ?? 3300);
  const configHost = process.env.CONFIG_HOST ?? '127.0.0.1';
  const configUrl = process.env.CONFIG_SERVICE_URL ?? `http://${configHost}:${configPort}`;
  const identityPort = Number(process.env.IDENTITY_PORT ?? 3001);
  const identityHost = process.env.IDENTITY_HOST ?? '127.0.0.1';
  const identityUrl = process.env.IDENTITY_SERVICE_URL ?? `http://${identityHost}:${identityPort}`;
  const facePort = Number(process.env.FACE_SERVICE_PORT ?? 3006);
  const faceHost = process.env.FACE_SERVICE_HOST ?? '127.0.0.1';
  const faceUrl = process.env.FACE_SERVICE_URL ?? `http://${faceHost}:${facePort}`;
  const employeePort = Number(process.env.EMPLOYEE_PORT ?? 3002);
  const employeeHost = process.env.EMPLOYEE_HOST ?? '127.0.0.1';
  const employeeUrl = process.env.EMPLOYEE_SERVICE_URL ?? `http://${employeeHost}:${employeePort}`;
  const leavePort = Number(process.env.LEAVE_PORT ?? 3004);
  const leaveHost = process.env.LEAVE_HOST ?? '127.0.0.1';
  const leaveUrl = process.env.LEAVE_SERVICE_URL ?? `http://${leaveHost}:${leavePort}`;
  const attendancePort = Number(process.env.ATTENDANCE_PORT ?? 3003);
  const attendanceHost = process.env.ATTENDANCE_HOST ?? '127.0.0.1';
  const attendanceUrl = process.env.ATTENDANCE_SERVICE_URL ?? `http://${attendanceHost}:${attendancePort}`;
  const payrollPort = Number(process.env.PAYROLL_PORT ?? 3005);
  const payrollHost = process.env.PAYROLL_HOST ?? '127.0.0.1';
  const payrollUrl = process.env.PAYROLL_SERVICE_URL ?? `http://${payrollHost}:${payrollPort}`;
  const corePort = Number(process.env.CORE_PORT ?? 3100);
  const coreHost = process.env.CORE_HOST ?? '127.0.0.1';
  const coreUrl = process.env.CORE_SERVICE_URL ?? `http://${coreHost}:${corePort}`;
  Object.assign(process.env, {
    EMAIL_SERVICE_URL: emailUrl,
    CONFIG_SERVICE_URL: configUrl,
    IDENTITY_SERVICE_URL: identityUrl,
    EMPLOYEE_SERVICE_URL: employeeUrl,
    LEAVE_SERVICE_URL: leaveUrl,
    ATTENDANCE_SERVICE_URL: attendanceUrl,
    PAYROLL_SERVICE_URL: payrollUrl,
    CORE_SERVICE_URL: coreUrl,
  });
  const email = startNode('email-main.js', {
    ...withoutEnv(process.env, [
      'DB_FILE', 'JWT_SECRET', 'APP_URL', 'CORE_PORT', 'CORE_HOST', 'CORE_SERVICE_URL',
      'PORT', 'GATEWAY_HOST', 'GATEWAY_TRUST_PROXY', 'GATEWAY_TIMEOUT_MS',
      'CONFIG_DB_FILE', 'CONFIG_PORT', 'CONFIG_HOST', 'CONFIG_SERVICE_URL', 'CONFIG_SERVICE_TIMEOUT_MS',
      'IDENTITY_DB_FILE', 'IDENTITY_PORT', 'IDENTITY_HOST', 'IDENTITY_SERVICE_URL', 'IDENTITY_SERVICE_TIMEOUT_MS',
      'EMPLOYEE_DB_FILE', 'EMPLOYEE_PORT', 'EMPLOYEE_HOST', 'EMPLOYEE_SERVICE_URL', 'EMPLOYEE_SERVICE_TIMEOUT_MS',
      'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST', 'LEAVE_SERVICE_URL', 'LEAVE_SERVICE_TIMEOUT_MS',
      'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT', 'ATTENDANCE_HOST', 'ATTENDANCE_SERVICE_URL', 'ATTENDANCE_SERVICE_TIMEOUT_MS',
      'PAYROLL_DB_FILE', 'PAYROLL_PORT', 'PAYROLL_HOST', 'PAYROLL_SERVICE_URL', 'PAYROLL_SERVICE_TIMEOUT_MS',
    ]),
    EMAIL_PORT: String(emailPort),
    EMAIL_HOST: emailHost,
    EMAIL_SERVICE_URL: emailUrl,
  });
  const emailExit = trackExit(email, 'Email Service');
  let config: ChildProcess | undefined;
  let configExit: Promise<ExitResult> | undefined;
  let identity: ChildProcess | undefined;
  let identityExit: Promise<ExitResult> | undefined;
  let faceService: ChildProcess | undefined;
  let employee: ChildProcess | undefined;
  let employeeExit: Promise<ExitResult> | undefined;
  let leave: ChildProcess | undefined;
  let leaveExit: Promise<ExitResult> | undefined;
  let attendance: ChildProcess | undefined;
  let attendanceExit: Promise<ExitResult> | undefined;
  let payroll: ChildProcess | undefined;
  let payrollExit: Promise<ExitResult> | undefined;
  let core: ChildProcess | undefined;
  let coreExit: Promise<ExitResult> | undefined;
  let gateway: ChildProcess | undefined;
  let gatewayExit: Promise<ExitResult> | undefined;
  let requestedExitCode: number | undefined;
  const stop = (signal: NodeJS.Signals) => {
    if (gateway && gateway.exitCode === null) gateway.kill(signal);
    if (core && core.exitCode === null) core.kill(signal);
    if (identity && identity.exitCode === null) identity.kill(signal);
    if (faceService && faceService.exitCode === null) faceService.kill(signal);
    if (employee && employee.exitCode === null) employee.kill(signal);
    if (leave && leave.exitCode === null) leave.kill(signal);
    if (attendance && attendance.exitCode === null) attendance.kill(signal);
    if (payroll && payroll.exitCode === null) payroll.kill(signal);
    if (config && config.exitCode === null) config.kill(signal);
    if (email.exitCode === null) email.kill(signal);
  };
  const onSignal = (signal: NodeJS.Signals) => {
    requestedExitCode = signal === 'SIGINT' ? 130 : 143;
    stop(signal);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    await waitForService(new URL('/health', emailUrl).toString(), 'Email Service', emailExit);
    config = startNode('config-main.js', {
      ...withoutEnv(process.env, [
        'DB_FILE', 'JWT_SECRET', 'APP_URL', 'CORE_PORT', 'CORE_HOST', 'CORE_SERVICE_URL',
        'EMAIL_DB_FILE', 'EMAIL_PORT', 'EMAIL_HOST', 'EMAIL_SERVICE_URL',
        'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
        'PORT', 'GATEWAY_HOST', 'GATEWAY_TRUST_PROXY', 'GATEWAY_TIMEOUT_MS',
        'IDENTITY_DB_FILE', 'IDENTITY_PORT', 'IDENTITY_HOST', 'IDENTITY_SERVICE_URL', 'IDENTITY_SERVICE_TIMEOUT_MS',
        'EMPLOYEE_DB_FILE', 'EMPLOYEE_PORT', 'EMPLOYEE_HOST', 'EMPLOYEE_SERVICE_URL', 'EMPLOYEE_SERVICE_TIMEOUT_MS',
        'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST', 'LEAVE_SERVICE_URL', 'LEAVE_SERVICE_TIMEOUT_MS',
        'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT', 'ATTENDANCE_HOST', 'ATTENDANCE_SERVICE_URL', 'ATTENDANCE_SERVICE_TIMEOUT_MS',
        'PAYROLL_DB_FILE', 'PAYROLL_PORT', 'PAYROLL_HOST', 'PAYROLL_SERVICE_URL', 'PAYROLL_SERVICE_TIMEOUT_MS',
      ]),
      CONFIG_PORT: String(configPort),
      CONFIG_HOST: configHost,
      CONFIG_SERVICE_URL: configUrl,
      INTERNAL_SERVICE_TOKEN: internalToken,
    });
    configExit = trackExit(config, 'Config Service');
    await waitForService(new URL('/health', configUrl).toString(), 'Config Service', configExit);
    employee = startNode('employee-main.js', {
      ...withoutEnv(process.env, [
        'DB_FILE', 'JWT_SECRET', 'APP_URL', 'CORE_PORT', 'CORE_HOST', 'CORE_SERVICE_URL',
        'EMAIL_DB_FILE', 'EMAIL_PORT', 'EMAIL_HOST', 'EMAIL_SERVICE_URL',
        'CONFIG_DB_FILE', 'CONFIG_PORT', 'CONFIG_HOST', 'CONFIG_SERVICE_URL',
        'IDENTITY_DB_FILE', 'IDENTITY_PORT', 'IDENTITY_HOST', 'IDENTITY_SERVICE_URL',
        'PORT', 'GATEWAY_HOST', 'GATEWAY_TRUST_PROXY', 'GATEWAY_TIMEOUT_MS',
        'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
        'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT', 'ATTENDANCE_HOST', 'ATTENDANCE_SERVICE_URL', 'ATTENDANCE_SERVICE_TIMEOUT_MS',
        'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST', 'LEAVE_SERVICE_URL', 'LEAVE_SERVICE_TIMEOUT_MS',
        'PAYROLL_DB_FILE', 'PAYROLL_PORT', 'PAYROLL_HOST', 'PAYROLL_SERVICE_URL', 'PAYROLL_SERVICE_TIMEOUT_MS',
      ]),
      EMPLOYEE_PORT: String(employeePort),
      EMPLOYEE_HOST: employeeHost,
      INTERNAL_SERVICE_TOKEN: internalToken,
    });
    employeeExit = trackExit(employee, 'Employee Service');
    await waitForService(new URL('/health', employeeUrl).toString(), 'Employee Service', employeeExit);
    leave = startNode('leave-main.js', {
      ...withoutEnv(process.env, [
        'DB_FILE', 'JWT_SECRET', 'APP_URL', 'CORE_PORT', 'CORE_HOST', 'CORE_SERVICE_URL',
        'EMAIL_DB_FILE', 'EMAIL_PORT', 'EMAIL_HOST', 'EMAIL_SERVICE_URL',
        'CONFIG_DB_FILE', 'CONFIG_PORT', 'CONFIG_HOST', 'CONFIG_SERVICE_URL', 'CONFIG_SERVICE_TIMEOUT_MS',
        'IDENTITY_DB_FILE', 'IDENTITY_PORT', 'IDENTITY_HOST', 'IDENTITY_SERVICE_URL',
        'EMPLOYEE_DB_FILE', 'EMPLOYEE_PORT', 'EMPLOYEE_HOST', 'EMPLOYEE_SERVICE_URL',
        'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT', 'ATTENDANCE_HOST', 'ATTENDANCE_SERVICE_URL',
        'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST', 'LEAVE_SERVICE_URL', 'LEAVE_SERVICE_TIMEOUT_MS',
        'PAYROLL_DB_FILE', 'PAYROLL_PORT', 'PAYROLL_HOST', 'PAYROLL_SERVICE_URL', 'PAYROLL_SERVICE_TIMEOUT_MS',
        'PORT', 'GATEWAY_HOST', 'GATEWAY_TRUST_PROXY', 'GATEWAY_TIMEOUT_MS',
        'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
      ]),
      LEAVE_PORT: String(leavePort),
      LEAVE_HOST: leaveHost,
      LEAVE_SERVICE_URL: leaveUrl,
      LEAVE_SERVICE_TIMEOUT_MS: process.env.LEAVE_SERVICE_TIMEOUT_MS ?? '3000',
      INTERNAL_SERVICE_TOKEN: internalToken,
    });
    leaveExit = trackExit(leave, 'Leave Service');
    await waitForService(new URL('/health', leaveUrl).toString(), 'Leave Service', leaveExit);
    attendance = startNode('attendance-main.js', {
      ...withoutEnv(process.env, [
        'DB_FILE', 'JWT_SECRET', 'APP_URL', 'CORE_PORT', 'CORE_HOST', 'CORE_SERVICE_URL',
        'PORT', 'GATEWAY_HOST', 'GATEWAY_TRUST_PROXY',
        'GATEWAY_TIMEOUT_MS', 'EMAIL_DB_FILE', 'EMAIL_PORT', 'EMAIL_HOST', 'EMAIL_SERVICE_URL',
        'CONFIG_DB_FILE', 'CONFIG_PORT', 'CONFIG_HOST', 'IDENTITY_DB_FILE', 'IDENTITY_PORT',
        'IDENTITY_HOST', 'IDENTITY_SERVICE_URL', 'EMPLOYEE_DB_FILE', 'EMPLOYEE_PORT',
        'EMPLOYEE_HOST', 'EMPLOYEE_SERVICE_URL', 'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT',
        'ATTENDANCE_HOST', 'ATTENDANCE_SERVICE_URL', 'ATTENDANCE_SERVICE_TIMEOUT_MS',
        'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST', 'LEAVE_SERVICE_URL', 'LEAVE_SERVICE_TIMEOUT_MS',
        'PAYROLL_DB_FILE', 'PAYROLL_PORT', 'PAYROLL_HOST', 'PAYROLL_SERVICE_URL', 'PAYROLL_SERVICE_TIMEOUT_MS',
        'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
      ]),
      ATTENDANCE_PORT: String(attendancePort),
      ATTENDANCE_HOST: attendanceHost,
      ATTENDANCE_SERVICE_URL: attendanceUrl,
      ATTENDANCE_SERVICE_TIMEOUT_MS: process.env.ATTENDANCE_SERVICE_TIMEOUT_MS ?? '3000',
      CONFIG_SERVICE_URL: configUrl,
      LEAVE_SERVICE_URL: leaveUrl,
      LEAVE_SERVICE_TIMEOUT_MS: process.env.LEAVE_SERVICE_TIMEOUT_MS ?? '3000',
      INTERNAL_SERVICE_TOKEN: internalToken,
    });
    attendanceExit = trackExit(attendance, 'Attendance Service');
    await waitForService(new URL('/health', attendanceUrl).toString(), 'Attendance Service', attendanceExit);
    payroll = startNode('payroll-main.js', {
      ...withoutEnv(process.env, [
        'DB_FILE', 'JWT_SECRET', 'APP_URL', 'CORE_PORT', 'CORE_HOST', 'CORE_SERVICE_URL',
        'PORT', 'GATEWAY_HOST', 'GATEWAY_TRUST_PROXY', 'GATEWAY_TIMEOUT_MS',
        'EMAIL_DB_FILE', 'EMAIL_PORT', 'EMAIL_HOST', 'EMAIL_SERVICE_URL', 'EMAIL_SERVICE_TIMEOUT_MS',
        'NOTIFICATION_SERVICE_TIMEOUT_MS', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
        'CONFIG_DB_FILE', 'CONFIG_PORT', 'CONFIG_HOST', 'IDENTITY_DB_FILE', 'IDENTITY_PORT', 'IDENTITY_HOST',
        'IDENTITY_SERVICE_URL', 'IDENTITY_SERVICE_TIMEOUT_MS',
        'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST', 'LEAVE_SERVICE_URL',
        'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT', 'ATTENDANCE_HOST', 'ATTENDANCE_SERVICE_URL',
      ]),
      PAYROLL_PORT: String(payrollPort),
      PAYROLL_HOST: payrollHost,
      PAYROLL_SERVICE_URL: payrollUrl,
      PAYROLL_SERVICE_TIMEOUT_MS: process.env.PAYROLL_SERVICE_TIMEOUT_MS ?? '3000',
      CONFIG_SERVICE_URL: configUrl,
      EMPLOYEE_SERVICE_URL: employeeUrl,
      ATTENDANCE_SERVICE_URL: attendanceUrl,
      LEAVE_SERVICE_URL: leaveUrl,
      INTERNAL_SERVICE_TOKEN: internalToken,
    });
    payrollExit = trackExit(payroll, 'Payroll Service');
    await waitForService(new URL('/health', payrollUrl).toString(), 'Payroll Service', payrollExit);
    identity = startNode('identity-main.js', {
      ...withoutEnv(process.env, [
        'DB_FILE', 'EMAIL_DB_FILE', 'CONFIG_DB_FILE', 'PORT', 'GATEWAY_HOST',
        'EMAIL_PORT', 'EMAIL_HOST', 'CONFIG_PORT', 'CONFIG_HOST',
        'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
        'GATEWAY_TRUST_PROXY', 'GATEWAY_TIMEOUT_MS',
        'EMPLOYEE_DB_FILE', 'EMPLOYEE_PORT', 'EMPLOYEE_HOST', 'EMPLOYEE_SERVICE_URL', 'EMPLOYEE_SERVICE_TIMEOUT_MS',
        'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT', 'ATTENDANCE_HOST', 'ATTENDANCE_SERVICE_URL', 'ATTENDANCE_SERVICE_TIMEOUT_MS',
        'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST', 'LEAVE_SERVICE_URL', 'LEAVE_SERVICE_TIMEOUT_MS',
        'PAYROLL_DB_FILE', 'PAYROLL_PORT', 'PAYROLL_HOST', 'PAYROLL_SERVICE_URL', 'PAYROLL_SERVICE_TIMEOUT_MS',
      ]),
      IDENTITY_PORT: String(identityPort),
      IDENTITY_HOST: identityHost,
      IDENTITY_SERVICE_URL: identityUrl,
      EMAIL_SERVICE_URL: emailUrl,
      CORE_SERVICE_URL: coreUrl,
      INTERNAL_SERVICE_TOKEN: internalToken,
      EMPLOYEE_SERVICE_URL: employeeUrl,
    });
    identityExit = trackExit(identity, 'Identity Service');
    await waitForService(new URL('/health', identityUrl).toString(), 'Identity Service', identityExit);
    faceService = startFaceService({
      ...process.env,
      FACE_SERVICE_HOST: faceHost,
      FACE_SERVICE_PORT: String(facePort),
    });
    const faceServiceExit = trackExit(faceService, 'Face Service');
    await waitForService(
      new URL('/health', faceUrl).toString(),
      'Face Service',
      faceServiceExit,
      60000,
      15000,
    );
    await assertFaceServiceAuthorized(faceUrl, internalToken);
    core = startNode('main.js', {
      ...withoutEnv(process.env, [
        'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'EMAIL_DB_FILE',
        'EMAIL_PORT', 'EMAIL_HOST', 'GATEWAY_HOST', 'GATEWAY_TRUST_PROXY', 'GATEWAY_TIMEOUT_MS',
        'CONFIG_DB_FILE', 'CONFIG_PORT', 'CONFIG_HOST',
        'JWT_SECRET', 'IDENTITY_DB_FILE', 'IDENTITY_PORT', 'IDENTITY_HOST',
        'EMPLOYEE_DB_FILE', 'EMPLOYEE_PORT', 'EMPLOYEE_HOST',
        'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT', 'ATTENDANCE_HOST',
        'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST',
        'PAYROLL_DB_FILE', 'PAYROLL_PORT', 'PAYROLL_HOST',
      ]),
      CORE_PORT: String(corePort),
      CORE_HOST: coreHost,
      EMAIL_SERVICE_URL: emailUrl,
      CONFIG_SERVICE_URL: configUrl,
      IDENTITY_SERVICE_URL: identityUrl,
      EMPLOYEE_SERVICE_URL: employeeUrl,
      LEAVE_SERVICE_URL: leaveUrl,
      ATTENDANCE_SERVICE_URL: attendanceUrl,
      PAYROLL_SERVICE_URL: payrollUrl,
      PAYROLL_SERVICE_TIMEOUT_MS: process.env.PAYROLL_SERVICE_TIMEOUT_MS ?? '3000',
      INTERNAL_SERVICE_TOKEN: internalToken,
    });
    coreExit = trackExit(core, 'Core Service');
    await waitForService(new URL('/health', coreUrl).toString(), 'Core Service', coreExit);
    gateway = startNode('gateway-main.js', {
      ...withoutEnv(process.env, [
        'DB_FILE', 'EMAIL_DB_FILE', 'JWT_SECRET', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE',
        'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'APP_URL', 'EMAIL_PORT', 'EMAIL_HOST',
        'EMAIL_SERVICE_URL', 'EMAIL_SERVICE_TIMEOUT_MS',
        'CONFIG_DB_FILE', 'CONFIG_PORT', 'CONFIG_HOST', 'CONFIG_SERVICE_URL', 'CONFIG_SERVICE_TIMEOUT_MS',
        'IDENTITY_DB_FILE', 'IDENTITY_PORT', 'IDENTITY_HOST',
        'EMPLOYEE_DB_FILE', 'EMPLOYEE_PORT', 'EMPLOYEE_HOST', 'EMPLOYEE_SERVICE_URL', 'EMPLOYEE_SERVICE_TIMEOUT_MS',
        'ATTENDANCE_DB_FILE', 'ATTENDANCE_PORT', 'ATTENDANCE_HOST', 'ATTENDANCE_SERVICE_URL', 'ATTENDANCE_SERVICE_TIMEOUT_MS',
        'LEAVE_DB_FILE', 'LEAVE_PORT', 'LEAVE_HOST', 'LEAVE_SERVICE_URL', 'LEAVE_SERVICE_TIMEOUT_MS',
        'PAYROLL_DB_FILE', 'PAYROLL_PORT', 'PAYROLL_HOST', 'PAYROLL_SERVICE_URL', 'PAYROLL_SERVICE_TIMEOUT_MS',
      ]),
      CORE_SERVICE_URL: coreUrl,
      IDENTITY_SERVICE_URL: identityUrl,
      SERVICE_STATUS_URLS: JSON.stringify({ email: emailUrl, config: configUrl, identity: identityUrl, employee: employeeUrl, leave: leaveUrl, attendance: attendanceUrl, payroll: payrollUrl, core: coreUrl }),
      PORT: process.env.PORT ?? '3000',
    });
    gatewayExit = trackExit(gateway, 'API Gateway');
    const managed = [
      { name: 'email', file: 'email-main.js', port: emailPort, host: emailHost, url: emailUrl, child: email },
      { name: 'config', file: 'config-main.js', port: configPort, host: configHost, url: configUrl, child: config! },
      { name: 'employee', file: 'employee-main.js', port: employeePort, host: employeeHost, url: employeeUrl, child: employee! },
      { name: 'leave', file: 'leave-main.js', port: leavePort, host: leaveHost, url: leaveUrl, child: leave! },
      { name: 'attendance', file: 'attendance-main.js', port: attendancePort, host: attendanceHost, url: attendanceUrl, child: attendance! },
      { name: 'payroll', file: 'payroll-main.js', port: payrollPort, host: payrollHost, url: payrollUrl, child: payroll! },
      { name: 'identity', file: 'identity-main.js', port: identityPort, host: identityHost, url: identityUrl, child: identity! },
      { name: 'face', file: 'run.py', port: facePort, host: faceHost, url: faceUrl, child: faceService! },
      { name: 'core', file: 'main.js', port: corePort, host: coreHost, url: coreUrl, child: core! },
      { name: 'gateway', file: 'gateway-main.js', port: Number(process.env.PORT ?? 3000), host: process.env.GATEWAY_HOST ?? '127.0.0.1', url: `http://${process.env.GATEWAY_HOST ?? '127.0.0.1'}:${process.env.PORT ?? 3000}`, child: gateway! },
    ];
    const restartLimit = Math.max(1, Number(process.env.LAUNCHER_MAX_RESTARTS ?? 3));
    const restartWindowMs = Math.max(1000, Number(process.env.LAUNCHER_RESTART_WINDOW_MS ?? 60000));
    const healthIntervalMs = Math.max(500, Number(process.env.LAUNCHER_HEALTH_INTERVAL_MS ?? 2000));
    const restarts = new Map<string, number[]>();
    let shuttingDown = false;
    const restartOne = async (service: typeof managed[number]) => {
      const now = Date.now();
      const attempts = (restarts.get(service.name) ?? []).filter((time) => now - time < restartWindowMs);
      if (attempts.length >= restartLimit) {
        console.error(JSON.stringify({ event: 'service_restart_limit', service: service.name, attempts: attempts.length }));
        restarts.set(service.name, attempts);
        return;
      }
      attempts.push(now);
      restarts.set(service.name, attempts);
      const waitMs = Math.min(5000, 250 * (2 ** (attempts.length - 1)));
      await delay(waitMs);
      if (shuttingDown) return;
      if (service.name === 'face' && service.child.exitCode === null && !service.child.signalCode) {
        const previous = service.child;
        previous.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          if (previous.exitCode !== null || previous.signalCode) {
            resolve();
            return;
          }
          const timeout = setTimeout(resolve, 5000);
          timeout.unref();
          previous.once('exit', () => {
            clearTimeout(timeout);
            resolve();
          });
        });
        if (previous.exitCode === null && !previous.signalCode) {
          console.error(JSON.stringify({ event: 'service_restart_stop_timeout', service: service.name }));
          return;
        }
      }
      const portKey = service.name === 'gateway' ? 'PORT' : service.name === 'face' ? 'FACE_SERVICE_PORT' : `${service.name.toUpperCase()}_PORT`;
      const hostKey = service.name === 'gateway' ? 'GATEWAY_HOST' : service.name === 'face' ? 'FACE_SERVICE_HOST' : `${service.name.toUpperCase()}_HOST`;
      const child = service.name === 'face'
        ? startFaceService({
          ...process.env,
          [portKey]: String(service.port),
          [hostKey]: service.host,
          INTERNAL_SERVICE_TOKEN: internalToken,
        })
        : startNode(service.file, {
        ...process.env,
        [portKey]: String(service.port),
        [hostKey]: service.host,
        INTERNAL_SERVICE_TOKEN: internalToken,
      });
      service.child = child;
      if (service.name === 'face') faceService = child;
      console.error(JSON.stringify({ event: 'service_restart', service: service.name, attempt: attempts.length, delay_ms: waitMs }));
    };
    const monitor = async () => {
      while (!shuttingDown) {
        for (const service of managed) {
          if (service.child.exitCode !== null || service.child.signalCode) {
            await restartOne(service);
            continue;
          }
          try {
            const response = await fetch(new URL('/health', service.url), { signal: AbortSignal.timeout(1000) });
            if (!response.ok) await restartOne(service);
            else if (service.name === 'face') {
              const internalResponse = await fetch(new URL('/internal/v1/health', service.url), {
                headers: { 'X-Internal-Service-Token': internalToken },
                signal: AbortSignal.timeout(1000),
              });
              await internalResponse.body?.cancel();
              if (!internalResponse.ok) await restartOne(service);
            }
          } catch {
            if (service.name === 'face' || service.child.exitCode !== null) await restartOne(service);
          }
        }
        await delay(healthIntervalMs);
      }
    };
    const monitorPromise = monitor();
    await new Promise<void>((resolve) => {
      const finish = () => { shuttingDown = true; resolve(); };
      if (requestedExitCode !== undefined) finish();
      else {
        process.once('SIGINT', finish);
        process.once('SIGTERM', finish);
      }
    });
    await monitorPromise;
    stop('SIGTERM');
    process.exitCode = requestedExitCode ?? 0;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    if (gateway && gateway.exitCode === null) gateway.kill('SIGTERM');
    if (core && core.exitCode === null) core.kill('SIGTERM');
    if (identity && identity.exitCode === null) identity.kill('SIGTERM');
    if (faceService && faceService.exitCode === null) faceService.kill('SIGTERM');
    if (employee && employee.exitCode === null) employee.kill('SIGTERM');
    if (leave && leave.exitCode === null) leave.kill('SIGTERM');
    if (attendance && attendance.exitCode === null) attendance.kill('SIGTERM');
    if (payroll && payroll.exitCode === null) payroll.kill('SIGTERM');
    if (config && config.exitCode === null) config.kill('SIGTERM');
    if (email.exitCode === null) email.kill('SIGTERM');
  }
}

function trackExit(child: ChildProcess, name: string) {
  return new Promise<ExitResult>((resolve) => {
    child.once('error', (error) => {
      console.error(`Could not start ${name}: ${error.message}`);
      resolve({ code: 1, signal: null });
    });
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

if (require.main === module) {
  run().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
