const router = require('express').Router();
const { audit, notifyUser } = require('../db');
const { auth, need, wrap } = require('../middleware');
const L = require('../lib');
const { callConfigService, officeNetworks, createOfficeNetwork, updateOfficeNetwork, deleteOfficeNetwork } = require('../config-client');
const { normalizeIp } = require('../office-network');
const { usersByRoles } = require('../identity-client');
const {
  setSettingsCache,
  addHolidayCache,
  deleteHolidayCache,
} = require('../config-cache');

router.use(auth);

/* ----- Cấu hình hệ thống (Admin/HR) ----- */
const MONEY = ['cap_bhxh', 'cap_bhtn', 'personal_deduction', 'dependent_deduction'];
const PERCENT = ['bhxh_rate', 'bhyt_rate', 'bhtn_rate'];
const KEYS = ['work_start', 'work_saturday', 'annual_leave_days', 'overtime_rate', 'office_ip_mode', ...PERCENT, ...MONEY, 'tax_brackets'];

router.get('/settings', need('admin', 'hr'), wrap(async (_req, res) => {
  const settings = await callConfigService('/internal/v1/settings');
  res.json(settings);
}));

// Trạng thái vận hành không chứa dữ liệu nhạy cảm; mọi tài khoản đã đăng nhập
// được đọc để giao diện biết có phải chuyển sang Kiosk hay không.
router.get('/attendance-mode', wrap(async (_req, res) => {
  const settings = await callConfigService('/internal/v1/settings');
  const until = settings.attendance_mode === 'emergency' ? Date.parse(settings.attendance_emergency_until || '') : NaN;
  if (settings.attendance_mode === 'emergency' && (!Number.isFinite(until) || until <= Date.now())) {
    await callConfigService('/internal/v1/settings', { method: 'PUT', body: {
      attendance_mode: 'face_required', attendance_emergency_reason: '', attendance_emergency_until: '',
    } });
    setSettingsCache({ ...settings, attendance_mode: 'face_required', attendance_emergency_reason: '', attendance_emergency_until: '' });
    return res.json({ mode: 'face_required', reason: '', until: null });
  }
  res.json({ mode: settings.attendance_mode || 'face_required', reason: settings.attendance_emergency_reason || '', until: settings.attendance_emergency_until || null });
}));

router.put('/attendance-mode', need('admin'), wrap(async (req, res) => {
  const mode = String(req.body?.mode || '');
  if (mode === 'face_required') {
    await callConfigService('/internal/v1/settings', { method: 'PUT', body: {
      attendance_mode: 'face_required', attendance_emergency_reason: '', attendance_emergency_until: '',
    } });
    setSettingsCache({ ...(await callConfigService('/internal/v1/settings')), attendance_mode: 'face_required', attendance_emergency_reason: '', attendance_emergency_until: '' });
    audit(req.user, 'Tắt chế độ chấm công khẩn cấp');
    const recipients = await usersByRoles(['admin', 'hr']);
    recipients.forEach((user) => notifyUser(user.id, 'Đã tắt chế độ khẩn cấp', `Chế độ chấm công bằng tay đã được ${req.user.email} tắt. Hệ thống quay về bắt buộc Kiosk khuôn mặt.`, '/cfg'));
    return res.json({ ok: true, mode: 'face_required', until: null });
  }
  if (mode !== 'emergency') return res.status(400).json({ error: 'Chế độ chấm công không hợp lệ' });
  const reason = String(req.body?.reason || '').trim();
  const until = String(req.body?.until || '').trim();
  const endOfDay = new Date(`${L.today()}T23:59:59+07:00`).getTime();
  const untilMs = Date.parse(until);
  if (reason.length < 3) return res.status(400).json({ error: 'Lý do bật khẩn cấp là bắt buộc' });
  if (!Number.isFinite(untilMs) || untilMs <= Date.now() || untilMs > endOfDay) {
    return res.status(400).json({ error: 'Thời hạn phải nằm trong hôm nay và lớn hơn thời điểm hiện tại' });
  }
  const result = await callConfigService('/internal/v1/settings', { method: 'PUT', body: {
    attendance_mode: 'emergency', attendance_emergency_reason: reason.slice(0, 300), attendance_emergency_until: new Date(untilMs).toISOString(),
  } });
  setSettingsCache(result.settings);
  audit(req.user, `Bật chấm công khẩn cấp đến ${new Date(untilMs).toISOString()}: ${reason.slice(0, 120)}`);
  const recipients = await usersByRoles(['admin', 'hr']);
  recipients.forEach((user) => notifyUser(user.id, 'Đã bật chế độ chấm công khẩn cấp', `Admin ${req.user.email} đã bật chấm công bằng tay đến ${new Date(untilMs).toLocaleString('vi-VN')}. Lý do: ${reason.slice(0, 180)}`, '/cfg'));
  res.json({ ok: true, mode: 'emergency', reason, until: new Date(untilMs).toISOString() });
}));

