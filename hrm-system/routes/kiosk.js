const router = require('express').Router();
const crypto = require('crypto');
const { db, audit, notifyUser } = require('../db');
const { auth, need, wrap } = require('../middleware');
const { employeeByEmail, employeeById } = require('../employee-client');
const { usersByRoles, userByEmail } = require('../identity-client');
const kioskProof = require('../kiosk-proof');

router.use(auth);

const PENDING = 'pending';
const APPROVED = 'approved';
const REJECTED = 'rejected';
const REENROLL_PENDING = 're_enroll_pending';
const DEFAULT_EXPIRY_DAYS = 7;
const MAX_IMAGE_BYTES = 300 * 1024;
const ENROLLMENT_CONSENT = 'Tôi đồng ý để hệ thống xử lý ảnh khuôn mặt. Ảnh chỉ được giữ tạm để HR kiểm tra rồi xóa; hệ thống chỉ lưu vector số đã mã hóa.';

db.exec(`CREATE TABLE IF NOT EXISTS employee_faces (
  employee_id INTEGER PRIMARY KEY,
  descriptor_cipher TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  version INTEGER NOT NULL DEFAULT 1,
  enrolled_by TEXT NOT NULL,
  enrolled_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT
);`);
const faceColumns = db.prepare('PRAGMA table_info(employee_faces)').all().map((column) => column.name);
const addColumn = (name, sql) => { if (!faceColumns.includes(name)) db.exec(`ALTER TABLE employee_faces ADD COLUMN ${sql}`); };
addColumn('samples_cipher', 'samples_cipher TEXT');
addColumn('image_cipher', 'image_cipher TEXT');
addColumn('image_mime', "image_mime TEXT NOT NULL DEFAULT 'image/jpeg'");
addColumn('sample_count', 'sample_count INTEGER NOT NULL DEFAULT 1');
addColumn('consent_text', "consent_text TEXT NOT NULL DEFAULT ''");
addColumn('rejection_reason', "rejection_reason TEXT NOT NULL DEFAULT ''");
addColumn('expires_at', 'expires_at INTEGER');
addColumn('request_type', "request_type TEXT NOT NULL DEFAULT 'initial'");
addColumn('pending_descriptor_cipher', 'pending_descriptor_cipher TEXT');
addColumn('pending_samples_cipher', 'pending_samples_cipher TEXT');
addColumn('reenroll_allowed', 'reenroll_allowed INTEGER NOT NULL DEFAULT 0');
db.exec(`CREATE TABLE IF NOT EXISTS kiosk_challenges (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
  nonce_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
); CREATE INDEX IF NOT EXISTS idx_kiosk_challenge_user ON kiosk_challenges(user_id, expires_at);`);
db.exec(`CREATE TABLE IF NOT EXISTS face_registration_attempts (
  user_id INTEGER NOT NULL, attempt_date TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, attempt_date)
);`);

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
function countDailyRegistrationAttempts(userId) {
  const date = new Date().toISOString().slice(0, 10);
  return { date, row: db.prepare('SELECT attempts FROM face_registration_attempts WHERE user_id=? AND attempt_date=?').get(userId, date) };
}
function faceKey() {
  const configured = String(process.env.FACE_ENCRYPTION_KEY || '');
  if (configured.length < 32) throw Object.assign(new Error('FACE_ENCRYPTION_KEY chưa được cấu hình (tối thiểu 32 ký tự).'), { statusCode: 503, code: 'FACE_ENCRYPTION_KEY_MISSING' });
  return crypto.createHash('sha256').update(configured, 'utf8').digest();
}
function encrypt(value) {
  const iv = crypto.randomBytes(12); const cipher = crypto.createCipheriv('aes-256-gcm', faceKey(), iv);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(value))), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
}
function encryptBuffer(buffer) { return encrypt({ data: Buffer.from(buffer).toString('base64'), mime: 'image/jpeg' }); }
function decrypt(value) {
  const [ivText, tagText, dataText] = String(value).split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', faceKey(), Buffer.from(ivText, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(dataText, 'base64url')), decipher.final()]).toString('utf8'));
}
function descriptor(input) {
  if (!Array.isArray(input) || input.length < 16 || input.length > 1024) throw Object.assign(new Error('Descriptor khuôn mặt không hợp lệ'), { statusCode: 400 });
  const result = input.map(Number);
  if (result.some((value) => !Number.isFinite(value) || Math.abs(value) > 1)) throw Object.assign(new Error('Descriptor khuôn mặt chứa giá trị không hợp lệ'), { statusCode: 400 });
  const length = Math.hypot(...result); if (!length) throw Object.assign(new Error('Descriptor khuôn mặt rỗng'), { statusCode: 400 });
  return result.map((value) => value / length);
}
function averageDescriptors(samples) {
  const vectors = samples.map(descriptor); const length = vectors[0].length;
  if (vectors.some((vector) => vector.length !== length)) throw Object.assign(new Error('Các mẫu khuôn mặt không cùng định dạng'), { statusCode: 400 });
  return descriptor(vectors[0].map((_, index) => vectors.reduce((sum, vector) => sum + vector[index], 0) / vectors.length));
}
function similarity(a, b) { return !Array.isArray(a) || !Array.isArray(b) || a.length !== b.length ? 0 : a.reduce((sum, value, index) => sum + value * b[index], 0); }
function faceThreshold(name, fallback) { const value = Number(process.env[name]); return Number.isFinite(value) ? Math.max(0.5, Math.min(0.999, value)) : fallback; }
function expiryMs() { return Math.max(1, Number(process.env.FACE_REVIEW_EXPIRY_DAYS || DEFAULT_EXPIRY_DAYS)) * 24 * 60 * 60 * 1000; }
function validateImage(value) {
  const match = /^data:(image\/jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(value || ''));
  if (!match) throw Object.assign(new Error('Ảnh đại diện phải là JPEG hợp lệ'), { statusCode: 400 });
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length < 100 || buffer.length > MAX_IMAGE_BYTES || buffer[0] !== 0xff || buffer[1] !== 0xd8) throw Object.assign(new Error('Ảnh đại diện không hợp lệ hoặc quá lớn'), { statusCode: 400 });
  return buffer;
}
function qualityCheck(quality) {
  const q = quality || {};
  if (q.face_count !== undefined && Number(q.face_count) !== 1) throw Object.assign(new Error('Ảnh phải có đúng một khuôn mặt'), { statusCode: 400 });
  if (q.face_width !== undefined && Number(q.face_width) < 80) throw Object.assign(new Error('Khuôn mặt trong ảnh chưa đủ lớn'), { statusCode: 400 });
  if (q.brightness !== undefined && (Number(q.brightness) < 0.18 || Number(q.brightness) > 0.92)) throw Object.assign(new Error('Ảnh chưa đủ sáng hoặc bị quá sáng'), { statusCode: 400 });
}
function findDuplicateFace(employeeId, vector) {
  const rows = db.prepare(`SELECT employee_id, descriptor_cipher, pending_descriptor_cipher FROM employee_faces WHERE employee_id <> ? AND status IN ('pending','approved','re_enroll_pending')`).all(employeeId);
  const threshold = faceThreshold('FACE_DUPLICATE_THRESHOLD', 0.95);
  for (const row of rows) for (const cipher of [row.descriptor_cipher, row.pending_descriptor_cipher].filter(Boolean)) {
    try { if (similarity(vector, decrypt(cipher)) >= threshold) return row.employee_id; } catch (_) { /* stale encrypted data */ }
  }
  return null;
}
async function ownEmployee(req) { return employeeByEmail(req.user.email); }
async function isSingleAdmin() { return (await usersByRoles(['admin'])).length === 1; }
async function cleanupFaces() {
  const rows = db.prepare(`SELECT * FROM employee_faces WHERE status IN ('pending','re_enroll_pending') AND expires_at IS NOT NULL AND expires_at < ?`).all(now());
  for (const row of rows) {
    if (row.status === REENROLL_PENDING && row.descriptor_cipher) db.prepare(`UPDATE employee_faces SET status='approved',image_cipher=NULL,pending_descriptor_cipher=NULL,pending_samples_cipher=NULL,expires_at=NULL WHERE employee_id=?`).run(row.employee_id);
    else db.prepare('DELETE FROM employee_faces WHERE employee_id=?').run(row.employee_id);
  }
  for (const face of db.prepare('SELECT employee_id FROM employee_faces').all()) {
    try { const employee = await employeeById(face.employee_id); if (!employee || employee.status === 'Nghỉ việc') db.prepare('DELETE FROM employee_faces WHERE employee_id=?').run(face.employee_id); } catch (_) { /* retry next interval */ }
  }
}
const cleanupTimer = setInterval(() => cleanupFaces().catch(() => {}), 60_000); if (cleanupTimer.unref) cleanupTimer.unref();

