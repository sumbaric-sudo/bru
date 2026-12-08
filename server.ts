import 'dotenv/config';
import http from 'node:http';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import { createAdminAuthManager } from './server/adminAuth.ts';
import { createCoopSyncStore } from './server/coopSyncStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const ADMIN_COOKIE_NAME = 'sawitkas_admin';
const ADMIN_COOKIE_TTL_SEC = 12 * 60 * 60;
const WS_COOP_PATH = '/ws/coop';

const adminAuth = createAdminAuthManager({
  dataFilePath: path.resolve(__dirname, '.data', 'admin-auth.json'),
  sessionSecret: process.env.ADMIN_SESSION_SECRET,
});

const coopSync = createCoopSyncStore({
  dataFilePath: path.resolve(__dirname, '.data', 'coop-sync.json'),
  tokenSecret: process.env.FARMER_SESSION_SECRET || process.env.ADMIN_SESSION_SECRET,
});

function extractBearerToken(headerValue: string | undefined): string {
  if (!headerValue) return '';
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match ? match[1].trim() : '';
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function extractAdminTokenFromReq(req: express.Request): string {
  const bearer = extractBearerToken(req.header('authorization'));
  if (bearer) return bearer;
  const cookies = parseCookies(req.header('cookie'));
  return cookies[ADMIN_COOKIE_NAME] || '';
}

function extractFarmerTokenFromReq(req: express.Request): string {
  const headerToken = req.header('x-farmer-token')?.trim();
  if (headerToken) return headerToken;
  return extractBearerToken(req.header('authorization'));
}

function isHttpsRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const proto = req.header('x-forwarded-proto');
  if (!proto) return false;
  return proto.split(',')[0].trim().toLowerCase() === 'https';
}

