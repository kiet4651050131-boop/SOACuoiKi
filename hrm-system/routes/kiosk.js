const router = require('express').Router();
const crypto = require('crypto');
const { db, audit, notifyUser } = require('../db');
const { auth, need, wrap } = require('../middleware');
const { employeeByEmail, employeeById } = require('../employee-client');
const { usersByRoles, userByEmail } = require('../identity-client');
const { callFaceService } = require('../face-service-client');
const kioskProof = require('../kiosk-proof');

router.use(auth);

const APPROVED = 'approved';
const REJECTED = 'rejected';
const MAX_FRAME_DATA_URL_LENGTH = 410000;

db.exec(`CREATE TABLE IF NOT EXISTS kiosk_challenges (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
  nonce_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER, action TEXT NOT NULL DEFAULT ''
); CREATE INDEX IF NOT EXISTS idx_kiosk_challenge_user ON kiosk_challenges(user_id, expires_at);`);
const challengeColumns = db.prepare('PRAGMA table_info(kiosk_challenges)').all().map((column) => column.name);
if (!challengeColumns.includes('action')) db.exec("ALTER TABLE kiosk_challenges ADD COLUMN action TEXT NOT NULL DEFAULT ''");

const attempts = new Map();
const now = () => Date.now();
function rateLimit(user, ip) {
  const key = `${user.id}:${String(ip || '')}`; const t = now(); const row = attempts.get(key) || { start: t, count: 0 };
  if (t - row.start > 60_000) { row.start = t; row.count = 0; }
  row.count += 1; attempts.set(key, row);
  if (row.count > 20) throw Object.assign(new Error('Bạn thao tác kiosk quá nhiều lần, hãy thử lại sau một phút'), { statusCode: 429 });
}
function registrationNetworkAllowed(req) {
  const configured = String(process.env.FACE_REGISTRATION_IPS || '').split(',').map((value) => value.trim()).filter(Boolean);
  if (!configured.length) return true;
  const ip = String(req.ip || '').replace(/^::ffff:/, '');
  return configured.includes(ip) || configured.includes(req.ip);
}
function faceFrames(input) {
  if (!Array.isArray(input) || input.length !== 3
    || input.some((frame) => typeof frame !== 'string'
      || frame.length > MAX_FRAME_DATA_URL_LENGTH
      || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(frame))) {
    throw Object.assign(new Error('Cần gửi đúng 3 ảnh JPEG hợp lệ'), { statusCode: 400, code: 'INVALID_FACE_FRAMES' });
  }
  return input;
}
function rejectUnknownFields(body, allowed) {
  const unknown = Object.keys(body || {}).filter((key) => !allowed.includes(key));
  if (unknown.length) {
    throw Object.assign(new Error('Yêu cầu chứa trường không được hỗ trợ'), { statusCode: 400, code: 'INVALID_REQUEST' });
  }
}
async function ownEmployee(req) { return employeeByEmail(req.user.email); }
function publicProfile(profile) {
  const { user_id, ...safeProfile } = profile;
  return safeProfile;
}
async function profileForEmployee(employeeId) {
  try {
    return await callFaceService(`/internal/v1/profiles/${encodeURIComponent(employeeId)}`);
  } catch (error) {
    if (error.statusCode === 404) return null;
    throw error;
  }
}

router.get('/face', wrap(async (req, res) => {
  const employee = await ownEmployee(req);
  if (!employee) return res.status(404).json({ error: 'Tài khoản chưa có hồ sơ nhân viên' });
  const profile = await profileForEmployee(employee.id);
  if (!profile) return res.json({ employee_id: employee.id, enrolled: false, status: 'not_registered' });
  res.json({ ...publicProfile(profile), employee_id: employee.id, enrolled: true, requires_reenrollment: false });
}));

router.get('/faces', need('admin', 'hr'), wrap(async (_req, res) => {
  const profiles = await callFaceService('/internal/v1/profiles');
  const employees = await Promise.all(profiles.map((profile) => employeeById(profile.employee_id)));
  res.json(profiles.flatMap((profile, index) => {
    const employee = employees[index];
    if (!employee) return [];
    return [{
      ...publicProfile(profile),
      possible_duplicate_with: [],
      employee: { id: employee.id, code: employee.code, name: employee.name, department: employee.department || '' },
    }];
  }));
}));

