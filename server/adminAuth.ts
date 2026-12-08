import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AdminAuthStoreConfig {
  dataFilePath: string;
  envPasscode?: string;
  sessionSecret?: string;
}

interface ClaimedPasscodeRecord {
  saltHex: string;
  hashHex: string;
  claimedAtIso: string;
}

export interface AdminStatusResult {
  configuredViaEnv: boolean;
  claimed: boolean;
  isReady: boolean;
}

const DEFAULT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

export function createAdminAuthManager(config: AdminAuthStoreConfig) {
  const runtimeSecret =
    config.sessionSecret && config.sessionSecret.trim().length >= 16
      ? Buffer.from(config.sessionSecret.trim(), 'utf8')
      : crypto.randomBytes(32);

  const revokedTokens = new Map<string, number>();
  const failedAttempts = new Map<string, { count: number; resetAt: number }>();

  const pruneExpired = (now = Date.now()) => {
    for (const [token, exp] of revokedTokens.entries()) {
      if (now >= exp) {
        revokedTokens.delete(token);
      }
    }
    for (const [key, entry] of failedAttempts.entries()) {
      if (now > entry.resetAt) {
        failedAttempts.delete(key);
      }
    }
  };

  const getEnvPasscode = (): string => (config.envPasscode ?? process.env.ADMIN_PASSCODE ?? '').trim();

  const readClaimedRecord = (): ClaimedPasscodeRecord | null => {
    try {
      if (!fs.existsSync(config.dataFilePath)) return null;
      const raw = fs.readFileSync(config.dataFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ClaimedPasscodeRecord>;
      if (
        typeof parsed.saltHex === 'string' &&
        typeof parsed.hashHex === 'string' &&
        parsed.saltHex.length >= 16 &&
        parsed.hashHex.length >= 32
      ) {
        return {
          saltHex: parsed.saltHex,
          hashHex: parsed.hashHex,
          claimedAtIso: typeof parsed.claimedAtIso === 'string' ? parsed.claimedAtIso : '',
        };
      }
      return null;
    } catch {
      return null;
    }
  };

  const getStatus = (): AdminStatusResult => {
    const configuredViaEnv = getEnvPasscode().length > 0;
    const claimed = readClaimedRecord() !== null;
    return {
      configuredViaEnv,
      claimed,
      isReady: configuredViaEnv || claimed,
    };
  };

  const claimPasscode = (password: string): { ok: true } | { ok: false; status: number; error: string } => {
    const trimmed = typeof password === 'string' ? password.trim() : '';
    if (trimmed.length < 6 || trimmed.length > 64) {
      return { ok: false, status: 400, error: 'Password Admin harus 6 hingga 64 karakter.' };
    }

    if (getEnvPasscode().length > 0 || readClaimedRecord() !== null) {
      return { ok: false, status: 409, error: 'Password Admin sudah diatur sebelumnya.' };
    }

    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashBuf = crypto.scryptSync(trimmed, Buffer.from(saltHex, 'hex'), 64);
    const record: ClaimedPasscodeRecord = {
      saltHex,
      hashHex: hashBuf.toString('hex'),
      claimedAtIso: new Date().toISOString(),
    };

    const dir = path.dirname(config.dataFilePath);
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(config.dataFilePath, JSON.stringify(record, null, 2), {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        return { ok: false, status: 409, error: 'Password Admin sudah diatur sebelumnya.' };
      }
      throw err;
    }
    return { ok: true };
  };

  const checkRateLimit = (clientKey: string): string | null => {
    const now = Date.now();
    pruneExpired(now);
    const entry = failedAttempts.get(clientKey);
    if (!entry) return null;
    if (now > entry.resetAt) {
      failedAttempts.delete(clientKey);
      return null;
    }
    if (entry.count >= 10) {
      return 'Terlalu banyak percobaan password salah. Tunggu beberapa menit lagi.';
    }
    return null;
  };

  const recordFailure = (clientKey: string) => {
    const now = Date.now();
    pruneExpired(now);
    const entry = failedAttempts.get(clientKey);
    if (!entry || now > entry.resetAt) {
      failedAttempts.set(clientKey, { count: 1, resetAt: now + 5 * 60 * 1000 });
    } else {
      entry.count += 1;
    }
  };

  const clearFailures = (clientKey: string) => {
    failedAttempts.delete(clientKey);
  };

  const verifyPasscode = (
    password: string,
    clientKey = 'default'
  ): { ok: true } | { ok: false; status: number; error: string } => {
    const rateErr = checkRateLimit(clientKey);
    if (rateErr) {
      return { ok: false, status: 429, error: rateErr };
    }

    const candidate = typeof password === 'string' ? password.trim() : '';
    if (!candidate) {
      return { ok: false, status: 400, error: 'Masukkan password Admin / Owner.' };
    }

    // Precedence: environment secret always overrides any claimed fallback hash
    const envPass = getEnvPasscode();
    if (envPass.length > 0) {
      const a = crypto.createHash('sha256').update(candidate, 'utf8').digest();
      const b = crypto.createHash('sha256').update(envPass, 'utf8').digest();
      if (crypto.timingSafeEqual(a, b)) {
        clearFailures(clientKey);
        return { ok: true };
      }
      recordFailure(clientKey);
      return { ok: false, status: 401, error: 'Password Admin / Owner tidak cocok.' };
    }

    const claimed = readClaimedRecord();
    if (!claimed) {
      return {
        ok: false,
        status: 400,
        error: 'Password Admin belum diatur. Silakan atur password Admin terlebih dahulu.',
      };
    }

    const expectedBuf = Buffer.from(claimed.hashHex, 'hex');
    const actualBuf = crypto.scryptSync(candidate, Buffer.from(claimed.saltHex, 'hex'), expectedBuf.length);
    if (expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      clearFailures(clientKey);
      return { ok: true };
    }

    recordFailure(clientKey);
    return { ok: false, status: 401, error: 'Password Admin / Owner tidak cocok.' };
  };

  const issueToken = (): string => {
    const payloadObj = {
      role: 'pengurus',
      jti: crypto.randomUUID(),
      exp: Date.now() + DEFAULT_TOKEN_TTL_MS,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', runtimeSecret)
      .update(payloadB64)
      .digest('base64url');
    return `${payloadB64}.${sigB64}`;
  };

  const verifyToken = (token: string): boolean => {
    if (!token) return false;
    pruneExpired();
    if (revokedTokens.has(token)) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return false;

    const expectedSig = crypto
      .createHmac('sha256', runtimeSecret)
      .update(payloadB64)
      .digest('base64url');
    const actualBuf = Buffer.from(sigB64, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return false;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        role?: string;
        exp?: number;
      };
      return parsed.role === 'pengurus' && typeof parsed.exp === 'number' && Date.now() < parsed.exp;
    } catch {
      return false;
    }
  };

  const revokeToken = (token: string) => {
    if (!token) return;
    pruneExpired();
    let exp = Date.now() + DEFAULT_TOKEN_TTL_MS;
    const parts = token.split('.');
    if (parts.length === 2 && parts[0]) {
      try {
        const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as { exp?: number };
        if (typeof parsed.exp === 'number' && Number.isFinite(parsed.exp)) {
          exp = parsed.exp;
        }
      } catch {
        // Keep default TTL if token cannot be parsed
      }
    }
    if (exp > Date.now()) {
      revokedTokens.set(token, exp);
    }
  };

  return {
    getStatus,
    claimPasscode,
    verifyPasscode,
    issueToken,
    verifyToken,
    revokeToken,
  };
}
