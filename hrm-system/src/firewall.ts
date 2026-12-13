import type { NextFunction, Request, Response } from 'express';
import net from 'node:net';

export interface FirewallOptions {
  enabled?: boolean;
  waf?: boolean;
  blocklist?: string[];
  allowlist?: string[];
  rateWindowMs?: number;
  rateMax?: number;
  authRateMax?: number;
  banThreshold?: number;
  banWindowMs?: number;
  banMinutes?: number;
}

export interface FirewallSnapshot {
  enabled: boolean;
  waf: boolean;
  blocklist: string[];
  allowlist: string[];
  rates: { general: number; auth: number; windowMs: number; max: number; authMax: number };
  bans: Array<{ ip: string; expiresAt: number; score: number }>;
  recentBlocks: Array<Record<string, unknown>>;
}

interface AddressRule {
  value: string;
  network: net.BlockList;
}

interface RateEntry {
  startedAt: number;
  count: number;
}

interface PenaltyEntry {
  startedAt: number;
  score: number;
}

interface BanEntry {
  expiresAt: number;
  score: number;
}

const MAX_TRACKED_IPS = 10000;
const MAX_BLOCK_EVENTS = 200;
const MAX_URL_LENGTH = 2048;
const DEFAULT_RATE_WINDOW_MS = 60_000;
const DEFAULT_RATE_MAX = 600;
const DEFAULT_AUTH_RATE_MAX = 30;
const DEFAULT_BAN_THRESHOLD = 10;
const DEFAULT_BAN_WINDOW_MS = 10 * 60_000;
const DEFAULT_BAN_MINUTES = 15;
const AUTH_ROUTES = new Set([
  '/api/auth/login', '/api/auth/register', '/api/auth/forgot-password',
  '/api/auth/reset-password', '/api/auth/2fa/setup', '/api/auth/2fa/confirm',
  '/api/auth/2fa/verify',
]);
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

function normalizeIp(value: string): string {
  const trimmed = value.trim().replace(/^::ffff:/i, '');
  return trimmed === '::1' ? '127.0.0.1' : trimmed;
}

function parseAddressRules(values: string[] = []): AddressRule[] {
  return values.filter(Boolean).map((raw) => {
    const value = raw.trim();
    if (!value) throw new Error('Firewall IP/CIDR entries must not be empty');
    const [address, prefixText] = value.split('/');
    const family = net.isIP(address);
    if (!family || (value.includes('/') && (prefixText === undefined || !/^\d+$/.test(prefixText)))) {
      throw new Error(`Invalid firewall IP/CIDR: ${value}`);
    }
    const prefix = prefixText === undefined ? undefined : Number(prefixText);
    const maxPrefix = family === 4 ? 32 : 128;
    if (prefix !== undefined && prefix > maxPrefix) throw new Error(`Invalid firewall IP/CIDR: ${value}`);
    const network = new net.BlockList();
    if (prefix === undefined) network.addAddress(address, family === 4 ? 'ipv4' : 'ipv6');
    else network.addSubnet(address, prefix, family === 4 ? 'ipv4' : 'ipv6');
    return { value, network };
  });
}

function matchesRule(rules: AddressRule[], ip: string): boolean {
  const family = net.isIP(ip);
  if (!family) return false;
  return rules.some((rule) => rule.network.check(ip, family === 4 ? 'ipv4' : 'ipv6'));
}

function parseBoolean(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value === '') return fallback;
  if (['1', 'true', 'on', 'yes'].includes(value.toLowerCase())) return true;
  if (['0', 'false', 'off', 'no'].includes(value.toLowerCase())) return false;
  throw new Error(`${name} must be a boolean`);
}

function parseNumber(value: string | undefined, fallback: number, name: string, allowZero = false): number {
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a non-negative integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || (!allowZero && parsed < 1)) throw new Error(`${name} is out of range`);
  return parsed;
}