function setAdminSessionCookie(req: express.Request, res: express.Response, token: string) {
  const cookieAttrs = isHttpsRequest(req)
    ? 'Secure; SameSite=None; Partitioned'
    : 'SameSite=Lax';
  res.setHeader(
    'Set-Cookie',
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${ADMIN_COOKIE_TTL_SEC}; ${cookieAttrs}`
  );
}

function clearAdminSessionCookie(req: express.Request, res: express.Response) {
  const cookieAttrs = isHttpsRequest(req)
    ? 'Secure; SameSite=None; Partitioned'
    : 'SameSite=Lax';
  res.setHeader(
    'Set-Cookie',
    `${ADMIN_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; ${cookieAttrs}`
  );
}

function isSameOriginHost(
  originHeader: string | undefined,
  forwardedHostHeader: string | string[] | undefined,
  hostHeader: string | undefined
): boolean {
  if (!originHeader) return false;
  const rawForwarded = Array.isArray(forwardedHostHeader)
    ? forwardedHostHeader[0]
    : forwardedHostHeader;
  const expectedHost = (rawForwarded || hostHeader || '').split(',')[0].trim();
  if (!expectedHost) return false;
  try {
    return new URL(originHeader).host === expectedHost;
  } catch {
    return false;
  }
}

function isSameOriginOrCustomHeader(req: express.Request): boolean {
  const originHeader = req.header('origin');
  if (originHeader) {
    return isSameOriginHost(
      originHeader,
      req.header('x-forwarded-host'),
      req.header('host')
    );
  }
  return req.header('x-requested-with') === 'SawitKas';
}

interface CoopWsMeta {
  role: 'admin' | 'farmer' | 'unauthenticated';
  uid?: string;
  adminToken?: string;
  cookieAdminToken?: string;
  isAlive: boolean;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const wsMetaMap = new WeakMap<WebSocket, CoopWsMeta>();

  const sendWsJson = (ws: WebSocket, payload: unknown) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  const broadcastToAdmins = (payload: unknown) => {
    const serialized = JSON.stringify(payload);
    for (const client of wss.clients) {
      const meta = wsMetaMap.get(client);
      if (client.readyState !== WebSocket.OPEN || meta?.role !== 'admin') continue;
      if (!meta.adminToken || !adminAuth.verifyToken(meta.adminToken)) {
        meta.role = 'unauthenticated';
        meta.adminToken = undefined;
        continue;
      }
      client.send(serialized);
    }
  };

  const broadcastToFarmer = (uid: string, payload: unknown) => {
    const serialized = JSON.stringify(payload);
    for (const client of wss.clients) {
      const meta = wsMetaMap.get(client);
      if (client.readyState === WebSocket.OPEN && meta?.role === 'farmer' && meta.uid === uid) {
        client.send(serialized);
      }
    }
  };

  wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
    const cookies = parseCookies(req.headers.cookie);
    const cookieAdminToken = cookies[ADMIN_COOKIE_NAME] || '';
    const meta: CoopWsMeta = {
      role: 'unauthenticated',
      cookieAdminToken: cookieAdminToken || undefined,
      isAlive: true,
    };
    wsMetaMap.set(ws, meta);

    ws.on('pong', () => {
      const current = wsMetaMap.get(ws);
      if (current) current.isAlive = true;
    });

    ws.on('message', (raw) => {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      if (text.length > 8192) {
        sendWsJson(ws, { type: 'auth:error', error: 'Pesan terlalu besar.' });
        return;
      }

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }

      const current = wsMetaMap.get(ws);
      if (!current) return;
      current.isAlive = true;

      if (msg.type === 'ping') {
        sendWsJson(ws, { type: 'pong' });
        return;
      }

      if (msg.type === 'auth:admin') {
        const candidateToken =
          typeof msg.token === 'string' && msg.token.trim()
            ? msg.token.trim()
            : current.cookieAdminToken || '';
        if (!adminAuth.verifyToken(candidateToken)) {
          sendWsJson(ws, { type: 'auth:error', error: 'Sesi Admin tidak valid.' });
          return;
        }
        current.role = 'admin';
        current.uid = undefined;
        current.adminToken = candidateToken;
        sendWsJson(ws, { type: 'auth:ok', role: 'admin' });
        return;
      }

      if (msg.type === 'auth:farmer') {
        const uid = typeof msg.uid === 'string' ? msg.uid.trim() : '';
        const token = typeof msg.token === 'string' ? msg.token.trim() : '';
        if (!uid || !coopSync.verifyFarmerToken(token, uid)) {
          sendWsJson(ws, { type: 'auth:error', error: 'Token pemantauan akun petani tidak valid.' });
          return;
        }
        current.role = 'farmer';
        current.uid = uid;
        sendWsJson(ws, { type: 'auth:ok', role: 'farmer', uid });

        // Resolve immediate race condition if Admin approved before WS handshake finished
        const statusRes = coopSync.getApprovalStatus(uid, token);
        if (statusRes.ok && statusRes.approvalStatus === 'approved') {
          sendWsJson(ws, {
            type: 'member:approved',
            member: statusRes.member,
            keyVault: statusRes.keyVault ?? null,
            blocks: statusRes.blocks ?? [],
            transactions: statusRes.transactions ?? [],
          });
        } else if (statusRes.ok && statusRes.approvalStatus === 'rejected') {
          sendWsJson(ws, {
            type: 'member:rejected',
            member: statusRes.member,
            reason:
              statusRes.member.rejectionReason ||
              'Pendaftaran akun Anda ditolak oleh Admin / Owner Koperasi.',
          });
        }
      }
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      const meta = wsMetaMap.get(client);
      if (!meta) continue;
      if (!meta.isAlive) {
        client.terminate();
        continue;
      }
      meta.isAlive = false;
      client.ping();
    }
  }, 25000);
  heartbeatInterval.unref();

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      return;
    }
    if (pathname !== WS_COOP_PATH) {
      return;
    }

    const originHeader = req.headers.origin;
    if (
      originHeader &&
      !isSameOriginHost(originHeader, req.headers['x-forwarded-host'], req.headers.host)
    ) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  // Prevent caching on auth and sync endpoints
  app.use(['/api/admin', '/api/coop'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/admin/status', (_req, res) => {
    res.json(adminAuth.getStatus());
  });

  app.post('/api/admin/claim', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan pengaturan Admin tidak valid.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const result = adminAuth.claimPasscode(password);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    const token = adminAuth.issueToken();
    setAdminSessionCookie(req, res, token);
    res.status(201).json({ token, role: 'pengurus' });
  });

  app.post('/api/admin/login', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan masuk Admin tidak valid.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const clientKey = req.ip || 'local';
    const result = adminAuth.verifyPasscode(password, clientKey);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    const token = adminAuth.issueToken();
    setAdminSessionCookie(req, res, token);
    res.json({ token, role: 'pengurus' });
  });

  app.get('/api/admin/session', (req, res) => {
    const token = extractAdminTokenFromReq(req);
    if (!adminAuth.verifyToken(token)) {
      res.json({ valid: false });
      return;
    }
    res.json({ valid: true, role: 'pengurus' });
  });

  app.post('/api/admin/logout', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan keluar tidak valid.' });
      return;
    }
    const token = extractAdminTokenFromReq(req);
    adminAuth.revokeToken(token);
    clearAdminSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Cooperative Encrypted Sync & Real-Time Account Approval Endpoints
  app.post('/api/coop/register', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan pendaftaran tidak valid.' });
      return;
    }
    const result = coopSync.registerFarmer({
      member: req.body?.member,
      pin: req.body?.pin,
      keyVault: req.body?.keyVault,
      initialBlock: req.body?.initialBlock,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    broadcastToAdmins({
      type: 'member:pending',
      member: result.member,
    });
    res.status(201).json({ member: result.member, farmerToken: result.farmerToken });
  });

  app.get('/api/coop/approval-status', (req, res) => {
    const uid = typeof req.query.uid === 'string' ? req.query.uid : '';
    const farmerToken = extractFarmerTokenFromReq(req);
    const result = coopSync.getApprovalStatus(uid, farmerToken);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({
      approvalStatus: result.approvalStatus,
      member: result.member,
      ...(result.approvalStatus === 'approved'
        ? {
            keyVault: result.keyVault ?? null,
            blocks: result.blocks ?? [],
            transactions: result.transactions ?? [],
          }
        : {}),
    });
  });

  app.post('/api/coop/cancel-pending', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan pembatalan tidak valid.' });
      return;
    }
    const uid = typeof req.body?.uid === 'string' ? req.body.uid : '';
    const farmerToken = extractFarmerTokenFromReq(req);
    const result = coopSync.cancelPendingFarmer(uid, farmerToken);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    broadcastToAdmins({
      type: 'vault:updated',
      memberId: result.uid,
    });
    res.json({ ok: true });
  });

  app.post('/api/coop/approve', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan persetujuan akun tidak valid.' });
      return;
    }
    const adminToken = extractAdminTokenFromReq(req);
    if (!adminAuth.verifyToken(adminToken)) {
      res.status(401).json({ error: 'Hanya Admin / Owner terautentikasi yang dapat menyetujui akun baru.' });
      return;
    }
    const uid = typeof req.body?.uid === 'string' ? req.body.uid : '';
    const result = coopSync.approveMember(uid);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    broadcastToFarmer(result.member.uid, {
      type: 'member:approved',
      member: result.member,
      keyVault: result.keyVault,
      blocks: result.blocks,
      transactions: result.transactions,
    });
    broadcastToAdmins({
      type: 'vault:updated',
      memberId: result.member.uid,
      approvalStatus: 'approved',
    });
    res.json({ ok: true, member: result.member });
  });

  app.post('/api/coop/reject', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan penolakan akun tidak valid.' });
      return;
    }
    const adminToken = extractAdminTokenFromReq(req);
    if (!adminAuth.verifyToken(adminToken)) {
      res.status(401).json({ error: 'Hanya Admin / Owner terautentikasi yang dapat menolak akun baru.' });
      return;
    }
    const uid = typeof req.body?.uid === 'string' ? req.body.uid : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    const result = coopSync.rejectMember(uid, reason);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    broadcastToFarmer(result.member.uid, {
      type: 'member:rejected',
      member: result.member,
      reason: result.member.rejectionReason,
    });
    broadcastToAdmins({
      type: 'vault:updated',
      memberId: result.member.uid,
      approvalStatus: 'rejected',
    });
    res.json({ ok: true, member: result.member });
  });

  app.post('/api/coop/sync', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan sinkronisasi tidak valid.' });
      return;
    }
    const adminToken = extractAdminTokenFromReq(req);
    const adminVerified = adminAuth.verifyToken(adminToken);
    const farmerToken = extractFarmerTokenFromReq(req);

    const result = coopSync.syncMemberRecords({
      member: req.body?.member,
      keyVault: req.body?.keyVault,
      blocks: req.body?.blocks,
      transactions: req.body?.transactions,
      deletedTxIds: req.body?.deletedTxIds,
      auth: {
        adminVerified,
        farmerToken,
      },
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    if (
      result.syncedTxCount > 0 ||
      result.syncedBlockCount > 0 ||
      (Array.isArray(req.body?.deletedTxIds) && req.body.deletedTxIds.length > 0)
    ) {
      broadcastToAdmins({
        type: 'vault:updated',
        memberId: typeof req.body?.member?.uid === 'string' ? req.body.member.uid : undefined,
      });
    }
    res.json({
      ok: true,
      syncedTxCount: result.syncedTxCount,
      syncedBlockCount: result.syncedBlockCount,
      ...(result.farmerToken ? { farmerToken: result.farmerToken } : {}),
    });
  });

  app.post('/api/coop/recover', (req, res) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Permintaan pemulihan tidak valid.' });
      return;
    }
    const memberCode = typeof req.body?.memberCode === 'string' ? req.body.memberCode : '';
    const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
    const clientKey = req.ip || 'local';
    const result = coopSync.recoverFarmer(memberCode, pin, clientKey);
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        ...(result.approvalStatus ? { approvalStatus: result.approvalStatus } : {}),
        ...(result.member ? { member: result.member } : {}),
        ...(result.farmerToken ? { farmerToken: result.farmerToken } : {}),
      });
      return;
    }
    res.json({
      member: result.member,
      farmerToken: result.farmerToken,
      keyVault: result.keyVault,
      blocks: result.blocks,
      transactions: result.transactions,
    });
  });

  app.get('/api/coop/vault', (req, res) => {
    const token = extractAdminTokenFromReq(req);
    if (!adminAuth.verifyToken(token)) {
      res.status(401).json({ error: 'Hanya Admin / Owner terautentikasi yang dapat melihat brankas koperasi.' });
      return;
    }
    res.json(coopSync.getAdminVault());
  });

  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
  });

  if (isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`SawitKas server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SawitKas server:', err);
  process.exit(1);
});
