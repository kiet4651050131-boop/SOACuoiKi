const crypto = require('crypto');

const proofs = new Map();
const TTL_MS = 120000;

function issue({ userId, employeeId, action }) {
  const token = crypto.randomBytes(32).toString('base64url');
  proofs.set(token, { userId: Number(userId), employeeId: Number(employeeId), action: String(action || ''), expiresAt: Date.now() + TTL_MS });
  return token;
}

function consume(token, { userId, employeeId, action }) {
  const key = String(token || '');
  const proof = proofs.get(key);
  if (!proof) return null;
  proofs.delete(key);
  if (proof.expiresAt < Date.now() || proof.userId !== Number(userId)
    || proof.employeeId !== Number(employeeId) || proof.action !== String(action || '')) return null;
  return proof;
}

module.exports = { issue, consume };
