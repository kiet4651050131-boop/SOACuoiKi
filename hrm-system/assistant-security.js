const conversations = new Map();
const windows = new Map();

const MAX_TURNS = 8;
const TTL_MS = 30 * 60 * 1000;
const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS = 20;

function keyFor(user) {
  return String(user?.id || user?.email || 'anonymous');
}

function checkRateLimit(user) {
  const key = keyFor(user);
  const now = Date.now();
  const current = windows.get(key);
  if (!current || now - current.startedAt >= WINDOW_MS) {
    windows.set(key, { startedAt: now, count: 1 });
    return;
  }
  if (current.count >= MAX_REQUESTS) {
    const error = new Error('Bạn đã hỏi quá nhanh, vui lòng thử lại sau ít phút');
    error.statusCode = 429;
    error.retryAfter = Math.ceil((WINDOW_MS - (now - current.startedAt)) / 1000);
    throw error;
  }
  current.count += 1;
}

function getHistory(user) {
  const key = keyFor(user);
  const current = conversations.get(key);
  if (!current || Date.now() - current.updatedAt > TTL_MS) {
    conversations.delete(key);
    return [];
  }
  return current.turns.slice(-MAX_TURNS);
}

function remember(user, message, tool, reply) {
  const key = keyFor(user);
  const current = conversations.get(key) || { turns: [], updatedAt: Date.now() };
  current.turns.push({ message: String(message).slice(0, 500), tool: String(tool || 'none'), reply: String(reply || '').slice(0, 1000) });
  current.turns = current.turns.slice(-MAX_TURNS);
  current.updatedAt = Date.now();
  conversations.set(key, current);
}

module.exports = { checkRateLimit, getHistory, remember };