router.get('/faces/:employeeId/image', need('admin', 'hr'), wrap(async (req, res) => {
  const employeeId = Number(req.params.employeeId);
  if (!Number.isSafeInteger(employeeId) || employeeId < 1) return res.status(400).json({ error: 'Mã nhân viên không hợp lệ' });
  const image = await callFaceService(`/internal/v1/enrollments/${employeeId}/image`);
  audit(req.user, `Xem ảnh khuôn mặt chờ duyệt của nhân viên #${employeeId}`);
  res.json(image);
}));

router.post('/challenge', wrap(async (req, res) => {
  rateLimit(req.user, req.ip);
  rejectUnknownFields(req.body, ['action']);
  const action = String(req.body?.action || '');
  if (!['check-in', 'check-out'].includes(action)) return res.status(400).json({ error: 'Hành động kiosk không hợp lệ' });
  const employee = await ownEmployee(req);
  if (!employee) return res.status(404).json({ error: 'Không tìm thấy nhân viên' });
  const id = crypto.randomBytes(18).toString('base64url');
  const nonce = crypto.randomBytes(32).toString('base64url');
  const expiresAt = now() + 120_000;
  db.prepare('INSERT INTO kiosk_challenges(id,user_id,employee_id,nonce_hash,expires_at,action) VALUES (?,?,?,?,?,?)')
    .run(id, req.user.id, employee.id, crypto.createHash('sha256').update(nonce).digest('hex'), expiresAt, action);
  res.json({ challenge_id: id, nonce, expires_at: new Date(expiresAt).toISOString() });
}));

router.post('/enroll', wrap(async (req, res) => {
  rateLimit(req.user, req.ip);
  rejectUnknownFields(req.body, ['consent', 'frames']);
  if (!registrationNetworkAllowed(req)) return res.status(403).json({ error: 'Chỉ được đăng ký khuôn mặt từ mạng văn phòng' });
  if (req.body?.consent !== true) return res.status(400).json({ error: 'Cần xác nhận đồng ý xử lý dữ liệu khuôn mặt' });
  const employee = await ownEmployee(req);
  if (!employee) return res.status(404).json({ error: 'Tài khoản chưa có hồ sơ nhân viên' });
  if (employee.status === 'Nghỉ việc') return res.status(403).json({ error: 'Nhân viên nghỉ việc không được đăng ký khuôn mặt' });
  const result = await callFaceService('/internal/v1/enroll', {
    method: 'POST',
    body: {
      employee_id: employee.id,
      user_id: req.user.id,
      frames: faceFrames(req.body?.frames),
      consent: true,
      enrolled_by: req.user.email,
    },
  });
  audit(req.user, `Gửi đăng ký khuôn mặt ${employee.code || employee.id}`);
  res.status(201).json({ ok: true, employee_id: employee.id, status: result.status });
}));

router.post('/faces/:employeeId/re-enroll-request', wrap(async (req, res) => {
  rejectUnknownFields(req.body, ['reason']);
  if (!registrationNetworkAllowed(req)) return res.status(403).json({ error: 'Chỉ được đăng ký khuôn mặt từ mạng văn phòng' });
  const employee = await ownEmployee(req);
  if (!employee || Number(req.params.employeeId) !== Number(employee.id)) {
    return res.status(403).json({ error: 'Không được yêu cầu đăng ký lại cho tài khoản khác' });
  }
  const reason = String(req.body?.reason || '').trim();
  if (!reason) return res.status(400).json({ error: 'Lý do đăng ký lại là bắt buộc' });
  const result = await callFaceService(`/internal/v1/profiles/${employee.id}/re-enroll-request`, {
    method: 'POST',
    body: { user_id: req.user.id, reason },
  });
  const reviewers = await usersByRoles(['admin', 'hr']);
  reviewers.forEach((user) => notifyUser(
    user.id,
    'Yêu cầu đăng ký lại khuôn mặt',
    `${req.user.email} yêu cầu đăng ký lại khuôn mặt. Lý do: ${reason}`,
    '/kiosk',
  ));
  audit(req.user, `Yêu cầu đăng ký lại khuôn mặt ${employee.code || employee.id}`);
  res.status(201).json(result);
}));

