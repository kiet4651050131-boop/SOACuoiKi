import express from 'express';
import type { Request, Response } from 'express';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { createFirewall, firewallOptionsFromEnv } from './firewall';
import type { FirewallOptions } from './firewall';

export interface GatewayOptions {
  coreServiceUrl?: string;
  identityServiceUrl?: string;
  internalServiceToken?: string;
  timeoutMs?: number;
  identityTimeoutMs?: number;
  publicDir?: string;
  serviceUrls?: Record<string, string>;
  firewall?: FirewallOptions;
}

interface IdentityUser {
  id: number;
  email: string;
  name: string;
  role: string;
  must_change_password: number;
}

class IdentityRejectedError extends Error {}

export function createGateway(options: GatewayOptions = {}) {
  const coreServiceUrl = options.coreServiceUrl ?? process.env.CORE_SERVICE_URL ?? 'http://127.0.0.1:3100';
  const core = new URL(coreServiceUrl);
  if (core.protocol !== 'http:' && core.protocol !== 'https:') {
    throw new Error('CORE_SERVICE_URL must use HTTP or HTTPS');
  }
  const identityServiceUrl = options.identityServiceUrl ?? process.env.IDENTITY_SERVICE_URL ?? 'http://127.0.0.1:3001';
  const identity = new URL(identityServiceUrl);
  if (identity.protocol !== 'http:' && identity.protocol !== 'https:') {
    throw new Error('IDENTITY_SERVICE_URL must use HTTP or HTTPS');
  }
  // Phải dài hơn thời gian trợ lý có thể chờ Ollama; nếu không Gateway sẽ
  // trả 503 sau 5 giây dù Core vẫn đang xử lý bình thường.
  const timeoutMs = options.timeoutMs ?? Number(process.env.GATEWAY_TIMEOUT_MS ?? 35000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error('GATEWAY_TIMEOUT_MS must be a positive integer');
  }
  const identityTimeoutMs = options.identityTimeoutMs ?? Number(process.env.IDENTITY_SERVICE_TIMEOUT_MS ?? 3000);
  if (!Number.isInteger(identityTimeoutMs) || identityTimeoutMs < 1) {
    throw new Error('IDENTITY_SERVICE_TIMEOUT_MS must be a positive integer');
  }
  const internalToken = options.internalServiceToken ?? process.env.INTERNAL_SERVICE_TOKEN
    ?? (process.env.NODE_ENV === 'production' ? '' : 'dev-only-internal-service-token');
  if (!internalToken) throw new Error('INTERNAL_SERVICE_TOKEN is required by the API Gateway');
  if (process.env.NODE_ENV === 'production'
    && (internalToken === 'dev-only-internal-service-token' || Buffer.byteLength(internalToken) < 32)) {
    throw new Error('INTERNAL_SERVICE_TOKEN must be a non-default value with at least 32 bytes in production');
  }

  const identityCache = new Map<string, { expiresAt: number; user: IdentityUser }>();
  const serviceUrls = options.serviceUrls ?? (() => {
    try { return JSON.parse(process.env.SERVICE_STATUS_URLS || '{}') as Record<string, string>; } catch { return {}; }
  })();
  const app = express();
  const { requestLoggingMiddleware } = require('../request-logging') as {
    requestLoggingMiddleware: (service: string) => (req: Request, res: Response, next: () => void) => void;
  };
  app.use(requestLoggingMiddleware('gateway'));
  app.disable('x-powered-by');
  const trustedProxy = process.env.GATEWAY_TRUST_PROXY;
  if (trustedProxy) {
    app.set('trust proxy', /^\d+$/.test(trustedProxy) ? Number(trustedProxy) : trustedProxy);
  }
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
      'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=()',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if ((_req as Request).secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    if ((_req as Request).path.startsWith('/api')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const firewall = createFirewall(options.firewall ?? firewallOptionsFromEnv());
  app.use(firewall.middleware);

  function isPublicAuthRoute(req: Request) {
    const route = req.path.replace(/\/+$/, '') || '/';
    return (req.method === 'GET' && route === '/auth/status')
      || (req.method === 'POST' && [
        '/auth/login',
        '/auth/register',
        '/auth/forgot-password',
        '/auth/reset-password',
        '/auth/2fa/setup',
        '/auth/2fa/confirm',
        '/auth/2fa/verify',
      ].includes(route));
  }

  function invalidateIdentity(userId: number) {
    for (const [token, cached] of identityCache) {
      if (cached.user.id === userId) identityCache.delete(token);
    }
  }

  async function introspect(token: string, requestId = ''): Promise<IdentityUser> {
    const now = Date.now();
    const cached = identityCache.get(token);
    if (cached && cached.expiresAt > now) return cached.user;
    if (cached) identityCache.delete(token);

    const response = await fetch(new URL('/internal/v1/introspect', identity).toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Service-Token': internalToken,
        'X-Request-Id': requestId,
      },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(identityTimeoutMs),
    });
    const result = await response.json().catch(() => null);
    if (response.status === 401) {
      const message = result && (result.message || result.error);
      throw new IdentityRejectedError(Array.isArray(message) ? message.join(', ') : message || 'Phiên đăng nhập hết hạn');
    }
    if (!response.ok) throw new Error(`Identity Service returned HTTP ${response.status}`);
    const user = result as IdentityUser;
    if (!user || !Number.isSafeInteger(user.id) || !user.email || !user.name
      || !['admin', 'hr', 'manager', 'employee'].includes(user.role)
      || ![0, 1].includes(Number(user.must_change_password))) {
      throw new Error('Identity Service returned invalid identity data');
    }
    const validUser = { ...user, must_change_password: Number(user.must_change_password) };
    if (identityCache.size >= 1000) {
      const first = identityCache.keys().next().value;
      if (first) identityCache.delete(first);
    }
    identityCache.set(token, { user: validUser, expiresAt: now + 30000 });
    return validUser;
  }

  async function proxyApi(req: Request, res: Response) {
    const correlationId = String(req.headers['x-request-id'] || '');
    let user: IdentityUser | undefined;
    if (!isPublicAuthRoute(req)) {
      const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
      if (!match) {
        res.status(401).json({ error: 'Chưa đăng nhập' });
        return;
      }
      try {
        user = await introspect(match[1], correlationId);
      } catch (error) {
        if (error instanceof IdentityRejectedError) {
          res.status(401).json({ error: error.message });
          return;
        }
        console.error(`Identity Service request failed: ${error instanceof Error ? error.message : String(error)}`);
        res.status(503).json({
          error: 'Dịch vụ xác thực tạm thời không khả dụng',
          code: 'IDENTITY_SERVICE_UNAVAILABLE',
        });
        return;
      }
      const route = req.path.replace(/\/+$/, '') || '/';
      const allowedDuringPasswordChange = (req.method === 'GET' && route === '/auth/me')
        || (req.method === 'POST' && route === '/auth/change-password');
      if (user.must_change_password && !allowedDuringPasswordChange) {
        res.status(403).json({
          error: 'Bạn cần đổi mật khẩu trước khi tiếp tục',
          code: 'PASSWORD_CHANGE_REQUIRED',
        });
        return;
      }
    }

    const headers: http.OutgoingHttpHeaders = {
      ...req.headers,
      host: core.host,
      'x-forwarded-for': req.ip,
    };
    [
      'authorization',
      'x-internal-service-token',
      'x-user-id',
      'x-user-email',
      'x-user-name',
      'x-user-role',
      'x-user-must-change-password',
    ].forEach((header) => { delete headers[header]; });
    headers['x-internal-service-token'] = internalToken;
    headers['x-request-id'] = correlationId;
    if (user) {
      headers['x-user-id'] = String(user.id);
      headers['x-user-email'] = user.email;
      // HTTP headers must be ASCII-safe. Encode Vietnamese/non-ASCII names
      // before forwarding them to Core; Core decodes this trusted header.
      headers['x-user-name'] = `b64.${Buffer.from(user.name, 'utf8').toString('base64url')}`;
      headers['x-user-role'] = user.role;
      headers['x-user-must-change-password'] = String(user.must_change_password);
    }

    const transport = core.protocol === 'https:' ? https : http;
    let deadline: ReturnType<typeof setTimeout>;
    const upstream = transport.request({
      hostname: core.hostname,
      port: core.port || undefined,
      method: req.method,
      path: req.originalUrl,
      headers,
    }, (upstreamRes) => {
      res.statusCode = upstreamRes.statusCode ?? 502;
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (value !== undefined && !['connection', 'keep-alive', 'transfer-encoding'].includes(name.toLowerCase())) {
          res.setHeader(name, value);
        }
      }
      const chunks: Buffer[] = [];
      upstreamRes.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      upstreamRes.on('end', () => {
        clearTimeout(deadline);
        const statusCode = upstreamRes.statusCode ?? 500;
        const body = Buffer.concat(chunks);
        if (statusCode < 200 || statusCode >= 300) {
          try {
            const payload = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
            if (!payload.request_id) payload.request_id = correlationId;
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.end(JSON.stringify(payload));
          } catch {
            res.end(body);
          }
          return;
        }
        res.end(body);
        const route = req.path.replace(/\/+$/, '') || '/';
        const userMutation = /^\/users\/(\d+)\/(?:role|reset-password)$/.exec(route);
        const deleteUser = /^\/users\/(\d+)$/.exec(route);
        const changesOwnPassword = req.method === 'POST' && route === '/auth/change-password';
        if ((req.method === 'PUT' && userMutation)
          || (req.method === 'POST' && userMutation)
          || (req.method === 'DELETE' && deleteUser)) {
          invalidateIdentity(Number((userMutation || deleteUser)![1]));
        } else if (changesOwnPassword && user) {
          invalidateIdentity(user.id);
        }
      });
      upstreamRes.on('error', (error: Error) => {
        if (!res.destroyed) res.destroy(error);
      });
    });

    deadline = setTimeout(() => {
      upstream.destroy(new Error(`Core service timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    upstream.setTimeout(timeoutMs, () => {
      upstream.destroy(new Error(`Core service timed out after ${timeoutMs}ms`));
    });
    upstream.on('error', (error: Error) => {
      clearTimeout(deadline);
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      console.error(`Core service request failed: ${error.message}`);
      res.status(503).json({
        error: 'Dịch vụ HRM tạm thời không khả dụng',
        code: 'CORE_SERVICE_UNAVAILABLE',
      });
    });
    req.on('aborted', () => upstream.destroy());
    res.on('close', () => {
      if (!res.writableEnded) upstream.destroy();
    });
    req.pipe(upstream);
  }

  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'hrm-api-gateway' }));
  app.get('/api/service-status', async (req, res) => {
    const requestId = String(req.headers['x-request-id'] || '');
    const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!match) return res.status(401).json({ error: 'ChÆ°a Ä‘Äƒng nháº­p', request_id: requestId });
    try {
      const user = await introspect(match[1], requestId);
      if (user.role !== 'admin') return res.status(403).json({ error: 'Chá»‰ Admin Ä‘Æ°á»£c xem tráº¡ng thÃ¡i service', request_id: requestId });
    } catch (error) {
      return res.status(503).json({ error: error instanceof Error ? error.message : 'Identity Service unavailable', request_id: requestId });
    }
    const targets = Object.entries(serviceUrls).filter(([, url]) => Boolean(url));
    const services = await Promise.all(targets.map(async ([name, url]) => {
      const started = Date.now();
      try {
        const response = await fetch(new URL('/health', url), { signal: AbortSignal.timeout(1000) });
        return { name, status: response.ok ? 'up' : 'down', latency_ms: Date.now() - started };
      } catch {
        return { name, status: 'down', latency_ms: Date.now() - started };
      }
    }));
    return res.json({ services: [{ name: 'gateway', status: 'up', latency_ms: 0 }, ...services], checked_at: new Date().toISOString(), request_id: requestId });
  });
  async function requireAdmin(req: Request, res: Response): Promise<boolean> {
    const requestId = String(req.headers['x-request-id'] || '');
    const match = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!match) { res.status(401).json({ error: 'Chưa đăng nhập', request_id: requestId }); return false; }
    try {
      const user = await introspect(match[1], requestId);
      if (user.role !== 'admin') { res.status(403).json({ error: 'Chỉ Admin được phép', request_id: requestId }); return false; }
      return true;
    } catch (error) {
      if (error instanceof IdentityRejectedError) res.status(401).json({ error: error.message, request_id: requestId });
      else res.status(503).json({ error: 'Dịch vụ xác thực tạm thời không khả dụng', code: 'IDENTITY_SERVICE_UNAVAILABLE', request_id: requestId });
      return false;
    }
  }
  app.get('/api/firewall/status', async (req, res) => {
    if (await requireAdmin(req, res)) res.json(firewall.snapshot());
  });
  app.delete('/api/firewall/bans/:ip', async (req, res) => {
    if (!(await requireAdmin(req, res))) return;
    try {
      if (!firewall.unban(req.params.ip)) return res.status(404).json({ error: 'Không tìm thấy IP bị khóa' });
      return res.status(204).end();
    } catch {
      return res.status(400).json({ error: 'Địa chỉ IP không hợp lệ' });
    }
  });
  app.use('/api', (req: Request, res: Response) => {
    void proxyApi(req, res).catch((error: unknown) => {
      console.error(`API Gateway request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) {
        res.status(503).json({
          error: 'Dịch vụ HRM tạm thời không khả dụng',
          code: 'CORE_SERVICE_UNAVAILABLE',
        });
      }
    });
  });

  app.use(['/vendor/human', '/models'], (_req, res) => res.status(404).json({ error: 'Không tìm thấy tài nguyên' }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Không tìm thấy API' }));
  app.use(express.static(options.publicDir ?? path.join(__dirname, '..', 'public')));
  return app;
}
