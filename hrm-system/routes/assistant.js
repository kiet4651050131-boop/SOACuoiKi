const router = require('express').Router();
const { audit } = require('../db');
const { auth, wrap } = require('../middleware');
const { runTool } = require('../assistant-tools');
const { answer, classifyIntent } = require('../assistant-provider');
const { checkRateLimit, getHistory, remember } = require('../assistant-security');

router.use(auth);

const monthFrom = (message) => {
  const text = String(message);
  const iso = text.match(/\b(20\d{2}-(?:0[1-9]|1[0-2]))\b/);
  if (iso) return iso[1];
  const short = text.match(/tháng\s*(1[0-2]|0?[1-9])\b/i);
  if (short) return `${new Date().getFullYear()}-${String(Number(short[1])).padStart(2, '0')}`;
  return undefined;
};
const yearFrom = (message) => (String(message).match(/\b(20\d{2})\b/) || [])[1];
const previousMonth = () => { const date = new Date(); date.setDate(1); date.setMonth(date.getMonth() - 1); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`; };

function chooseTool(message) {
  const text = String(message).toLowerCase();
  const month = monthFrom(text);
  const year = yearFrom(text);
  const relativeMonth = /tháng trước|thang truoc/.test(text) ? previousMonth() : month;
  if ((text.includes('ngày công') || text.includes('chấm công')) && (text.includes('toàn hệ thống') || text.includes('toàn công ty') || text.includes('tất cả nhân viên'))) {
    return { name: 'get_attendance_overview', args: { month } };
  }
  if ((text.includes('đi muộn') || text.includes('đi trễ') || text.includes('vắng nhiều')) && (text.includes('ai') || text.includes('nhân viên') || text.includes('xếp hạng'))) {
    return { name: 'get_attendance_ranking', args: { month, metric: text.includes('muộn') || text.includes('trễ') ? 'late' : 'absent' } };
  }
  if ((text.includes('cảnh báo') || text.includes('canh bao')) && (text.includes('chưa xử lý') || text.includes('chưa giải quyết') || text.includes('chưa xử lý'))) {
    return { name: 'get_unresolved_alerts', args: { month } };
  }
  if (text.includes('lịch sử') || text.includes('lich su')) {
    return { name: 'get_employee_history', args: { query: message, month } };
  }
  if (text.includes('phòng ban') || text.includes('phong ban') || text.includes('phòng nào') || text.includes('phong nao')) {
    return { name: 'get_department_overview', args: {} };
  }
  if (text.includes('nhân viên') || text.includes('nhân sự') || text.includes('bao nhiêu người') || text.includes('headcount') || text.includes('tổng số người')) {
    if (text.includes('tìm') || text.includes('tra cứu')) return { name: 'get_employee_search', args: { query: message } };
    if (text.includes('tên') || text.includes('danh sách') || text.includes('liệt kê') || text.includes('kể')) return { name: 'get_employee_directory', args: {} };
    return { name: 'get_employee_overview', args: {} };
  }
  if ((text.includes('đơn') || text.includes('request')) && (text.includes('chờ') || text.includes('chưa duyệt') || text.includes('duyệt'))) {
    return { name: 'get_pending_leave_overview', args: {} };
  }
  if ((text.includes('lương') || text.includes('quỹ lương') || text.includes('tổng lương')) && (text.includes('hệ thống') || text.includes('toàn công ty') || text.includes('toàn bộ') || text.includes('tổng'))) {
    if (text.includes('so sánh') || text.includes('so sanh') || text.includes('tăng') || text.includes('giảm')) return { name: 'get_payroll_comparison', args: { month: relativeMonth } };
    return { name: 'get_payroll_overview', args: { month: relativeMonth } };
  }
  if (text.includes('lương') || text.includes('thu nhập') || text.includes('thực nhận') || text.includes('phiếu')) {
    return { name: text.includes('giải thích') || text.includes('chi tiết') ? 'explain_my_payslip' : 'get_my_payslip', args: { month: relativeMonth } };
  }
  if (text.includes('phép') || text.includes('nghỉ còn') || text.includes('ngày nghỉ')) return { name: 'get_my_leave_balance', args: { year } };
  if (text.includes('công') || text.includes('đi làm') || text.includes('làm bao nhiêu ngày') || text.includes('chấm công') || text.includes('vắng') || text.includes('đi muộn')) return { name: 'get_my_attendance', args: { month } };
  return null;
}

function fallbackText(tool, data) {
  if (tool === 'small_talk') return data;
  if (tool === 'get_department_overview') {
    const names = (data.departments || []).map((department) => `${department.name} (${department.employee_count} nhân viên)`).join(', ');
    return `Hiện hệ thống có ${data.total || 0} phòng ban${names ? `: ${names}.` : '.'}`;
  }
  if (tool === 'get_employee_overview') {
    const statuses = Object.entries(data.by_status || {}).map(([name, count]) => `${name}: ${count}`).join(', ');
    return `Hiện hệ thống có tổng cộng ${data.total || 0} nhân viên${statuses ? ` (${statuses})` : ''}.`;
  }
  if (tool === 'get_employee_directory') {
    const names = (data.employees || []).map((employee, index) => `${index + 1}. ${employee.name} (${employee.code || 'chưa có mã'})`).join('\n');
    return `Hệ thống hiện có ${data.total || 0} nhân viên:\n${names || 'Chưa có dữ liệu.'}`;
  }
  if (tool === 'get_employee_search') {
    const names = (data.employees || []).map((employee) => `${employee.name} (${employee.code || 'chưa có mã'}, ${employee.department || 'chưa phân phòng ban'})`).join('; ');
    return data.total ? `Tìm thấy ${data.total} nhân viên: ${names}` : `Không tìm thấy nhân viên phù hợp với "${data.query}".`;
  }
  if (tool === 'get_attendance_overview') {
    const s = data.total || {};
    return `Tháng ${data.month}, ${data.employees} nhân viên có tổng ${s.present || 0} ngày đi làm, ${s.paid_leave || 0} ngày nghỉ có lương, ${s.unpaid_leave || 0} ngày nghỉ không lương, ${s.absent || 0} ngày vắng, ${s.late || 0} lượt đi muộn và ${s.missing_checkout || 0} ngày thiếu check-out.`;
  }
  if (tool === 'get_attendance_ranking') {
    const label = data.metric === 'late' ? 'đi muộn' : 'vắng';
    const rows = (data.ranking || []).map((row, index) => `${index + 1}. ${row.name} (${row.code || 'chưa có mã'}): ${row.value}`).join('; ');
    return rows ? `Top nhân viên ${label} nhiều trong tháng ${data.month}: ${rows}.` : `Không có dữ liệu ${label} trong tháng ${data.month}.`;
  }
  if (tool === 'get_payroll_comparison') {
    const money = (value) => Number(value || 0).toLocaleString('vi-VN');
    return `So sánh quỹ lương ${data.month} với ${data.previous_month}: gross ${money(data.current.gross)} so với ${money(data.previous.gross)} (chênh ${money(data.delta.gross)}), thực nhận ${money(data.current.net)} so với ${money(data.previous.net)} (chênh ${money(data.delta.net)}).`;
  }
  if (tool === 'get_unresolved_alerts') {
    const labels = (data.alerts || []).slice(0, 10).map((alert) => `${alert.employee_code || 'Kỳ lương'}: ${alert.message}`).join('; ');
    return data.total ? `Hiện có ${data.total} cảnh báo chưa xử lý${data.month ? ` trong tháng ${data.month}` : ''}: ${labels}.` : 'Hiện không có cảnh báo nào chưa xử lý.';
  }
  if (tool === 'get_employee_history') {
    if (!data.employee) return `Không tìm thấy nhân viên phù hợp để tra cứu lịch sử trong tháng ${data.month}.`;
    const s = data.attendance.summary || {};
    const leaveCount = (data.leave || []).length;
    return `Lịch sử ${data.employee.name} (${data.employee.code}) tháng ${data.month}: đi làm ${s.present || 0} ngày, vắng ${s.absent || 0} ngày, đi muộn ${s.late || 0} lần, thiếu check-out ${s.missing_checkout || 0} ngày, có ${leaveCount} đơn nghỉ phép liên quan.`;
  }
  if (tool === 'get_pending_leave_overview') {
    const statuses = Object.entries(data.by_status || {}).map(([status, count]) => `${status}: ${count}`).join(', ');
    return `Hiện có ${data.total || 0} đơn nghỉ phép chưa được duyệt${statuses ? ` (${statuses})` : ''}.`;
  }
  if (tool === 'get_payroll_overview') {
    if (!data.locked) return `Kỳ lương tháng ${data.month} chưa có phiếu lương đã chốt nên chưa thể báo tổng quỹ lương chính thức.`;
    return `Tổng quỹ lương tháng ${data.month}: gross ${Number(data.gross || 0).toLocaleString('vi-VN')} đồng, thực nhận ${Number(data.net || 0).toLocaleString('vi-VN')} đồng cho ${data.headcount || 0} nhân viên.`;
  }
  if (tool === 'get_my_attendance') {
    const s = data.summary || {};
    return `Tháng ${data.month}: bạn có ${s.present || 0} ngày đi làm, ${s.paid_leave || 0} ngày nghỉ có lương, ${s.unpaid_leave || 0} ngày nghỉ không lương, ${s.absent || 0} ngày vắng.`;
  }
  if (tool === 'get_my_leave_balance') {
    const monthly = data.attendance?.summary;
    const monthlyText = monthly ? ` Trong tháng ${data.attendance.month}, bạn đã nghỉ ${Number(monthly.paid_leave || 0) + Number(monthly.unpaid_leave || 0)} ngày (có lương ${monthly.paid_leave || 0}, không lương ${monthly.unpaid_leave || 0}).` : '';
    return `Năm ${data.year}: phép năm được cấp ${data.quota || 0} ngày, đã dùng ${data.used || 0}, đang chờ duyệt ${data.pending || 0}, còn lại ${data.remaining || 0} ngày.${monthlyText}`;
  }
  if (data.payslip) return `Phiếu lương tháng ${data.month}: thực nhận ${Number(data.payslip.net || 0).toLocaleString('vi-VN')} đồng.`;
  return `Phiếu lương tháng ${data.month} chưa chốt, đây là số liệu tạm tính. Tổng thu nhập đã ghi nhận hiện tại là ${Number(data.estimate_data?.accrued_gross || 0).toLocaleString('vi-VN')} đồng.`;
}

router.post('/chat', wrap(async (req, res) => {
  checkRateLimit(req.user);
  const message = String(req.body?.message || '').trim().slice(0, 1000);
  if (!message) return res.status(400).json({ error: 'Vui lòng nhập câu hỏi' });
  // Không tin history do trình duyệt gửi lên: prompt injection không được phép
  // thay đổi quyền hoặc làm lẫn ngữ cảnh giữa hai tài khoản.
  const history = getHistory(req.user);
  const normalized = message.toLowerCase().replace(/[!?.,،。]+$/g, '').trim();
  const isSmallTalk = /^(allo|alo|hi|hello|chào|xin chào|xin chao|hey|ok|oke|okay|thanks|thank you|cảm ơn|cam on|w|ww)$/.test(normalized);
  let selected = isSmallTalk ? null : chooseTool(message);
  // Luật nghiệp vụ rõ ràng được ưu tiên để câu hỏi đơn giản không bị model đoán nhầm.
  if (!selected && !isSmallTalk) selected = await classifyIntent(message, history);
  const mentionedMonth = monthFrom(message);
  const mentionedYear = yearFrom(message);
  if (selected && mentionedMonth && ['get_my_attendance', 'get_my_payslip', 'explain_my_payslip', 'get_payroll_overview', 'get_attendance_overview', 'get_attendance_ranking', 'get_payroll_comparison', 'get_unresolved_alerts', 'get_employee_history'].includes(selected.name)) {
    selected.args = { ...(selected.args || {}), month: mentionedMonth };
  }
  if (selected && mentionedYear && selected.name === 'get_my_leave_balance') {
    selected.args = { ...(selected.args || {}), year: mentionedYear };
  }
  if (selected && /tháng trước|thang truoc/.test(message.toLowerCase()) && ['get_my_attendance', 'get_my_payslip', 'explain_my_payslip', 'get_payroll_overview', 'get_attendance_overview', 'get_attendance_ranking', 'get_payroll_comparison'].includes(selected.name)) {
    selected.args = { ...(selected.args || {}), month: previousMonth() };
  }
  if (!selected && /tháng trước|thang truoc/.test(message.toLowerCase())) {
    const lastTool = history.length ? history[history.length - 1].tool : null;
    if (lastTool === 'get_payroll_overview') selected = { name: 'get_payroll_overview', args: { month: previousMonth() } };
    if (lastTool === 'get_my_attendance') selected = { name: 'get_my_attendance', args: { month: previousMonth() } };
  }
  if (!selected) {
    const text = normalized;
    const reply = /^(allo|alo|hi|hello|chào|xin chào|w|ww|ok|oke|thanks|cảm ơn)\b/.test(text)
      ? 'Chào bạn! Mình là trợ lý AI HR. Bạn có thể hỏi về nhân viên, phòng ban, chấm công, nghỉ phép, tăng ca hoặc lương.'
      : 'Mình chưa hiểu câu hỏi này. Bạn có thể hỏi về tổng nhân viên, phòng ban, chấm công, nghỉ phép, tăng ca hoặc lương nhé.';
    remember(req.user, message, 'small_talk', reply);
    audit(req.user, 'Trợ lý AI: small_talk');
    return res.json({ message: reply, provider: 'rules', tool: 'small_talk', data: null });
  }
  let data;
  try {
    data = await runTool(selected.name, req.user, selected.args);
  } catch (error) {
    const statusCode = Number(error?.statusCode || error?.status);
    if (statusCode >= 400 && statusCode < 500) {
      return res.status(statusCode).json({ error: error.message });
    }
    throw error;
  }
  if (selected.name === 'get_my_leave_balance' && /bao nhiêu ngày nghỉ|đã nghỉ/i.test(message)) {
    data.attendance = await runTool('get_my_attendance', req.user, { month: selected.args.month });
  }
  const deterministicTools = new Set(['get_employee_overview', 'get_employee_directory', 'get_employee_search', 'get_attendance_overview', 'get_attendance_ranking', 'get_payroll_comparison', 'get_unresolved_alerts', 'get_employee_history', 'get_department_overview', 'get_pending_leave_overview', 'get_payroll_overview']);
  if (deterministicTools.has(selected.name)) {
    const reply = fallbackText(selected.name, data).split('\n').slice(0, 10).join('\n');
    remember(req.user, message, selected.name, reply);
    audit(req.user, `Trợ lý AI: ${selected.name}`);
    return res.json({ message: reply, provider: 'local-data', tool: selected.name, data });
  }
  const model = await answer(message, data);
  const reply = String(model.text || fallbackText(selected.name, data)).slice(0, 4000);
  remember(req.user, message, selected.name, reply);
  audit(req.user, `Trợ lý AI: ${selected.name}`);
  res.json({ message: reply, provider: model.provider, tool: selected.name, data });
}));

module.exports = router;
