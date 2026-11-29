const crypto = require('crypto');

const proofs = new Map();
const TTL_MS = 120000;

function issue({ userId, employeeId, action, trustScore }) {
  const token = crypto.randomBytes(32).toString('base64url');
  proofs.set(token, { userId: Number(userId), employeeId: Number(employeeId), action: String(action || ''), trustScore: Number(trustScore) || 0, expiresAt: Date.now() + TTL_MS });
  return token;
}

function consume(token, { userId, employeeId, action }) {
  const key = String(token || '');
  let proof = proofs.get(key);
  let proofKey = key;
  if (!proof && !token) {
    for (const [candidateKey, candidate] of proofs) {
      if (candidate.userId === Number(userId) && candidate.employeeId === Number(employeeId)
        && candidate.action === String(action || '')) {
        proof = candidate;
        proofKey = candidateKey;
        break;
      }
    }
  }
  if (!proof) return null;
  proofs.delete(proofKey);
  if (proof.expiresAt < Date.now() || proof.userId !== Number(userId)
    || proof.employeeId !== Number(employeeId) || proof.action !== String(action || '')
    || proof.trustScore < 70) return null;
  return proof;
}

module.exports = { issue, consume };