router.put('/settings', need('admin', 'hr'), wrap(async (req, res) => {
  const b = req.body || {};
  const out = {};
  for (const k of Object.keys(b)) {
    if (!KEYS.includes(k)) return res.status(400).json({ error: `Cấu hình không hợp lệ: ${k}` });
    const v = String(b[k]).trim();
    if (k === 'work_start' && !L.validTime(v)) return res.status(400).json({ error: 'Giờ bắt đầu làm việc không hợp lệ (HH:MM)' });
    if (k === 'work_saturday' && !['0', '1'].includes(v)) return res.status(400).json({ error: 'Giá trị thứ Bảy không hợp lệ' });
    if (k === 'annual_leave_days' && !(Number(v) >= 0 && Number(v) <= 60)) return res.status(400).json({ error: 'Số ngày phép năm phải từ 0 đến 60' });
    if (k === 'overtime_rate' && !(Number(v) >= 1 && Number(v) <= 3)) return res.status(400).json({ error: 'Hệ số tăng ca phải từ 1 đến 3' });
    if (k === 'office_ip_mode' && !['off', 'warn', 'block'].includes(v)) return res.status(400).json({ error: 'Chế độ kiểm tra IP phải là off, warn hoặc block' });
    if (PERCENT.includes(k) && !(v !== '' && Number(v) >= 0 && Number(v) <= 100)) return res.status(400).json({ error: 'Tỷ lệ phải từ 0 đến 100 (%)' });
    if (MONEY.includes(k) && !(v !== '' && Number.isInteger(Number(v)) && Number(v) >= 0)) return res.status(400).json({ error: 'Số tiền phải là số nguyên không âm' });
    out[k] = v;
  }
  const result = await callConfigService('/internal/v1/settings', { method: 'PUT', body: out });
  setSettingsCache(result.settings);
  audit(req.user, `Đổi cấu hình: ${Object.keys(out).join(', ')}`);
  res.json({ ok: true });
}));

router.get('/office-networks', need('admin', 'hr'), wrap(async (_req, res) => res.json(await officeNetworks())));

router.post('/office-networks', need('admin', 'hr'), wrap(async (req, res) => {
  const result = await createOfficeNetwork({ name: String(req.body?.name || '').trim(), cidr: String(req.body?.cidr || '').trim() });
  audit(req.user, `Thêm mạng văn phòng ${result.cidr}`);
  res.status(201).json(result);
}));

router.put('/office-networks/:id', need('admin', 'hr'), wrap(async (req, res) => {
  const result = await updateOfficeNetwork(req.params.id, req.body || {});
  audit(req.user, `Cập nhật mạng văn phòng ${result.cidr}`);
  res.json(result);
}));

router.delete('/office-networks/:id', need('admin', 'hr'), wrap(async (req, res) => {
  const result = await deleteOfficeNetwork(req.params.id);
  audit(req.user, `Xóa mạng văn phòng #${req.params.id}`);
  res.json(result);
}));

router.get('/my-ip', wrap(async (req, res) => {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : req.ip;
  const ip = normalizeIp(raw) || 'unknown';
  res.json({ ip });
}));

router.post('/office-networks/current', need('admin', 'hr'), wrap(async (req, res) => {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : req.ip;
  const ip = normalizeIp(raw);
  if (!ip) return res.status(400).json({ error: 'Không xác định được IP hiện tại' });
  const result = await createOfficeNetwork({
    name: String(req.body?.name || `Mạng hiện tại (${ip})`).trim(),
    cidr: `${ip}/32`,
  });
  audit(req.user, `Thêm IP hiện tại vào mạng văn phòng ${ip}`);
  res.status(201).json(result);
}));

/* ----- Ngày lễ (mọi người xem được, Admin/HR chỉnh sửa) ----- */
router.get('/holidays', wrap(async (req, res) => {
  const year = req.query.year;
  if (year && (typeof year !== 'string' || !/^\d{4}$/.test(year))) {
    return res.status(400).json({ error: 'Năm không hợp lệ' });
  }
  const holidays = await callConfigService(year
    ? `/internal/v1/holidays?from=${year}-01-01&to=${year}-12-31`
    : '/internal/v1/holidays');
  res.json(year
    ? holidays
    : holidays.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 200));
}));

router.post('/holidays', need('admin', 'hr'), wrap(async (req, res) => {
  const date = String(req.body.date || ''), name = String(req.body.name || '').trim();
  if (!L.validDate(date)) return res.status(400).json({ error: 'Ngày không hợp lệ' });
  if (!name) return res.status(400).json({ error: 'Vui lòng nhập tên ngày lễ' });
  const result = await callConfigService('/internal/v1/holidays', {
    method: 'POST',
    body: { date, name: name.slice(0, 100) },
  });
  addHolidayCache(result.holiday);
  audit(req.user, `Thêm ngày lễ ${date} ${name}`);
  res.status(201).json({ ok: true });
}));

router.delete('/holidays/:date', need('admin', 'hr'), wrap(async (req, res) => {
  await callConfigService(`/internal/v1/holidays/${encodeURIComponent(req.params.date)}`, { method: 'DELETE' });
  deleteHolidayCache(req.params.date);
  audit(req.user, `Xóa ngày lễ ${req.params.date}`);
  res.json({ ok: true });
}));

module.exports = router;