export function firewallOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): Required<FirewallOptions> {
  const list = (name: string) => (env[name] || '').split(',').map((entry) => entry.trim()).filter(Boolean);
  return {
    enabled: parseBoolean(env.FIREWALL_ENABLED, true, 'FIREWALL_ENABLED'),
    waf: parseBoolean(env.FIREWALL_WAF, true, 'FIREWALL_WAF'),
    blocklist: list('FIREWALL_BLOCKLIST'),
    allowlist: list('FIREWALL_ALLOWLIST'),
    rateWindowMs: parseNumber(env.FIREWALL_RATE_WINDOW_MS, DEFAULT_RATE_WINDOW_MS, 'FIREWALL_RATE_WINDOW_MS'),
    rateMax: parseNumber(env.FIREWALL_RATE_MAX, DEFAULT_RATE_MAX, 'FIREWALL_RATE_MAX', true),
    authRateMax: parseNumber(env.FIREWALL_AUTH_RATE_MAX, DEFAULT_AUTH_RATE_MAX, 'FIREWALL_AUTH_RATE_MAX', true),
    banThreshold: parseNumber(env.FIREWALL_BAN_THRESHOLD, DEFAULT_BAN_THRESHOLD, 'FIREWALL_BAN_THRESHOLD'),
    banWindowMs: parseNumber(env.FIREWALL_BAN_WINDOW_MS, DEFAULT_BAN_WINDOW_MS, 'FIREWALL_BAN_WINDOW_MS'),
    banMinutes: parseNumber(env.FIREWALL_BAN_MINUTES, DEFAULT_BAN_MINUTES, 'FIREWALL_BAN_MINUTES'),
  };
}