router.put('/faces/:employeeId', need('admin', 'hr'), wrap(async (req, res) => {
  const employeeId = Number(req.params.employeeId);
  if (!Number.isSafeInteger(employeeId) || employeeId < 1) return res.status(400).json({ error: 'Mã nhân viên không hợp lệ' });
  const targetEmployee = await employeeById(employeeId);
  if (targetEmployee?.email === req.user.email) {
    const admins = await usersByRoles(['admin']);
    const allowed = req.user.role === 'admin' && admins.length === 1;
    if (!allowed) return res.status(403).json({ error: 'Người duyệt không được duyệt khuôn mặt của chính mình' });
    audit(req.user, `WARNING: Admin duyệt khuôn mặt của chính mình #${employeeId}`);
  }
  const status = String(req.body?.status || '');
  if (status === 'reopen') {
    const result = await callFaceService(`/internal/v1/profiles/${employeeId}/reopen`, { method: 'PUT' });
    const account = targetEmployee ? await userByEmail(targetEmployee.email) : null;
    if (account) notifyUser(account.id, 'Đã mở đăng ký lại khuôn mặt', 'Bạn có thể chụp và gửi mẫu khuôn mặt mới để HR/Admin duyệt.', '/kiosk');
    audit(req.user, `Mở quyền đăng ký lại khuôn mặt #${employeeId}`);
    return res.json(result);
  }
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Trạng thái duyệt không hợp lệ' });
  const reason = String(req.body?.reason || '').trim();
  if (status === 'rejected' && !reason) return res.status(400).json({ error: 'Từ chối phải có lý do' });
  const result = await callFaceService(`/internal/v1/enrollments/${employeeId}/decision`, {
    method: 'PUT',
    body: {
      status,
      decided_by: req.user.email,
      decided_role: req.user.role,
      reason,
    },
  });
  if (status === 'approved') {
    const account = targetEmployee ? await userByEmail(targetEmployee.email) : null;
    if (account) notifyUser(account.id, 'Khuôn mặt mới đã được duyệt', 'Mẫu khuôn mặt mới đã được cập nhật và có thể dùng để chấm công.', '/kiosk');
    audit(req.user, `Duyệt khuôn mặt #${employeeId}; ảnh đại diện đã xóa`);
    return res.json({ ok: true, status: APPROVED });
  }
  const account = targetEmployee ? await userByEmail(targetEmployee.email) : null;
  if (account) notifyUser(account.id, 'Đăng ký khuôn mặt bị từ chối', reason, '/kiosk');
  audit(req.user, `Từ chối khuôn mặt #${employeeId}; ảnh đại diện đã xóa`);
  res.json({ ...result, status: REJECTED, reason });
}));

router.post('/verify', wrap(async (req, res) => {
  rateLimit(req.user, req.ip);
  rejectUnknownFields(req.body, ['challenge_id', 'nonce', 'action', 'frames']);
  const challenge = db.prepare('SELECT * FROM kiosk_challenges WHERE id=? AND user_id=?')
    .get(String(req.body?.challenge_id || ''), req.user.id);
  if (!challenge || challenge.used_at || Number(challenge.expires_at) < now()) {
    return res.status(400).json({ error: 'Challenge không hợp lệ hoặc đã hết hạn' });
  }
  if (crypto.createHash('sha256').update(String(req.body?.nonce || '')).digest('hex') !== challenge.nonce_hash) {
    return res.status(400).json({ error: 'Nonce không hợp lệ' });
  }
  const consumed = db.prepare('UPDATE kiosk_challenges SET used_at=? WHERE id=? AND used_at IS NULL')
    .run(now(), challenge.id);
  if (!consumed.changes) return res.status(400).json({ error: 'Challenge không hợp lệ hoặc đã được sử dụng' });
  const action = String(req.body?.action || '');
  if (!['check-in', 'check-out'].includes(action) || action !== challenge.action) {
    return res.status(400).json({ error: 'Hành động không khớp challenge kiosk' });
  }
  const employee = await ownEmployee(req);
  if (!employee || Number(employee.id) !== Number(challenge.employee_id)) {
    return res.status(403).json({ error: 'Challenge không thuộc tài khoản đang đăng nhập' });
  }

  const result = await callFaceService('/internal/v1/verify', {
    method: 'POST',
    body: {
      employee_id: employee.id,
      user_id: req.user.id,
      frames: faceFrames(req.body?.frames),
    },
  });
  const matched = result.verified === true;
  audit(req.user, `Xác minh kiosk ${employee.id}: ${matched ? 'đạt' : 'không đạt'}`);
  const proof = matched
    ? kioskProof.issue({ userId: req.user.id, employeeId: employee.id, action })
    : null;
  res.json({
    ok: matched,
    matched,
    code: matched ? 'FACE_VERIFIED' : 'FACE_CHECK_FAILED',
    ...(proof ? { kiosk_proof: proof } : {}),
  });
}));

module.exports = router;