router.get('/face', wrap(async (req, res) => {
  const employee = await ownEmployee(req); if (!employee) return res.status(404).json({ error: 'Tài khoản chưa có hồ sơ nhân viên' });
  const row = db.prepare(`SELECT employee_id,status,version,enrolled_by,enrolled_at,decided_by,decided_at,rejection_reason,expires_at,reenroll_allowed FROM employee_faces WHERE employee_id=?`).get(employee.id);
  res.json({ employee_id: employee.id, enrolled: Boolean(row), ...(row || { status: 'not_registered' }) });
}));
router.get('/faces', need('admin', 'hr'), wrap(async (_req, res) => {
  const rows = db.prepare(`SELECT employee_id,status,version,enrolled_at,expires_at,rejection_reason,request_type FROM employee_faces ORDER BY enrolled_at DESC`).all();
  const result = []; for (const row of rows) { const employee = await employeeById(row.employee_id); if (employee) result.push({ ...row, employee: { id: employee.id, code: employee.code, name: employee.name, department: employee.department || '' } }); }
  res.json(result);
}));
router.get('/faces/:employeeId/image', need('admin', 'hr'), wrap(async (req, res) => {
  const employeeId = Number(req.params.employeeId); const row = db.prepare('SELECT image_cipher FROM employee_faces WHERE employee_id=? AND image_cipher IS NOT NULL').get(employeeId);
  if (!row) return res.status(404).json({ error: 'Ảnh tạm đã được xóa hoặc không tồn tại' });
  const image = decrypt(row.image_cipher); audit(req.user, `Xem ảnh khuôn mặt chờ duyệt của nhân viên #${employeeId}`);
  res.json({ data_url: `data:${image.mime};base64,${image.data}` });
}));
router.post('/challenge', wrap(async (req, res) => {
  rateLimit(req.user, req.ip); const employee = await ownEmployee(req); if (!employee) return res.status(404).json({ error: 'Không tìm thấy nhân viên' });
  const id = crypto.randomBytes(18).toString('base64url'); const nonce = crypto.randomBytes(32).toString('base64url'); const expiresAt = now() + 120_000;
  db.prepare('INSERT INTO kiosk_challenges(id,user_id,employee_id,nonce_hash,expires_at) VALUES (?,?,?,?,?)').run(id, req.user.id, employee.id, crypto.createHash('sha256').update(nonce).digest('hex'), expiresAt);
  res.json({ challenge_id: id, nonce, employee_id: employee.id, expires_at: new Date(expiresAt).toISOString() });
}));