export function createFirewall(options: FirewallOptions = {}) {
  const config: Required<FirewallOptions> = { ...firewallOptionsFromEnv(), ...options } as Required<FirewallOptions>;
  const blockRules = parseAddressRules(config.blocklist);
  const allowRules = parseAddressRules(config.allowlist);
  const rates = new Map<string, RateEntry>();
  const authRates = new Map<string, RateEntry>();
  const penalties = new Map<string, PenaltyEntry>();
  const bans = new Map<string, BanEntry>();
  const recentBlocks: Array<Record<string, unknown>> = [];

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of rates) if (now - entry.startedAt >= config.rateWindowMs) rates.delete(ip);
    for (const [ip, entry] of authRates) if (now - entry.startedAt >= config.rateWindowMs) authRates.delete(ip);
    for (const [ip, entry] of penalties) if (now - entry.startedAt >= config.banWindowMs) penalties.delete(ip);
    for (const [ip, entry] of bans) if (entry.expiresAt <= now) bans.delete(ip);
  }, Math.min(config.rateWindowMs, config.banWindowMs, 60_000));
  cleanup.unref();

  function boundedSet(map: Map<string, unknown>, key: string, value: unknown) {
    if (!map.has(key) && map.size >= MAX_TRACKED_IPS) map.delete(map.keys().next().value as string);
    map.set(key, value);
  }

  function addPenalty(ip: string, points: number) {
    if (points === 0 || matchesRule(allowRules, ip)) return;
    const now = Date.now();
    const current = penalties.get(ip);
    const entry = !current || now - current.startedAt >= config.banWindowMs
      ? { startedAt: now, score: points }
      : { startedAt: current.startedAt, score: current.score + points };
    boundedSet(penalties, ip, entry);
    if (entry.score >= config.banThreshold) {
      boundedSet(bans, ip, { score: entry.score, expiresAt: now + config.banMinutes * 60_000 });
      penalties.delete(ip);
    }
  }

  function blocked(req: Request, res: Response, ip: string, status: number, code: string, rule: string, points: number, retryAfter?: number) {
    const path = req.originalUrl.split('?')[0];
    const event = { service: 'gateway', event: 'firewall_block', ip, method: req.method, path, rule, status };
    recentBlocks.push(event);
    if (recentBlocks.length > MAX_BLOCK_EVENTS) recentBlocks.shift();
    console.warn(JSON.stringify(event));
    addPenalty(ip, points);
    if (retryAfter !== undefined) res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfter / 1000))));
    if (status === 413) res.setHeader('Connection', 'close');
    return res.status(status).json({ error: 'Request blocked by gateway security policy', code });
  }

  function decodedUrl(req: Request): string {
    let value = req.originalUrl;
    for (let count = 0; count < 3; count += 1) {
      try {
        const decoded = decodeURIComponent(value);
        if (decoded === value) break;
        value = decoded;
      } catch { break; }
    }
    return value.toLowerCase();
  }

  const wafPatterns: Array<[string, RegExp]> = [
    ['path_traversal', /(?:\.\.[\\/]|%2e|%2f|%5c)/i],
    ['sensitive_file', /(?:^|[\\/])(?:\.env(?:\.|$)|\.git(?:[\\/]|$)|wp-admin(?:[\\/]|$)|etc[\\/]passwd|web\.config|id_rsa)/i],
    ['sql_injection', /(?:union\s+select|\bor\s+['\"]?\d+['\"]?\s*=\s*['\"]?\d+|sleep\s*\(|information_schema|sqlite_master|;\s*drop\s+table)/i],
    ['xss', /(?:<\s*script|javascript\s*:|on(?:error|load)\s*=)/i],
    ['command_injection', /(?:;\s*cat\b|\|\s*nc\b|&&\s*(?:cat|curl|wget)\b)/i],
    ['log4shell', /\$\{\s*jndi\s*:/i],
  ];

  function middleware(req: Request, res: Response, next: NextFunction) {
    if (!config.enabled) return next();
    const ip = normalizeIp(req.ip || req.socket.remoteAddress || 'unknown');
    const path = req.originalUrl.split('?')[0];
    const allowlisted = matchesRule(allowRules, ip);
    if (matchesRule(blockRules, ip)) return blocked(req, res, ip, 403, 'FIREWALL_BLOCKED', 'blocklist', 0);
    const ban = bans.get(ip);
    if (ban && ban.expiresAt > Date.now() && !allowlisted) {
      return blocked(req, res, ip, 403, 'FIREWALL_BLOCKED', 'automatic_ban', 1, ban.expiresAt - Date.now());
    }
    if (!METHODS.has(req.method)) return blocked(req, res, ip, 405, 'FIREWALL_BLOCKED', 'method', 1);
    if (req.originalUrl.length > MAX_URL_LENGTH) return blocked(req, res, ip, 414, 'FIREWALL_BLOCKED', 'url_length', 1);
    const contentLength = Number(req.headers['content-length'] || 0);
    const maxBody = path === '/api/kiosk' || path.startsWith('/api/kiosk/') ? 2 * 1024 * 1024 : 1024 * 1024;
    if (Number.isFinite(contentLength) && contentLength > maxBody) return blocked(req, res, ip, 413, 'FIREWALL_BLOCKED', 'content_length', 1);
    if (config.waf) {
      const candidate = decodedUrl(req);
      const matched = wafPatterns.find(([, pattern]) => pattern.test(candidate))
        || (/\b(?:sqlmap|nikto|nmap|masscan|zgrab| nuclei)\b/i.test(String(req.headers['user-agent'] || ''))
          ? ['scanner_user_agent', /./] as [string, RegExp] : undefined);
      if (matched) return blocked(req, res, ip, 403, 'FIREWALL_BLOCKED', matched[0], 3);
    }
    if (!allowlisted && path !== '/health') {
      const auth = req.method === 'POST' && AUTH_ROUTES.has(path);
      const map = auth ? authRates : rates;
      const max = auth ? config.authRateMax : config.rateMax;
      const now = Date.now();
      const current = map.get(ip);
      const entry = !current || now - current.startedAt >= config.rateWindowMs
        ? { startedAt: now, count: 1 }
        : { startedAt: current.startedAt, count: current.count + 1 };
      boundedSet(map, ip, entry);
      res.setHeader('RateLimit-Limit', String(max));
      res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
      res.setHeader('RateLimit-Reset', String(Math.ceil((entry.startedAt + config.rateWindowMs) / 1000)));
      if (entry.count > max) return blocked(req, res, ip, 429, 'FIREWALL_BLOCKED', auth ? 'auth_rate_limit' : 'rate_limit', 1, entry.startedAt + config.rateWindowMs - now);
    }
    return next();
  }

  return {
    middleware,
    snapshot(): FirewallSnapshot {
      const now = Date.now();
      return {
        enabled: config.enabled,
        waf: config.waf,
        blocklist: config.blocklist,
        allowlist: config.allowlist,
        rates: { general: rates.size, auth: authRates.size, windowMs: config.rateWindowMs, max: config.rateMax, authMax: config.authRateMax },
        bans: Array.from(bans, ([ip, ban]) => ({ ip, expiresAt: ban.expiresAt, score: ban.score })).filter((ban) => ban.expiresAt > now),
        recentBlocks: recentBlocks.slice(),
      };
    },
    unban(ip: string): boolean {
      const normalized = normalizeIp(ip);
      if (!net.isIP(normalized)) throw new Error('Invalid IP address');
      return bans.delete(normalized);
    },
    dispose() {
      clearInterval(cleanup);
      rates.clear(); authRates.clear(); penalties.clear(); bans.clear(); recentBlocks.length = 0;
    },
  };
}
