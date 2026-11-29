const net = require('node:net');

function normalizeIp(value) {
  let ip = String(value || '').trim();
  if (ip.startsWith('::ffff:') && net.isIP(ip.slice(7)) === 4) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return net.isIP(ip) ? ip : null;
}

function parseCidr(value) {
  const raw = String(value || '').trim();
  const parts = raw.split('/');
  const address = normalizeIp(parts[0]);
  if (!address || parts.length > 2) throw new Error('CIDR hoặc IP mạng văn phòng không hợp lệ');
  const family = net.isIP(address);
  const max = family === 4 ? 32 : 128;
  const prefix = parts.length === 1 ? max : Number(parts[1]);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) throw new Error('CIDR hoặc IP mạng văn phòng không hợp lệ');
  return { cidr: `${address}/${prefix}`, address, prefix, family };
}

function isAllowedIp(ip, networks) {
  const normalized = normalizeIp(ip);
  if (!normalized) return false;
  const blockList = new net.BlockList();
  for (const network of networks || []) {
    const parsed = parseCidr(network.cidr || network);
    blockList.addSubnet(parsed.address, parsed.prefix, parsed.family === 4 ? 'ipv4' : 'ipv6');
  }
  return blockList.check(normalized, net.isIP(normalized) === 4 ? 'ipv4' : 'ipv6');
}

function ipStatus(ip, networks, mode = 'off', exempt = false) {
  if (exempt) return 'exempt';
  if (mode === 'off') return 'unchecked';
  return isAllowedIp(ip, networks) ? 'in_office' : 'outside';
}

module.exports = { normalizeIp, parseCidr, isAllowedIp, ipStatus };
