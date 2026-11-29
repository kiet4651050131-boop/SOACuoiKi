const router = require('express').Router();
const crypto = require('crypto');
const { db, audit } = require('../db');
const { auth, need, wrap } = require('../middleware');
const { employeeByEmail, employeeById } = require('../employee-client');
const kioskProof = require('../kiosk-proof');

router.use(auth);

db.exec(`CREATE TABLE IF NOT EXISTS employee_faces (
  employee_id INTEGER PRIMARY KEY,
  descriptor_cipher TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  version INTEGER NOT NULL DEFAULT 1,
  enrolled_by TEXT NOT NULL,
  enrolled_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT
); CREATE TABLE IF NOT EXISTS kiosk_challenges (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  employee_id INTEGER NOT NULL,
  nonce_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
); CREATE INDEX IF NOT EXISTS idx_kiosk_challenge_user ON kiosk_challenges(user_id, expires_at);`);

const attempts = new Map();
const now = () => Date.now();
const key = (user) => String(user.id);
function rateLimit(user) {
  const t = now();
  const row = attempts.get(key(user)) || { start: t, count: 0 };
  if (t - row.start > 60_000) { row.start = t; row.count = 0; }
  row.count += 1;
  attempts.set(key(user), row);
  if (row.count > 20) { const e = new Error('Bạn thao tác kiosk quá nhiều lần, hãy thử lại sau một phút'); e.statusCode = 429; throw e; }
}
function faceKey() {
  const configured = String(process.env.FACE_ENCRYPTION_KEY || '');
  if (configured.length < 32) {
    throw new Error('FACE_ENCRYPTION_KEY chưa được cấu hình hoặc phải có ít nhất 32 ký tự; không sử dụng khóa mặc định');
  }
  return crypto.createHash('sha256').update(configured, 'utf8').digest();
}
function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', faceKey(), iv);
  const text = Buffer.from(JSON.stringify(value));
  const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
}
function ensureFaceCryptoConfigured() {
  const configured = String(process.env.FACE_ENCRYPTION_KEY || '');
  if (configured.length < 32) {
    const error = new Error('Kiosk chưa được cấu hình FACE_ENCRYPTION_KEY (tối thiểu 32 ký tự). Hãy khởi động lại máy chủ sau khi thêm biến môi trường.');
    error.statusCode = 503;
    error.code = 'FACE_ENCRYPTION_KEY_MISSING';
    throw error;
  }
}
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
  const length = Math.hypot(...result);
  if (!length) throw Object.assign(new Error('Descriptor khuôn mặt rỗng'), { statusCode: 400 });
  return result.map((value) => value / length);
}
function similarity(a, b) {
  if (!Array.isArray(a) || a.length !== b.length) return 0;
  return a.reduce((sum, value, index) => sum + value * b[index], 0);
}
function faceThreshold(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? Math.max(0.5, Math.min(0.999, value)) : fallback;
}
function findDuplicateFace(employeeId, vector) {
  const threshold = faceThreshold('FACE_DUPLICATE_THRESHOLD', 0.95);
  const rows = db.prepare(`SELECT employee_id, descriptor_cipher
    FROM employee_faces
    WHERE employee_id <> ? AND status IN ('pending', 'approved')`).all(employeeId);
  for (const row of rows) {
    try {
      const score = similarity(vector, decrypt(row.descriptor_cipher));
      if (score >= threshold) return { employee_id: row.employee_id, similarity: score };
    } catch (_error) {
      // A stale descriptor should not block a new enrollment.
    }
  }
  return null;
}
async function targetEmployee(req, requestedId) {
  if (['admin', 'hr'].includes(req.user.role) && requestedId) return employeeById(requestedId);
  return employeeByEmail(req.user.email);
}

router.get('/face', wrap(async (req, res) => {
  const employee = await targetEmployee(req);
  if (!employee) return res.status(404).json({ error: 'Tài khoản chưa có hồ sơ nhân viên' });
  const row = db.prepare('SELECT employee_id, status, version, enrolled_by, enrolled_at, decided_by, decided_at FROM employee_faces WHERE employee_id = ?').get(employee.id);
  res.json({ employee_id: employee.id, enrolled: Boolean(row), ...(row || {}) });
}));

router.get('/faces', need('admin', 'hr'), wrap(async (_req, res) => {
  res.json(db.prepare('SELECT employee_id, status, version, enrolled_by, enrolled_at, decided_by, decided_at FROM employee_faces ORDER BY enrolled_at DESC').all());
}));