router.post('/enroll', wrap(async (req, res) => {
  rateLimit(req.user, req.ip); faceKey(); if (!registrationNetworkAllowed(req)) return res.status(403).json({ error: 'Chỉ được đăng ký khuôn mặt từ mạng văn phòng' });
  if (req.body?.consent !== true) return res.status(400).json({ error: 'Cần xác nhận đồng ý xử lý dữ liệu khuôn mặt' });
  const employee = await ownEmployee(req); if (!employee) return res.status(404).json({ error: 'Tài khoản chưa có hồ sơ nhân viên' });
  if (employee.status === 'Nghỉ việc') return res.status(403).json({ error: 'Nhân viên nghỉ việc không được đăng ký khuôn mặt' });
  const current = db.prepare('SELECT * FROM employee_faces WHERE employee_id=?').get(employee.id);
  if (current && [PENDING, REENROLL_PENDING].includes(current.status)) return res.status(409).json({ error: 'Hồ sơ đang chờ HR xử lý, không thể đăng ký lần nữa' });
  if (current?.status === APPROVED && !current.reenroll_allowed) return res.status(409).json({ error: 'Khuôn mặt đã được duyệt; hãy gửi yêu cầu đăng ký lại trước' });
  const daily = countDailyRegistrationAttempts(req.user.id);
  if (current?.status === REJECTED && Number(daily.row?.attempts || 0) >= 3) return res.status(429).json({ error: 'Bạn đã vượt quá 3 lần đăng ký khuôn mặt trong ngày' });
  const legacy = Array.isArray(req.body?.descriptor) ? [req.body.descriptor] : null; const samples = Array.isArray(req.body?.samples) ? req.body.samples : legacy;
  if (!samples || samples.length < (legacy ? 1 : 3) || samples.length > 5) return res.status(400).json({ error: 'Cần gửi từ 3 đến 5 mẫu khuôn mặt' });
  const vectors = samples.map(descriptor); const activeVector = averageDescriptors(vectors); const image = req.body?.image ? validateImage(req.body.image) : null;
  if (!legacy && !image) return res.status(400).json({ error: 'Cần gửi ảnh đại diện JPEG để HR đối chiếu' });
  if (req.body?.quality) qualityCheck(req.body.quality);
  const duplicate = findDuplicateFace(employee.id, activeVector); if (duplicate) return res.status(409).json({ error: 'Khuôn mặt này đã được đăng ký cho tài khoản khác; không thể đăng ký trùng', code: 'DUPLICATE_FACE' });
  const reEnroll = current?.status === APPROVED; const submittedAt = new Date().toISOString(); const expiresAt = now() + expiryMs(); const version = Number(current?.version || 0) + 1;
  if (reEnroll) db.prepare(`UPDATE employee_faces SET status=?,pending_descriptor_cipher=?,pending_samples_cipher=?,image_cipher=?,sample_count=?,consent_text=?,enrolled_at=?,expires_at=?,request_type='re_enroll',reenroll_allowed=0 WHERE employee_id=?`).run(REENROLL_PENDING, encrypt(activeVector), encrypt(vectors), image ? encryptBuffer(image) : null, vectors.length, ENROLLMENT_CONSENT, submittedAt, expiresAt, employee.id);
  else db.prepare(`INSERT INTO employee_faces(employee_id,descriptor_cipher,samples_cipher,image_cipher,status,version,enrolled_by,enrolled_at,consent_text,sample_count,expires_at,request_type,rejection_reason,reenroll_allowed) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(employee_id) DO UPDATE SET descriptor_cipher=excluded.descriptor_cipher,samples_cipher=excluded.samples_cipher,image_cipher=excluded.image_cipher,status=excluded.status,version=excluded.version,enrolled_by=excluded.enrolled_by,enrolled_at=excluded.enrolled_at,consent_text=excluded.consent_text,sample_count=excluded.sample_count,expires_at=excluded.expires_at,request_type='initial',rejection_reason='',reenroll_allowed=0,decided_by=NULL,decided_at=NULL`).run(employee.id, encrypt(activeVector), encrypt(vectors), image ? encryptBuffer(image) : null, PENDING, version, req.user.email, submittedAt, ENROLLMENT_CONSENT, vectors.length, expiresAt, 'initial', '', 0);
  db.prepare(`INSERT INTO face_registration_attempts(user_id,attempt_date,attempts) VALUES(?,?,1) ON CONFLICT(user_id,attempt_date) DO UPDATE SET attempts=attempts+1`).run(req.user.id, daily.date);
  audit(req.user, `Gửi đăng ký khuôn mặt ${employee.code || employee.id} (${reEnroll ? 'đăng ký lại' : 'mới'})`); res.status(201).json({ ok: true, employee_id: employee.id, status: reEnroll ? REENROLL_PENDING : PENDING, expires_at: new Date(expiresAt).toISOString() });
}));
router.post('/faces/:employeeId/re-enroll-request', wrap(async (req, res) => {
  if (!registrationNetworkAllowed(req)) return res.status(403).json({ error: 'Chỉ được đăng ký khuôn mặt từ mạng văn phòng' });
  const employee = await ownEmployee(req); if (!employee || Number(req.params.employeeId) !== Number(employee.id)) return res.status(403).json({ error: 'Không được yêu cầu đăng ký lại cho tài khoản khác' });
  const reason = String(req.body?.reason || '').trim(); if (!reason) return res.status(400).json({ error: 'Lý do đăng ký lại là bắt buộc' });
  const row = db.prepare('SELECT * FROM employee_faces WHERE employee_id=?').get(employee.id); if (!row || row.status !== APPROVED) return res.status(409).json({ error: 'Chỉ khuôn mặt đã duyệt mới được yêu cầu đăng ký lại' });
  db.prepare(`UPDATE employee_faces SET status=?,request_type='re_enroll_request',rejection_reason=?,enrolled_at=?,expires_at=?,reenroll_allowed=0 WHERE employee_id=?`).run(REENROLL_PENDING, reason, new Date().toISOString(), now() + expiryMs(), employee.id);
  audit(req.user, `Yêu cầu đăng ký lại khuôn mặt ${employee.code || employee.id}`); res.status(201).json({ ok: true, status: REENROLL_PENDING });
}));
router.put('/faces/:employeeId', need('admin', 'hr'), wrap(async (req, res) => {
  const employeeId = Number(req.params.employeeId); const row = db.prepare('SELECT * FROM employee_faces WHERE employee_id=?').get(employeeId); if (!row) return res.status(404).json({ error: 'Chưa có hồ sơ khuôn mặt' });
  const targetEmployee = await employeeById(employeeId);
  if (targetEmployee?.email === req.user.email) { const allowed = req.user.role === 'admin' && await isSingleAdmin(); if (!allowed) return res.status(403).json({ error: 'Người duyệt không được duyệt khuôn mặt của chính mình' }); audit(req.user, `WARNING: Admin duyệt khuôn mặt của chính mình #${employeeId}`); }
  const status = String(req.body?.status || '');
  if (status === 'reopen') { if (row.status !== REENROLL_PENDING) return res.status(409).json({ error: 'Không có yêu cầu đăng ký lại đang chờ duyệt' }); db.prepare(`UPDATE employee_faces SET status='approved',reenroll_allowed=1,image_cipher=NULL,expires_at=NULL,decided_by=?,decided_at=?,rejection_reason='' WHERE employee_id=?`).run(req.user.email, new Date().toISOString(), employeeId); audit(req.user, `Mở quyền đăng ký lại khuôn mặt #${employeeId}`); return res.json({ ok: true, status: APPROVED, enrollment_open: true }); }
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Trạng thái duyệt không hợp lệ' });
  if (status === REJECTED && !String(req.body?.reason || '').trim()) return res.status(400).json({ error: 'Từ chối phải có lý do' });
  if (status === APPROVED) { const source = row.status === REENROLL_PENDING ? row.pending_descriptor_cipher : row.descriptor_cipher; if (!source) return res.status(409).json({ error: 'Không có vector chờ duyệt' }); db.prepare(`UPDATE employee_faces SET descriptor_cipher=?,samples_cipher=CASE WHEN ?='re_enroll_pending' THEN pending_samples_cipher ELSE samples_cipher END,pending_descriptor_cipher=NULL,pending_samples_cipher=NULL,image_cipher=NULL,status='approved',decided_by=?,decided_at=?,expires_at=NULL,rejection_reason='',reenroll_allowed=0 WHERE employee_id=?`).run(source, row.status, req.user.email, new Date().toISOString(), employeeId); audit(req.user, `Duyệt khuôn mặt #${employeeId}; ảnh đại diện đã xóa`); return res.json({ ok: true, status: APPROVED }); }
  const reason = String(req.body.reason).trim(); if (row.status === REENROLL_PENDING && row.descriptor_cipher) db.prepare(`UPDATE employee_faces SET status='approved',pending_descriptor_cipher=NULL,pending_samples_cipher=NULL,image_cipher=NULL,expires_at=NULL,rejection_reason=?,decided_by=?,decided_at=? WHERE employee_id=?`).run(reason, req.user.email, new Date().toISOString(), employeeId); else db.prepare(`UPDATE employee_faces SET status='rejected',image_cipher=NULL,expires_at=NULL,rejection_reason=?,decided_by=?,decided_at=? WHERE employee_id=?`).run(reason, req.user.email, new Date().toISOString(), employeeId);
  const employee = await employeeById(employeeId); const account = employee ? await userByEmail(employee.email) : null; if (account) notifyUser(account.id, 'Đăng ký khuôn mặt bị từ chối', reason, '/kiosk'); audit(req.user, `Từ chối khuôn mặt #${employeeId}; ảnh đại diện đã xóa`); res.json({ ok: true, status: row.status === REENROLL_PENDING && row.descriptor_cipher ? APPROVED : REJECTED, reason });
}));
router.post('/verify', wrap(async (req, res) => {
  rateLimit(req.user, req.ip); faceKey(); const row = db.prepare('SELECT * FROM kiosk_challenges WHERE id=? AND user_id=?').get(String(req.body?.challenge_id || ''), req.user.id);
  if (!row || row.used_at || Number(row.expires_at) < now()) return res.status(400).json({ error: 'Challenge không hợp lệ hoặc đã hết hạn' });
  if (crypto.createHash('sha256').update(String(req.body?.nonce || '')).digest('hex') !== row.nonce_hash) return res.status(400).json({ error: 'Nonce không hợp lệ' }); db.prepare('UPDATE kiosk_challenges SET used_at=? WHERE id=?').run(now(), row.id);
  const face = db.prepare('SELECT descriptor_cipher,status FROM employee_faces WHERE employee_id=?').get(row.employee_id); if (!face || ![APPROVED, REENROLL_PENDING].includes(face.status)) return res.status(409).json({ error: 'Nhân viên chưa có khuôn mặt được duyệt' });
  const score = similarity(descriptor(req.body?.descriptor), decrypt(face.descriptor_cipher)); const threshold = faceThreshold('FACE_MATCH_THRESHOLD', 0.72); const matched = score >= threshold; audit(req.user, `Xác minh kiosk ${row.employee_id}: ${matched ? 'đạt' : 'không đạt'}`);
  const trustScore = matched ? Math.round(70 + (score - threshold) / (1 - threshold) * 30) : 0; const action = String(req.body?.action || ''); const proof = matched && ['check-in', 'check-out'].includes(action) ? kioskProof.issue({ userId: req.user.id, employeeId: row.employee_id, action, trustScore }) : null;
  res.json({ ok: matched, matched, similarity: Math.round(score * 10000) / 10000, trust_score: trustScore, ...(proof ? { kiosk_proof: proof } : {}), employee_id: row.employee_id });
}));

module.exports = router;
