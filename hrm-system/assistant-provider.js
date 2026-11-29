const { request } = require('node:http');

function ollamaBase() {
  const base = new URL(process.env.OLLAMA_URL || 'http://127.0.0.1:11434');
  if (!['127.0.0.1', 'localhost', '::1'].includes(base.hostname)) throw new Error('Ollama chỉ được phép chạy trên localhost');
  return base;
}

function ollamaChat(message, context) {
  const base = ollamaBase();
  const body = JSON.stringify({
    model: process.env.OLLAMA_MODEL || 'qwen2.5:3b',
    stream: false,
    messages: [
      { role: 'system', content: 'Bạn là trợ lý HR tiếng Việt. Luôn trả lời hoàn toàn bằng tiếng Việt, không dùng tiếng Indonesia hoặc ngôn ngữ khác. Chỉ dùng số liệu trong CONTEXT, không tự bịa, không tự tính lại tiền, không hỏi employee_id. Nếu CONTEXT có danh sách employees hoặc requests thì phải dùng danh sách đó để trả lời. Nếu estimate=true phải nói rõ là tạm tính.' },
      { role: 'user', content: `${message}\n\nCONTEXT:\n${JSON.stringify(context)}` },
    ],
  });
  return new Promise((resolve, reject) => {
    const req = request({ hostname: base.hostname, port: base.port || 80, path: `${base.pathname.replace(/\/$/, '')}/api/chat`, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`Ollama HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(data).message?.content || ''); } catch { reject(new Error('Ollama trả dữ liệu không hợp lệ')); }
      });
    });
    req.setTimeout(Number(process.env.ASSISTANT_TIMEOUT_MS || 8000), () => req.destroy(new Error('Ollama timeout')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function ollamaClassify(message, history = []) {
  const base = ollamaBase();
  const tools = [
    'get_my_attendance: ngày công/vắng/đi muộn của chính người hỏi',
    'get_my_leave_balance: phép năm còn lại hoặc ngày nghỉ của chính người hỏi',
    'get_my_payslip: lương/thu nhập cá nhân',
    'explain_my_payslip: giải thích chi tiết phiếu lương cá nhân',
    'get_employee_overview: tổng nhân viên, trạng thái nhân viên',
    'get_employee_directory: danh sách, tên từng nhân viên',
    'get_employee_search: tìm một nhân viên theo tên, mã hoặc email',
    'get_attendance_overview: tổng ngày công, vắng, đi muộn của toàn bộ nhân viên theo tháng',
    'get_attendance_ranking: xếp hạng nhân viên vắng hoặc đi muộn nhiều',
    'get_payroll_comparison: so sánh quỹ lương giữa hai tháng, chỉ HR/Admin',
    'get_unresolved_alerts: cảnh báo chưa xử lý, chỉ HR/Admin',
    'get_employee_history: lịch sử chấm công và nghỉ phép của một nhân viên',
    'get_department_overview: tổng phòng ban hoặc nhân viên theo phòng ban',
    'get_pending_leave_overview: số đơn nghỉ phép đang chờ HR hoặc quản lý duyệt',
    'get_payroll_overview: tổng quỹ lương toàn hệ thống theo tháng, chỉ HR/Admin',
    'none: chào hỏi, cảm ơn, câu hỏi ngoài nghiệp vụ hoặc không đủ rõ',
  ].join('\n');
  const body = JSON.stringify({
    model: process.env.OLLAMA_MODEL || 'qwen2.5:3b',
    stream: false,
    format: 'json',
    options: { temperature: 0 },
    messages: [
      { role: 'system', content: `Bạn là bộ phân loại câu hỏi cho hệ thống HRM. Chỉ trả JSON hợp lệ dạng {"tool":"...","args":{"month":"YYYY-MM" hoặc null,"year":"YYYY" hoặc null}}. Không trả lời câu hỏi. Chọn đúng một tool trong danh sách:\n${tools}\nNếu người dùng hỏi tên, danh sách hoặc kể từng nhân viên, chọn get_employee_directory. Nếu hỏi đơn nghỉ phép chờ duyệt, chờ HR duyệt, chưa được duyệt, chọn get_pending_leave_overview. Nếu câu có "tháng trước", hãy tính tháng trước theo ngày hiện tại. Nếu là chào hỏi/cảm ơn, chọn none.` },
      { role: 'user', content: JSON.stringify({ message, history: history.slice(-4) }) },
    ],
  });
  return new Promise((resolve, reject) => {
    const req = request({ hostname: base.hostname, port: base.port || 80, path: `${base.pathname.replace(/\/$/, '')}/api/chat`, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`Ollama HTTP ${res.statusCode}`));
        try {
          const parsed = JSON.parse(JSON.parse(data).message?.content || '{}');
          const allowed = new Set(['get_my_attendance', 'get_my_leave_balance', 'get_my_payslip', 'explain_my_payslip', 'get_employee_overview', 'get_employee_directory', 'get_employee_search', 'get_attendance_overview', 'get_attendance_ranking', 'get_payroll_comparison', 'get_unresolved_alerts', 'get_employee_history', 'get_department_overview', 'get_pending_leave_overview', 'get_payroll_overview']);
          if (!parsed || (parsed.tool !== 'none' && !allowed.has(parsed.tool))) return resolve(null);
          const args = parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args) ? parsed.args : {};
          return resolve(parsed.tool === 'none' ? null : { name: parsed.tool, args });
        } catch { resolve(null); }
      });
    });
    req.setTimeout(Number(process.env.ASSISTANT_TIMEOUT_MS || 30000), () => req.destroy(new Error('Ollama timeout')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function answer(message, context) {
  if (String(process.env.ASSISTANT_PROVIDER || '').toLowerCase() === 'ollama') {
    try { return { text: await ollamaChat(message, context), provider: 'ollama' }; } catch { /* fallback is intentional */ }
  }
  return { text: '', provider: 'rules' };
}

async function classifyIntent(message, history = []) {
  if (String(process.env.ASSISTANT_PROVIDER || '').toLowerCase() !== 'ollama') return null;
  try { return await ollamaClassify(message, history); } catch { return null; }
}

module.exports = { answer, classifyIntent };