router.post('/challenge', wrap(async (req, res) => {
  rateLimit(req.user);
  const employee = await targetEmployee(req, req.body?.employee_id);
  if (!employee) return res.status(404).json({ error: 'Không tìm thấy nhân viên' });
  const id = crypto.randomBytes(18).toString('base64url');
  const nonce = crypto.randomBytes(32).toString('base64url');
  const expiresAt = now() + 120_000;
  db.prepare('INSERT INTO kiosk_challenges(id, user_id, employee_id, nonce_hash, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, req.user.id, employee.id, crypto.createHash('sha256').update(nonce).digest('hex'), expiresAt);
  res.json({ challenge_id: id, nonce, employee_id: employee.id, expires_at: new Date(expiresAt).toISOString() });
}));

router.post('/enroll', wrap(async (req, res) => {
  rateLimit(req.user);
  ensureFaceCryptoConfigured();
  if (req.body?.consent !== true) return res.status(400).json({ error: 'Cần xác nhận đồng ý xử lý dữ liệu khuôn mặt' });
  const employee = await targetEmployee(req, req.body?.employee_id);
  if (!employee) return res.status(404).json({ error: 'Không tìm thấy nhân viên' });
  const vector = descriptor(req.body?.descriptor);
  const duplicate = findDuplicateFace(employee.id, vector);
  if (duplicate) {
    return res.status(409).json({
      error: 'Khuôn mặt này đã được đăng ký cho một tài khoản khác; không thể đăng ký trùng.',
      code: 'DUPLICATE_FACE',
    });
  }
  const current = db.prepare('SELECT version FROM employee_faces WHERE employee_id = ?').get(employee.id);
  const status = ['admin', 'hr'].includes(req.user.role) && req.body?.approve === true ? 'approved' : 'pending';
  db.prepare(`INSERT INTO employee_faces(employee_id, descriptor_cipher, status, version, enrolled_by, enrolled_at, decided_by, decided_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(employee_id) DO UPDATE SET descriptor_cipher=excluded.descriptor_cipher, status=excluded.status,
      version=excluded.version, enrolled_by=excluded.enrolled_by, enrolled_at=excluded.enrolled_at,
      decided_by=excluded.decided_by, decided_at=excluded.decided_at`)
    .run(employee.id, encrypt(vector), status, Number(current?.version || 0) + 1, req.user.email, new Date().toISOString(), status === 'approved' ? req.user.email : null, status === 'approved' ? new Date().toISOString() : null);
  audit(req.user, `Đăng ký khuôn mặt ${employee.code || employee.id} (${status})`);
  res.status(201).json({ ok: true, employee_id: employee.id, status });
}));

router.put('/faces/:employeeId', need('admin', 'hr'), wrap(async (req, res) => {
  const status = String(req.body?.status || '');
  if (!['approved', 'rejected', 'pending'].includes(status)) return res.status(400).json({ error: 'Trạng thái khuôn mặt không hợp lệ' });
  const result = db.prepare('UPDATE employee_faces SET status = ?, decided_by = ?, decided_at = ? WHERE employee_id = ?')
    .run(status, req.user.email, new Date().toISOString(), Number(req.params.employeeId));
  if (!result.changes) return res.status(404).json({ error: 'Chưa có đăng ký khuôn mặt' });
  audit(req.user, `Cập nhật duyệt khuôn mặt #${req.params.employeeId}: ${status}`);
  res.json({ ok: true, status });
}));

router.post('/verify', wrap(async (req, res) => {
  rateLimit(req.user);
  ensureFaceCryptoConfigured();
  const challengeId = String(req.body?.challenge_id || '');
  const nonce = String(req.body?.nonce || '');
  const row = db.prepare('SELECT * FROM kiosk_challenges WHERE id = ? AND user_id = ?').get(challengeId, req.user.id);
  if (!row || row.used_at || Number(row.expires_at) < now()) return res.status(400).json({ error: 'Challenge không hợp lệ hoặc đã hết hạn' });
  const nonceHash = crypto.createHash('sha256').update(nonce).digest('hex');
  if (nonceHash !== row.nonce_hash) return res.status(400).json({ error: 'Nonce không hợp lệ' });
  db.prepare('UPDATE kiosk_challenges SET used_at = ? WHERE id = ?').run(now(), challengeId);
  const face = db.prepare('SELECT descriptor_cipher, status FROM employee_faces WHERE employee_id = ?').get(row.employee_id);
  if (!face || face.status !== 'approved') return res.status(409).json({ error: 'Nhân viên chưa có khuôn mặt được duyệt' });
  const score = similarity(descriptor(req.body?.descriptor), decrypt(face.descriptor_cipher));
  const threshold = faceThreshold('FACE_MATCH_THRESHOLD', 0.72);
  const matched = score >= threshold;
  audit(req.user, `Xác minh kiosk ${row.employee_id}: ${matched ? 'đạt' : 'không đạt'}`);
  const trustScore = matched ? Math.round(70 + (score - threshold) / (1 - threshold) * 30) : 0;
  const action = String(req.body?.action || '');
  const proof = matched && ['check-in', 'check-out'].includes(action)
    ? kioskProof.issue({ userId: req.user.id, employeeId: row.employee_id, action, trustScore }) : null;
  res.json({ ok: matched, matched, similarity: Math.round(score * 10000) / 10000, trust_score: trustScore, ...(proof ? { kiosk_proof: proof } : {}), employee_id: row.employee_id });
}));

module.exports = router;
