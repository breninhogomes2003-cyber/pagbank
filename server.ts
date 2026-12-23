import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';

type LeadStatus = 'pendente' | 'enviado' | 'concluido';

interface WhatsappLeadRecord {
  id: string;
  phoneFormatted: string;
  phoneDigits: string;
  channel: 'whatsapp';
  status: LeadStatus;
  createdAt: string;
  updatedAt?: string;
}

interface StoredAdminCredential {
  loginNormalized: string;
  salt: string;
  passwordHash: string;
  createdAt: string;
}

interface SessionRecord {
  login: string;
  createdAt: number;
  expiresAt: number;
}

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const LEADS_FILE = path.join(DATA_DIR, 'leads.json');
const ADMIN_FILE = path.join(DATA_DIR, 'admin.json');

const PHONE_FORMATTED_REGEX = /^\([0-9]{2}\) [0-9]{4,5}-[0-9]{4}$/;
const PHONE_DIGITS_REGEX = /^[0-9]{10,11}$/;
const LEAD_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_STATUSES: ReadonlySet<string> = new Set<LeadStatus>([
  'pendente',
  'enviado',
  'concluido',
]);

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 10;

const sessions = new Map<string, SessionRecord>();
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function normalizeLogin(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function timingSafeTextEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

function hashPasswordScrypt(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString('hex');
}

function verifyPasswordScrypt(password: string, saltHex: string, expectedHex: string): boolean {
  const derived = crypto.scryptSync(password, saltHex, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function getEnvCredentials(): { login: string; password: string } | null {
  const login = process.env.ADMIN_LOGIN?.trim() ?? '';
  const password = process.env.ADMIN_PASSWORD ?? '';
  if (!login || !password) return null;
  return { login, password };
}

function readStoredAdmin(): StoredAdminCredential | null {
  try {
    if (!fs.existsSync(ADMIN_FILE)) return null;
    const raw = fs.readFileSync(ADMIN_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredAdminCredential>;
    if (
      typeof parsed.loginNormalized === 'string' &&
      typeof parsed.salt === 'string' &&
      typeof parsed.passwordHash === 'string'
    ) {
      return {
        loginNormalized: parsed.loginNormalized,
        salt: parsed.salt,
        passwordHash: parsed.passwordHash,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}

function readLeads(): WhatsappLeadRecord[] {
  try {
    if (!fs.existsSync(LEADS_FILE)) return [];
    const raw = fs.readFileSync(LEADS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as WhatsappLeadRecord[];
  } catch {
    return [];
  }
}

function writeLeadsAtomic(leads: WhatsappLeadRecord[]): void {
  ensureDataDir();
  const tmpPath = `${LEADS_FILE}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(leads, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, LEADS_FILE);
}

function formatBrazilianPhone(digits: string): string {
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
    return false;
  }
  entry.count += 1;
  return true;
}

function clearRateLimit(key: string): void {
  loginAttempts.delete(key);
}

function createSession(login: string): string {
  const now = Date.now();
  for (const [token, record] of sessions.entries()) {
    if (now > record.expiresAt) {
      sessions.delete(token);
    }
  }
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, {
    login,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  return token;
}

function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 && token.length <= 256 ? token : null;
}

function requireAdmin(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Não autorizado.' });
    return;
  }
  const session = sessions.get(token);
  if (!session || Date.now() > session.expiresAt) {
    sessions.delete(token);
    res.status(401).json({ error: 'Sessão expirada. Faça login novamente.' });
    return;
  }
  next();
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  // Public lead submission
  app.post('/api/leads', (req, res) => {
    const body = req.body as Record<string, unknown> | undefined;
    const rawPhone = typeof body?.phone === 'string' ? body.phone : '';
    const digits = rawPhone.replace(/\D/g, '');

    if (!PHONE_DIGITS_REGEX.test(digits)) {
      res.status(400).json({ error: 'Digite um número de WhatsApp válido com DDD.' });
      return;
    }

    const formatted = formatBrazilianPhone(digits);
    if (!PHONE_FORMATTED_REGEX.test(formatted)) {
      res.status(400).json({ error: 'Formato de número inválido.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const lead: WhatsappLeadRecord = {
      id: crypto.randomUUID(),
      phoneFormatted: formatted,
      phoneDigits: digits,
      channel: 'whatsapp',
      status: 'pendente',
      createdAt: nowIso,
    };

    try {
      const leads = readLeads();
      leads.unshift(lead);
      writeLeadsAtomic(leads);
      res.status(201).json({ ok: true, id: lead.id, phoneFormatted: lead.phoneFormatted });
    } catch (error) {
      console.error('Failed to save lead:', error);
      res.status(500).json({ error: 'Erro interno ao salvar seu número.' });
    }
  });

  // Admin auth status (never leaks credentials)
  app.get('/api/admin/status', (_req, res) => {
    const envCreds = getEnvCredentials();
    const stored = readStoredAdmin();
    res.json({
      usingEnvCredentials: envCreds !== null,
      needsSetup: envCreds === null && stored === null,
    });
  });

  // One-time first-run admin setup (disabled when env credentials exist or already claimed)
  app.post('/api/admin/setup', (req, res) => {
    const clientKey = `setup:${req.ip || 'unknown'}`;
    if (!checkRateLimit(clientKey)) {
      res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
      return;
    }

    if (getEnvCredentials() !== null) {
      res.status(409).json({ error: 'As credenciais já estão configuradas no servidor.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const rawLogin = typeof body?.login === 'string' ? body.login.trim() : '';
    const rawPassword = typeof body?.password === 'string' ? body.password : '';
    const loginNormalized = normalizeLogin(rawLogin);

    if (loginNormalized.length < 3 || loginNormalized.length > 64) {
      res.status(400).json({ error: 'O login deve ter entre 3 e 64 caracteres.' });
      return;
    }
    if (rawPassword.length < 6 || rawPassword.length > 128) {
      res.status(400).json({ error: 'A senha deve ter entre 6 e 128 caracteres.' });
      return;
    }

    try {
      ensureDataDir();
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashPasswordScrypt(rawPassword, salt);
      const record: StoredAdminCredential = {
        loginNormalized,
        salt,
        passwordHash,
        createdAt: new Date().toISOString(),
      };
      // Atomic exclusive write prevents race-condition re-claiming
      fs.writeFileSync(ADMIN_FILE, JSON.stringify(record, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
      clearRateLimit(clientKey);
      const token = createSession(rawLogin);
      res.status(201).json({ ok: true, token, login: rawLogin });
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === 'EEXIST'
      ) {
        res.status(409).json({ error: 'O administrador já foi configurado.' });
        return;
      }
      console.error('Failed to setup admin:', error);
      res.status(500).json({ error: 'Erro interno ao configurar o administrador.' });
    }
  });

  // Admin login
  app.post('/api/admin/login', (req, res) => {
    const clientKey = `login:${req.ip || 'unknown'}`;
    if (!checkRateLimit(clientKey)) {
      res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    const rawLogin = typeof body?.login === 'string' ? body.login.trim() : '';
    const rawPassword = typeof body?.password === 'string' ? body.password : '';

    if (!rawLogin || !rawPassword || rawLogin.length > 128 || rawPassword.length > 256) {
      res.status(400).json({ error: 'Preencha o login e a senha.' });
      return;
    }

    const inputLoginNorm = normalizeLogin(rawLogin);
    const envCreds = getEnvCredentials();

    let valid = false;
    let displayLogin = rawLogin;

    if (envCreds !== null) {
      const envLoginNorm = normalizeLogin(envCreds.login);
      const loginMatches = timingSafeTextEqual(inputLoginNorm, envLoginNorm);
      const passwordMatches = timingSafeTextEqual(rawPassword, envCreds.password);
      valid = loginMatches && passwordMatches;
      displayLogin = envCreds.login;
    } else {
      const stored = readStoredAdmin();
      if (!stored) {
        res.status(409).json({
          error: 'Configure o login e a senha de administrador antes de entrar.',
          needsSetup: true,
        });
        return;
      }
      const loginMatches = timingSafeTextEqual(inputLoginNorm, stored.loginNormalized);
      const passwordMatches = verifyPasswordScrypt(
        rawPassword,
        stored.salt,
        stored.passwordHash
      );
      valid = loginMatches && passwordMatches;
    }

    if (!valid) {
      res.status(401).json({ error: 'Login ou senha inválidos.' });
      return;
    }

    clearRateLimit(clientKey);
    const token = createSession(displayLogin);
    res.json({ ok: true, token, login: displayLogin });
  });

  // Admin logout
  app.post('/api/admin/logout', (req, res) => {
    const token = extractBearerToken(req);
    if (token) {
      sessions.delete(token);
    }
    res.json({ ok: true });
  });

  // Verify session
  app.get('/api/admin/session', requireAdmin, (req, res) => {
    const token = extractBearerToken(req);
    const session = token ? sessions.get(token) : undefined;
    res.json({ ok: true, login: session?.login ?? '' });
  });

  // Protected leads endpoints
  app.get('/api/admin/leads', requireAdmin, (_req, res) => {
    const leads = readLeads().slice(0, 500);
    res.json({ leads });
  });

  app.patch('/api/admin/leads/:id', requireAdmin, (req, res) => {
    const leadId = String(req.params.id ?? '');
    if (!LEAD_ID_REGEX.test(leadId)) {
      res.status(400).json({ error: 'ID inválido.' });
      return;
    }
    const body = req.body as Record<string, unknown> | undefined;
    const nextStatus = typeof body?.status === 'string' ? body.status : '';
    if (!VALID_STATUSES.has(nextStatus)) {
      res.status(400).json({ error: 'Status inválido.' });
      return;
    }

    const leads = readLeads();
    const index = leads.findIndex((item) => item.id === leadId);
    if (index === -1) {
      res.status(404).json({ error: 'Registro não encontrado.' });
      return;
    }

    const updated: WhatsappLeadRecord = {
      ...leads[index],
      status: nextStatus as LeadStatus,
      updatedAt: new Date().toISOString(),
    };
    leads[index] = updated;
    writeLeadsAtomic(leads);
    res.json({ ok: true, lead: updated });
  });

  app.delete('/api/admin/leads/:id', requireAdmin, (req, res) => {
    const leadId = String(req.params.id ?? '');
    if (!LEAD_ID_REGEX.test(leadId)) {
      res.status(400).json({ error: 'ID inválido.' });
      return;
    }

    const leads = readLeads();
    const next = leads.filter((item) => item.id !== leadId);
    if (next.length === leads.length) {
      res.status(404).json({ error: 'Registro não encontrado.' });
      return;
    }
    writeLeadsAtomic(next);
    res.json({ ok: true });
  });

  // Mount Vite in dev or serve built assets in prod
  if (!IS_PRODUCTION) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
