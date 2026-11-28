import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import http from 'http';
import mammoth from 'mammoth';
import multer from 'multer';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import * as XLSX from 'xlsx';
import { db, hashPassword, hashToken, initDatabase, UPLOADS_DIR, verifyPassword } from './server/db';
import { gradeOpenAnswerWithAI, parseDocumentToQuestions } from './server/gemini';
import type {
  ClassLevel,
  QuestionAnswerKey,
  QuestionOptions,
  QuestionType,
  StudentAnswerPayload,
} from './src/types';

dotenv.config();
initDatabase();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));

// Device cookie helpers (for strict 1-device = 1-portal enforcement)
const DEVICE_COOKIE_NAME = 'aletheia_device_id';

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      result[k] = v;
    }
  }
  return result;
}

function getOrCreateDeviceId(req: Request, res: Response): string {
  const cookies = parseCookies(req);
  let deviceId = cookies[DEVICE_COOKIE_NAME];
  if (!deviceId || !/^[a-f0-9]{32}$/.test(deviceId)) {
    deviceId = crypto.randomBytes(16).toString('hex');
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    const cookieFlags = [
      `${DEVICE_COOKIE_NAME}=${deviceId}`,
      'Path=/',
      'HttpOnly',
      `Max-Age=${60 * 60 * 24 * 30}`,
      isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
    ].join('; ');
    res.setHeader('Set-Cookie', cookieFlags);
  }
  return deviceId;
}

// Serve uploaded images safely with path traversal check
app.get('/uploads/:filename', (req: Request, res: Response) => {
  const rawName = String(req.params.filename || '');
  if (!/^[a-zA-Z0-9._-]+$/.test(rawName)) {
    res.status(400).json({ error: 'Nama file tidak valid.' });
    return;
  }
  const resolved = path.resolve(UPLOADS_DIR, rawName);
  if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
    res.status(403).json({ error: 'Akses ditolak.' });
    return;
  }
  if (!fs.existsSync(resolved)) {
    res.status(404).json({ error: 'File tidak ditemukan.' });
    return;
  }
  res.sendFile(resolved);
});

// Multer configuration for images & documents
const imageStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeExt = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext) ? ext : '.png';
    cb(null, `${crypto.randomBytes(12).toString('hex')}${safeExt}`);
  },
});

const uploadImage = multer({
  storage: imageStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Format gambar harus JPG, PNG, WEBP, atau GIF.'));
    }
  },
});

const uploadMemoryDoc = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Session & Auth Helpers
interface ActiveSession {
  id: number;
  token_hash: string;
  principal_type: 'admin' | 'teacher' | 'student';
  principal_id: number;
  device_id: string;
  exam_id: number | null;
  active: number;
  expires_at: string;
}

interface AuthedRequest extends Request {
  session?: ActiveSession;
  deviceId?: string;
}

function getBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

function getActiveSessionByToken(token: string | null): ActiveSession | null {
  if (!token) return null;
  const th = hashToken(token);
  const row = db
    .prepare(
      `SELECT id, token_hash, principal_type, principal_id, device_id, exam_id, active, expires_at
       FROM sessions
       WHERE token_hash = ? AND active = 1`
    )
    .get(th) as ActiveSession | undefined;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('UPDATE sessions SET active = 0 WHERE id = ?').run(row.id);
    return null;
  }
  return row;
}

function getActiveSessionForDevice(deviceId: string): ActiveSession | null {
  const now = new Date().toISOString();
  return (
    (db
      .prepare(
        `SELECT id, token_hash, principal_type, principal_id, device_id, exam_id, active, expires_at
         FROM sessions
         WHERE device_id = ? AND active = 1 AND expires_at > ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(deviceId, now) as ActiveSession | undefined) || null
  );
}

// WebSocket setup
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

interface WSClientMeta {
  ws: WebSocket;
  role: 'staff' | 'student' | 'anonymous';
  tokenHash?: string;
  principalId?: number;
}

const wsClients = new Set<WSClientMeta>();

wss.on('connection', (ws) => {
  const meta: WSClientMeta = { ws, role: 'anonymous' };
  wsClients.add(meta);

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
      if (msg.type === 'auth' && msg.token) {
        const sess = getActiveSessionByToken(msg.token);
        if (sess) {
          meta.tokenHash = sess.token_hash;
          meta.principalId = sess.principal_id;
          meta.role = sess.principal_type === 'student' ? 'student' : 'staff';
          ws.send(JSON.stringify({ type: 'auth:ok', role: meta.role }));
        } else {
          ws.send(JSON.stringify({ type: 'session:revoked', reason: 'Sesi tidak valid atau telah berakhir.' }));
        }
      }
    } catch {
      // Ignore malformed WS payloads
    }
  });

  ws.on('close', () => {
    wsClients.delete(meta);
  });
});

function broadcastToStaff(payload: Record<string, unknown>) {
  const encoded = JSON.stringify(payload);
  for (const client of wsClients) {
    if (client.role === 'staff' && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(encoded);
    }
  }
}

function revokeSessionsForPrincipal(
  principalType: 'admin' | 'teacher' | 'student',
  principalId: number,
  reason: string
) {
  const activeTokens = db
    .prepare(
      'SELECT token_hash FROM sessions WHERE principal_type = ? AND principal_id = ? AND active = 1'
    )
    .all(principalType, principalId) as Array<{ token_hash: string }>;

  if (activeTokens.length > 0) {
    db.prepare(
      'UPDATE sessions SET active = 0 WHERE principal_type = ? AND principal_id = ? AND active = 1'
    ).run(principalType, principalId);

    const revokedSet = new Set(activeTokens.map((t) => t.token_hash));
    const msg = JSON.stringify({ type: 'session:revoked', reason });
    for (const client of wsClients) {
      if (client.tokenHash && revokedSet.has(client.tokenHash) && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(msg);
      }
    }
  }
}

function revokeSessionsForDevice(deviceId: string) {
  const activeTokens = db
    .prepare('SELECT token_hash FROM sessions WHERE device_id = ? AND active = 1')
    .all(deviceId) as Array<{ token_hash: string }>;
  if (activeTokens.length > 0) {
    db.prepare('UPDATE sessions SET active = 0 WHERE device_id = ? AND active = 1').run(deviceId);
  }
}

function createSession(params: {
  principalType: 'admin' | 'teacher' | 'student';
  principalId: number;
  deviceId: string;
  examId?: number | null;
}): string {
  // Enforce single active session per user/student across all devices
  revokeSessionsForPrincipal(
    params.principalType,
    params.principalId,
    'Akun ini baru saja masuk dari perangkat atau tab lain. Hanya 1 sesi aktif yang diizinkan.'
  );
  // Enforce 1 portal per device
  revokeSessionsForDevice(params.deviceId);

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + 12 * 60 * 60 * 1000);

  db.prepare(
    `INSERT INTO sessions (token_hash, principal_type, principal_id, device_id, exam_id, active, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(
    tokenHash,
    params.principalType,
    params.principalId,
    params.deviceId,
    params.examId ?? null,
    now.toISOString(),
    expires.toISOString()
  );

  return rawToken;
}

// Middleware: Require Staff (Admin or Teacher)
function requireStaff(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = getBearerToken(req);
  const sess = getActiveSessionByToken(token);
  if (!sess || (sess.principal_type !== 'admin' && sess.principal_type !== 'teacher')) {
    res.status(401).json({ error: 'Sesi Guru/Admin tidak valid atau sudah berakhir.' });
    return;
  }
  req.session = sess;
  req.deviceId = getOrCreateDeviceId(req, res);
  next();
}

// Middleware: Require Admin
function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  requireStaff(req, res, () => {
    if (req.session?.principal_type !== 'admin') {
      res.status(403).json({ error: 'Hanya Admin yang dapat mengakses fitur ini.' });
      return;
    }
    next();
  });
}

// Middleware: Require Student
function requireStudent(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = getBearerToken(req);
  const sess = getActiveSessionByToken(token);
  if (!sess || sess.principal_type !== 'student') {
    res.status(401).json({ error: 'Sesi ujian murid tidak aktif atau sudah berakhir.' });
    return;
  }
  req.session = sess;
  req.deviceId = getOrCreateDeviceId(req, res);
  next();
}

function getMonitoringRow(attemptId: number) {
  return db
    .prepare(
      `SELECT
        a.id as attempt_id, a.exam_id, e.title as exam_title, e.exam_code,
        a.student_id, s.nipd, s.full_name as student_name, s.class_level,
        a.status, a.started_at, a.submitted_at, a.duration_seconds,
        a.answered_count, a.correct_count, a.total_questions,
        a.total_score, a.max_score, a.cheat_count, a.relogin_attempts,
        a.unlock_count, a.current_question_index, a.last_heartbeat_at
      FROM attempts a
      JOIN students s ON s.id = a.student_id
      JOIN exams e ON e.id = a.exam_id
      WHERE a.id = ?`
    )
    .get(attemptId);
}

// =======================
// AUTH ROUTES
// =======================

app.get('/api/auth/status', (req: Request, res: Response) => {
  const deviceId = getOrCreateDeviceId(req, res);
  const token = getBearerToken(req);
  const tokenSession = getActiveSessionByToken(token);
  const deviceSession = getActiveSessionForDevice(deviceId);

  const adminRow = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").get() as {
    count: number;
  };
  const envAdminConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim());

  let deviceLockedPortal: 'staff' | 'student' | null = null;
  if (deviceSession) {
    deviceLockedPortal = deviceSession.principal_type === 'student' ? 'student' : 'staff';
  }

  if (!tokenSession) {
    res.json({
      authenticated: false,
      principalType: null,
      deviceLockedPortal,
      hasAdmin: adminRow.count > 0,
      envAdminConfigured,
    });
    return;
  }

  if (tokenSession.principal_type === 'student') {
    const student = db
      .prepare('SELECT id, nipd, full_name, class_level FROM students WHERE id = ?')
      .get(tokenSession.principal_id) as
      | { id: number; nipd: string; full_name: string; class_level: ClassLevel }
      | undefined;

    if (!student) {
      res.json({
        authenticated: false,
        principalType: null,
        deviceLockedPortal: null,
        hasAdmin: adminRow.count > 0,
        envAdminConfigured,
      });
      return;
    }

    res.json({
      authenticated: true,
      principalType: 'student',
      deviceLockedPortal: 'student',
      hasAdmin: adminRow.count > 0,
      envAdminConfigured,
      user: {
        id: student.id,
        nipd: student.nipd,
        full_name: student.full_name,
        role: 'student',
        class_level: student.class_level,
      },
    });
    return;
  }

  const staff = db
    .prepare('SELECT id, username, full_name, role, subject FROM users WHERE id = ? AND active = 1')
    .get(tokenSession.principal_id) as
    | { id: number; username: string; full_name: string; role: 'admin' | 'teacher'; subject: string }
    | undefined;

  if (!staff) {
    res.json({
      authenticated: false,
      principalType: null,
      deviceLockedPortal: null,
      hasAdmin: adminRow.count > 0,
      envAdminConfigured,
    });
    return;
  }

  res.json({
    authenticated: true,
    principalType: staff.role,
    deviceLockedPortal: 'staff',
    hasAdmin: adminRow.count > 0,
    envAdminConfigured,
    user: {
      id: staff.id,
      username: staff.username,
      full_name: staff.full_name,
      role: staff.role,
      subject: staff.subject,
    },
  });
});

app.post('/api/auth/bootstrap-admin', (req: Request, res: Response) => {
  const deviceId = getOrCreateDeviceId(req, res);
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  const existingAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();

  if (existingAdmin || envPasscode) {
    res.status(403).json({ error: 'Akun Admin sudah terdaftar dan terkunci.' });
    return;
  }

  const { username, full_name, password } = req.body as {
    username?: string;
    full_name?: string;
    password?: string;
  };

  if (!username?.trim() || !full_name?.trim() || !password || password.length < 6) {
    res.status(400).json({ error: 'Username, nama lengkap, dan kata sandi (min. 6 karakter) wajib diisi.' });
    return;
  }

  const cleanUser = username.trim().toLowerCase();
  const existingUsername = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUser);
  if (existingUsername) {
    res.status(409).json({ error: 'Username sudah digunakan.' });
    return;
  }

  const passHash = hashPassword(password);
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO users (username, full_name, role, subject, password_hash, active, created_at)
       VALUES (?, ?, 'admin', 'Informatika', ?, 1, ?)`
    )
    .run(cleanUser, full_name.trim(), passHash, now);

  const adminId = Number(info.lastInsertRowid);
  const token = createSession({
    principalType: 'admin',
    principalId: adminId,
    deviceId,
  });

  res.json({
    token,
    user: {
      id: adminId,
      username: cleanUser,
      full_name: full_name.trim(),
      role: 'admin',
      subject: 'Informatika',
    },
  });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  const deviceId = getOrCreateDeviceId(req, res);

  // Enforce 1 portal per device: block if device currently has active student session
  const deviceSession = getActiveSessionForDevice(deviceId);
  if (deviceSession && deviceSession.principal_type === 'student') {
    res.status(403).json({
      error:
        'Perangkat ini sedang aktif dalam sesi Portal Murid. Selesaikan atau keluar dari sesi murid terlebih dahulu.',
    });
    return;
  }

  const { username, password } = req.body as { username?: string; password?: string };
  if (!username?.trim() || !password) {
    res.status(400).json({ error: 'Username dan kata sandi wajib diisi.' });
    return;
  }

  const cleanUser = username.trim().toLowerCase();
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();

  // Optional env ADMIN_PASSCODE override for admin login
  if (cleanUser === 'admin' && envPasscode) {
    const aBuf = Buffer.from(password);
    const bBuf = Buffer.from(envPasscode);
    if (aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf)) {
      let adminRow = db.prepare("SELECT id, username, full_name, role, subject FROM users WHERE role = 'admin' LIMIT 1").get() as
        | { id: number; username: string; full_name: string; role: 'admin'; subject: string }
        | undefined;
      if (!adminRow) {
        const info = db
          .prepare(
            `INSERT INTO users (username, full_name, role, subject, password_hash, active, created_at)
             VALUES ('admin', 'Administrator Sekolah', 'admin', 'Informatika', ?, 1, ?)`
          )
          .run(hashPassword(envPasscode), new Date().toISOString());
        adminRow = {
          id: Number(info.lastInsertRowid),
          username: 'admin',
          full_name: 'Administrator Sekolah',
          role: 'admin',
          subject: 'Informatika',
        };
      }
      const token = createSession({
        principalType: 'admin',
        principalId: adminRow.id,
        deviceId,
      });
      res.json({ token, user: adminRow });
      return;
    }
  }

  const user = db
    .prepare('SELECT id, username, full_name, role, subject, password_hash, active FROM users WHERE username = ?')
    .get(cleanUser) as
    | {
        id: number;
        username: string;
        full_name: string;
        role: 'admin' | 'teacher';
        subject: string;
        password_hash: string;
        active: number;
      }
    | undefined;

  if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
    res.status(401).json({ error: 'Username atau kata sandi salah.' });
    return;
  }

  const token = createSession({
    principalType: user.role,
    principalId: user.id,
    deviceId,
  });

  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
      full_name: user.full_name,
      role: user.role,
      subject: user.subject,
    },
  });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  const deviceId = getOrCreateDeviceId(req, res);
  const token = getBearerToken(req);
  if (token) {
    db.prepare('UPDATE sessions SET active = 0 WHERE token_hash = ?').run(hashToken(token));
  }
  revokeSessionsForDevice(deviceId);
  res.json({ ok: true });
});

// =======================
// SCHOOL SETTINGS ROUTES
// =======================

app.get('/api/settings', (_req: Request, res: Response) => {
  const settings = db.prepare('SELECT * FROM school_settings WHERE id = 1').get();
  res.json(settings);
});

app.put('/api/settings', requireStaff, (req: AuthedRequest, res: Response) => {
  const {
    school_name,
    school_address,
    school_phone,
    subject_name,
    academic_year,
    headmaster_name,
    spreadsheet_webhook_url,
  } = req.body as Record<string, string | null | undefined>;

  db.prepare(
    `UPDATE school_settings SET
      school_name = COALESCE(?, school_name),
      school_address = COALESCE(?, school_address),
      school_phone = COALESCE(?, school_phone),
      subject_name = COALESCE(?, subject_name),
      academic_year = COALESCE(?, academic_year),
      headmaster_name = COALESCE(?, headmaster_name),
      spreadsheet_webhook_url = ?
     WHERE id = 1`
  ).run(
    school_name?.trim() || null,
    school_address?.trim() || null,
    school_phone?.trim() || null,
    subject_name?.trim() || null,
    academic_year?.trim() || null,
    headmaster_name?.trim() || null,
    spreadsheet_webhook_url ? spreadsheet_webhook_url.trim() : null
  );

  res.json(db.prepare('SELECT * FROM school_settings WHERE id = 1').get());
});

app.post('/api/settings/upload-logo', requireStaff, uploadImage.single('image'), (req: AuthedRequest, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'File gambar logo tidak ditemukan.' });
    return;
  }
  const logoPath = `/uploads/${req.file.filename}`;
  db.prepare('UPDATE school_settings SET logo_path = ? WHERE id = 1').run(logoPath);
  res.json({ logo_path: logoPath });
});

app.post('/api/settings/upload-kop', requireStaff, uploadImage.single('image'), (req: AuthedRequest, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'File gambar Kop Surat tidak ditemukan.' });
    return;
  }
  const kopPath = `/uploads/${req.file.filename}`;
  db.prepare('UPDATE school_settings SET kop_image_path = ? WHERE id = 1').run(kopPath);
  res.json({ kop_image_path: kopPath });
});

app.delete('/api/settings/kop', requireStaff, (_req: AuthedRequest, res: Response) => {
  db.prepare('UPDATE school_settings SET kop_image_path = NULL WHERE id = 1').run();
  res.json({ ok: true });
});

// =======================
// ADMIN: TEACHER MANAGEMENT
// =======================

app.get('/api/admin/teachers', requireAdmin, (_req: AuthedRequest, res: Response) => {
  const rows = db
    .prepare(
      "SELECT id, username, full_name, role, subject, active, created_at FROM users WHERE role = 'teacher' ORDER BY full_name ASC"
    )
    .all();
  res.json(rows);
});

app.post('/api/admin/teachers', requireAdmin, (req: AuthedRequest, res: Response) => {
  const { username, full_name, subject, password } = req.body as {
    username?: string;
    full_name?: string;
    subject?: string;
    password?: string;
  };
  if (!username?.trim() || !full_name?.trim() || !password || password.length < 6) {
    res.status(400).json({ error: 'Username/NIP, nama guru, dan kata sandi (min. 6 karakter) wajib diisi.' });
    return;
  }
  const cleanUser = username.trim().toLowerCase();
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUser);
  if (exists) {
    res.status(409).json({ error: 'Username/NIP guru sudah terdaftar.' });
    return;
  }
  const info = db
    .prepare(
      `INSERT INTO users (username, full_name, role, subject, password_hash, active, created_at)
       VALUES (?, ?, 'teacher', ?, ?, 1, ?)`
    )
    .run(cleanUser, full_name.trim(), subject?.trim() || 'Informatika', hashPassword(password), new Date().toISOString());

  const created = db
    .prepare('SELECT id, username, full_name, role, subject, active, created_at FROM users WHERE id = ?')
    .get(info.lastInsertRowid);
  res.status(201).json(created);
});

app.put('/api/admin/teachers/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { full_name, subject, active, password } = req.body as {
    full_name?: string;
    subject?: string;
    active?: number;
    password?: string;
  };
  const existing = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'teacher'").get(id);
  if (!existing) {
    res.status(404).json({ error: 'Data guru tidak ditemukan.' });
    return;
  }
  if (password && password.length >= 6) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), id);
  }
  db.prepare(
    `UPDATE users SET
      full_name = COALESCE(?, full_name),
      subject = COALESCE(?, subject),
      active = COALESCE(?, active)
     WHERE id = ?`
  ).run(full_name?.trim() || null, subject?.trim() || null, typeof active === 'number' ? active : null, id);

  if (active === 0) {
    revokeSessionsForPrincipal('teacher', id, 'Akun guru dinonaktifkan oleh Admin.');
  }

  const updated = db
    .prepare('SELECT id, username, full_name, role, subject, active, created_at FROM users WHERE id = ?')
    .get(id);
  res.json(updated);
});

app.delete('/api/admin/teachers/:id', requireAdmin, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  revokeSessionsForPrincipal('teacher', id, 'Akun guru dihapus oleh Admin.');
  db.prepare("DELETE FROM users WHERE id = ? AND role = 'teacher'").run(id);
  res.json({ ok: true });
});

// =======================
// STUDENT ROSTER ROUTES
// =======================

app.get('/api/students', requireStaff, (req: AuthedRequest, res: Response) => {
  const classFilter = req.query.class_level as string | undefined;
  if (classFilter && ['VII', 'VIII', 'IX'].includes(classFilter)) {
    res.json(
      db.prepare('SELECT * FROM students WHERE class_level = ? ORDER BY full_name ASC').all(classFilter)
    );
    return;
  }
  res.json(db.prepare('SELECT * FROM students ORDER BY class_level ASC, full_name ASC').all());
});

app.post('/api/students', requireStaff, (req: AuthedRequest, res: Response) => {
  const { nipd, full_name, class_level } = req.body as {
    nipd?: string;
    full_name?: string;
    class_level?: ClassLevel;
  };
  if (!nipd?.trim() || !full_name?.trim() || !['VII', 'VIII', 'IX'].includes(String(class_level))) {
    res.status(400).json({ error: 'NIPD, nama lengkap, dan kelas (VII, VIII, IX) wajib diisi.' });
    return;
  }
  const cleanNipd = nipd.trim();
  const exists = db.prepare('SELECT id FROM students WHERE nipd = ?').get(cleanNipd);
  if (exists) {
    res.status(409).json({ error: `NIPD ${cleanNipd} sudah terdaftar.` });
    return;
  }
  const info = db
    .prepare('INSERT INTO students (nipd, full_name, class_level, created_at) VALUES (?, ?, ?, ?)')
    .run(cleanNipd, full_name.trim(), class_level, new Date().toISOString());
  res.status(201).json(db.prepare('SELECT * FROM students WHERE id = ?').get(info.lastInsertRowid));
});

app.put('/api/students/:id', requireStaff, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { nipd, full_name, class_level } = req.body as {
    nipd?: string;
    full_name?: string;
    class_level?: ClassLevel;
  };
  if (class_level && !['VII', 'VIII', 'IX'].includes(class_level)) {
    res.status(400).json({ error: 'Kelas harus VII, VIII, atau IX.' });
    return;
  }
  db.prepare(
    `UPDATE students SET
      nipd = COALESCE(?, nipd),
      full_name = COALESCE(?, full_name),
      class_level = COALESCE(?, class_level)
     WHERE id = ?`
  ).run(nipd?.trim() || null, full_name?.trim() || null, class_level || null, id);
  res.json(db.prepare('SELECT * FROM students WHERE id = ?').get(id));
});

app.delete('/api/students/:id', requireStaff, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  revokeSessionsForPrincipal('student', id, 'Data murid dihapus oleh guru.');
  db.prepare('DELETE FROM students WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.post('/api/students/import', requireStaff, uploadMemoryDoc.single('file'), (req: AuthedRequest, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'File Excel atau CSV tidak ditemukan.' });
    return;
  }
  try {
    const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, { defval: '' });

    const defaultClass = (['VII', 'VIII', 'IX'].includes(String(req.body.defaultClass))
      ? String(req.body.defaultClass)
      : 'VII') as ClassLevel;

    let inserted = 0;
    let updated = 0;
    const now = new Date().toISOString();

    const upsert = db.transaction(() => {
      for (const row of rows) {
        const normalized: Record<string, string> = {};
        for (const [k, v] of Object.entries(row)) {
          normalized[k.toLowerCase().trim()] = String(v ?? '').trim();
        }
        const nipd =
          normalized['nipd'] ||
          normalized['no induk'] ||
          normalized['nomor induk'] ||
          normalized['nis'] ||
          '';
        const fullName =
          normalized['nama'] ||
          normalized['nama lengkap'] ||
          normalized['full_name'] ||
          normalized['nama murid'] ||
          '';
        const rawClass = (normalized['kelas'] || normalized['class'] || normalized['class_level'] || defaultClass).toUpperCase();

        let classLevel: ClassLevel = defaultClass;
        if (rawClass.includes('IX') || rawClass.startsWith('9')) classLevel = 'IX';
        else if (rawClass.includes('VIII') || rawClass.startsWith('8')) classLevel = 'VIII';
        else if (rawClass.includes('VII') || rawClass.startsWith('7')) classLevel = 'VII';

        if (!nipd || !fullName) continue;

        const existing = db.prepare('SELECT id FROM students WHERE nipd = ?').get(nipd) as { id: number } | undefined;
        if (existing) {
          db.prepare('UPDATE students SET full_name = ?, class_level = ? WHERE id = ?').run(
            fullName,
            classLevel,
            existing.id
          );
          updated++;
        } else {
          db.prepare('INSERT INTO students (nipd, full_name, class_level, created_at) VALUES (?, ?, ?, ?)').run(
            nipd,
            fullName,
            classLevel,
            now
          );
          inserted++;
        }
      }
    });

    upsert();
    res.json({ inserted, updated, totalProcessed: inserted + updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Gagal membaca file data murid.' });
  }
});

// =======================
// EXAMS & QUESTIONS + AI GENERATOR
// =======================

app.post('/api/upload-image', requireStaff, uploadImage.single('image'), (req: AuthedRequest, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'File gambar tidak ditemukan.' });
    return;
  }
  res.json({ url: `/uploads/${req.file.filename}` });
});

app.get('/api/exams', requireStaff, (_req: AuthedRequest, res: Response) => {
  const exams = db
    .prepare(
      `SELECT e.*,
        (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) as question_count,
        (SELECT COALESCE(SUM(q.points), 0) FROM questions q WHERE q.exam_id = e.id) as total_points
       FROM exams e
       ORDER BY e.created_at DESC`
    )
    .all();
  res.json(exams);
});

app.post('/api/exams', requireStaff, (req: AuthedRequest, res: Response) => {
  const { title, exam_code, class_level, duration_minutes, is_active, shuffle_questions } = req.body as {
    title?: string;
    exam_code?: string;
    class_level?: ClassLevel | 'ALL';
    duration_minutes?: number;
    is_active?: number;
    shuffle_questions?: number;
  };
  if (!title?.trim() || !exam_code?.trim()) {
    res.status(400).json({ error: 'Judul ujian dan kode soal wajib diisi.' });
    return;
  }
  const code = exam_code.trim().toUpperCase();
  const exists = db.prepare('SELECT id FROM exams WHERE exam_code = ?').get(code);
  if (exists) {
    res.status(409).json({ error: `Kode soal ${code} sudah dipakai ujian lain.` });
    return;
  }
  const cls = ['VII', 'VIII', 'IX', 'ALL'].includes(String(class_level)) ? String(class_level) : 'ALL';
  const info = db
    .prepare(
      `INSERT INTO exams (title, exam_code, class_level, duration_minutes, is_active, shuffle_questions, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      title.trim(),
      code,
      cls,
      Math.max(5, Number(duration_minutes) || 60),
      is_active === 0 ? 0 : 1,
      shuffle_questions ? 1 : 0,
      req.session?.principal_id ?? null,
      new Date().toISOString()
    );
  res.status(201).json(db.prepare('SELECT * FROM exams WHERE id = ?').get(info.lastInsertRowid));
});

app.put('/api/exams/:id', requireStaff, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { title, exam_code, class_level, duration_minutes, is_active, shuffle_questions } = req.body as {
    title?: string;
    exam_code?: string;
    class_level?: ClassLevel | 'ALL';
    duration_minutes?: number;
    is_active?: number;
    shuffle_questions?: number;
  };
  db.prepare(
    `UPDATE exams SET
      title = COALESCE(?, title),
      exam_code = COALESCE(?, exam_code),
      class_level = COALESCE(?, class_level),
      duration_minutes = COALESCE(?, duration_minutes),
      is_active = COALESCE(?, is_active),
      shuffle_questions = COALESCE(?, shuffle_questions)
     WHERE id = ?`
  ).run(
    title?.trim() || null,
    exam_code?.trim().toUpperCase() || null,
    class_level && ['VII', 'VIII', 'IX', 'ALL'].includes(class_level) ? class_level : null,
    typeof duration_minutes === 'number' ? Math.max(5, duration_minutes) : null,
    typeof is_active === 'number' ? is_active : null,
    typeof shuffle_questions === 'number' ? shuffle_questions : null,
    id
  );
  res.json(db.prepare('SELECT * FROM exams WHERE id = ?').get(id));
});

app.delete('/api/exams/:id', requireStaff, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  db.prepare('DELETE FROM exams WHERE id = ?').run(id);
  res.json({ ok: true });
});

app.get('/api/exams/:id/questions', requireStaff, (req: AuthedRequest, res: Response) => {
  const examId = Number(req.params.id);
  const rows = db
    .prepare('SELECT * FROM questions WHERE exam_id = ? ORDER BY order_index ASC, id ASC')
    .all(examId) as Array<any>;
  res.json(
    rows.map((r) => ({
      id: r.id,
      exam_id: r.exam_id,
      order_index: r.order_index,
      type: r.type,
      prompt_text: r.prompt_text,
      prompt_image: r.prompt_image,
      options: JSON.parse(r.options_json || '{}'),
      answer_key: JSON.parse(r.answer_key_json || '{}'),
      explanation: r.explanation,
      points: r.points,
    }))
  );
});

app.post('/api/exams/:id/questions', requireStaff, (req: AuthedRequest, res: Response) => {
  const examId = Number(req.params.id);
  const { type, prompt_text, prompt_image, options, answer_key, explanation, points } = req.body as {
    type?: QuestionType;
    prompt_text?: string;
    prompt_image?: string | null;
    options?: QuestionOptions;
    answer_key?: QuestionAnswerKey;
    explanation?: string;
    points?: number;
  };
  if (!type || !prompt_text?.trim()) {
    res.status(400).json({ error: 'Jenis soal dan teks pertanyaan wajib diisi.' });
    return;
  }
  const maxOrder = db
    .prepare('SELECT COALESCE(MAX(order_index), 0) as max_idx FROM questions WHERE exam_id = ?')
    .get(examId) as { max_idx: number };

  const info = db
    .prepare(
      `INSERT INTO questions (exam_id, order_index, type, prompt_text, prompt_image, options_json, answer_key_json, explanation, points)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      examId,
      maxOrder.max_idx + 1,
      type,
      prompt_text.trim(),
      prompt_image || null,
      JSON.stringify(options || {}),
      JSON.stringify(answer_key || {}),
      explanation?.trim() || '',
      Number(points) > 0 ? Number(points) : 10
    );

  const r = db.prepare('SELECT * FROM questions WHERE id = ?').get(info.lastInsertRowid) as any;
  res.status(201).json({
    id: r.id,
    exam_id: r.exam_id,
    order_index: r.order_index,
    type: r.type,
    prompt_text: r.prompt_text,
    prompt_image: r.prompt_image,
    options: JSON.parse(r.options_json),
    answer_key: JSON.parse(r.answer_key_json),
    explanation: r.explanation,
    points: r.points,
  });
});

app.put('/api/questions/:id', requireStaff, (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  const { type, prompt_text, prompt_image, options, answer_key, explanation, points } = req.body as {
    type?: QuestionType;
    prompt_text?: string;
    prompt_image?: string | null;
    options?: QuestionOptions;
    answer_key?: QuestionAnswerKey;
    explanation?: string;
    points?: number;
  };

  db.prepare(
    `UPDATE questions SET
      type = COALESCE(?, type),
      prompt_text = COALESCE(?, prompt_text),
      prompt_image = ?,
      options_json = COALESCE(?, options_json),
      answer_key_json = COALESCE(?, answer_key_json),
      explanation = COALESCE(?, explanation),
      points = COALESCE(?, points)
     WHERE id = ?`
  ).run(
    type || null,
    prompt_text?.trim() || null,
    prompt_image === undefined ? null : prompt_image,
    options ? JSON.stringify(options) : null,
    answer_key ? JSON.stringify(answer_key) : null,
    typeof explanation === 'string' ? explanation.trim() : null,
    typeof points === 'number' && points > 0 ? points : null,
    id
  );

  const r = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as any;
  res.json({
    id: r.id,
    exam_id: r.exam_id,
    order_index: r.order_index,
    type: r.type,
    prompt_text: r.prompt_text,
    prompt_image: r.prompt_image,
    options: JSON.parse(r.options_json),
    answer_key: JSON.parse(r.answer_key_json),
    explanation: r.explanation,
    points: r.points,
  });
});

app.delete('/api/questions/:id', requireStaff, (req: AuthedRequest, res: Response) => {
  db.prepare('DELETE FROM questions WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// AI Question Generator from PDF / DOCX / TXT
app.post(
  '/api/exams/:id/import-ai',
  requireStaff,
  uploadMemoryDoc.single('document'),
  async (req: AuthedRequest, res: Response) => {
    const examId = Number(req.params.id);
    const exam = db.prepare('SELECT id FROM exams WHERE id = ?').get(examId);
    if (!exam) {
      res.status(404).json({ error: 'Ujian tidak ditemukan.' });
      return;
    }

    const instruction = String(req.body.instruction || '');
    const rawTextInput = String(req.body.rawText || '');
    const file = req.file;

    if (!file && !rawTextInput.trim()) {
      res.status(400).json({ error: 'Silakan unggah file PDF/DOCX/TXT atau masukkan teks materi.' });
      return;
    }

    try {
      let pdfBase64: string | undefined;
      let textContent: string | undefined = rawTextInput.trim() || undefined;

      if (file) {
        const ext = path.extname(file.originalname).toLowerCase();
        if (file.mimetype === 'application/pdf' || ext === '.pdf') {
          pdfBase64 = file.buffer.toString('base64');
        } else if (
          ext === '.docx' ||
          file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        ) {
          const result = await mammoth.extractRawText({ buffer: file.buffer });
          textContent = [textContent, result.value].filter(Boolean).join('\n\n');
        } else {
          textContent = [textContent, file.buffer.toString('utf-8')].filter(Boolean).join('\n\n');
        }
      }

      const drafts = await parseDocumentToQuestions({
        pdfBase64,
        textContent,
        instruction,
      });

      const maxOrderRow = db
        .prepare('SELECT COALESCE(MAX(order_index), 0) as max_idx FROM questions WHERE exam_id = ?')
        .get(examId) as { max_idx: number };
      let nextIdx = maxOrderRow.max_idx + 1;

      const insertStmt = db.prepare(
        `INSERT INTO questions (exam_id, order_index, type, prompt_text, prompt_image, options_json, answer_key_json, explanation, points)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)`
      );

      const insertedIds: number[] = [];
      const saveAll = db.transaction(() => {
        for (const q of drafts) {
          if (!q.prompt_text) continue;
          const info = insertStmt.run(
            examId,
            nextIdx++,
            q.type,
            q.prompt_text,
            JSON.stringify(q.options),
            JSON.stringify(q.answer_key),
            q.explanation,
            q.points
          );
          insertedIds.push(Number(info.lastInsertRowid));
        }
      });
      saveAll();

      res.json({ importedCount: insertedIds.length, questions: drafts });
    } catch (err: any) {
      console.error('AI Import Error:', err);
      res.status(500).json({
        error: err?.message || 'Gagal mengekstrak soal dengan AI. Pastikan GEMINI_API_KEY aktif.',
      });
    }
  }
);

// =======================
// STUDENT CBT FLOW ROUTES
// =======================

app.get('/api/student/lookup/:nipd', (req: Request, res: Response) => {
  const nipd = String(req.params.nipd || '').trim();
  if (!nipd) {
    res.status(400).json({ error: 'NIPD wajib diisi.' });
    return;
  }
  const student = db
    .prepare('SELECT id, nipd, full_name, class_level FROM students WHERE nipd = ?')
    .get(nipd) as { id: number; nipd: string; full_name: string; class_level: ClassLevel } | undefined;

  if (!student) {
    res.status(404).json({ error: 'NIPD tidak terdaftar. Hubungi guru Informatika Anda.' });
    return;
  }
  res.json(student);
});

app.post('/api/student/verify-start', (req: Request, res: Response) => {
  const deviceId = getOrCreateDeviceId(req, res);

  // Enforce 1 portal per device
  const deviceSession = getActiveSessionForDevice(deviceId);
  if (deviceSession && deviceSession.principal_type !== 'student') {
    res.status(403).json({
      error:
        'Perangkat ini sedang masuk sebagai Guru/Admin. Anda tidak dapat mengakses Portal Murid sebelum Logout.',
    });
    return;
  }

  const { nipd, exam_code } = req.body as { nipd?: string; exam_code?: string };
  if (!nipd?.trim() || !exam_code?.trim()) {
    res.status(400).json({ error: 'NIPD dan Kode Soal wajib diisi.' });
    return;
  }

  const student = db
    .prepare('SELECT id, nipd, full_name, class_level FROM students WHERE nipd = ?')
    .get(nipd.trim()) as
    | { id: number; nipd: string; full_name: string; class_level: ClassLevel }
    | undefined;

  if (!student) {
    res.status(404).json({ error: 'NIPD tidak ditemukan.' });
    return;
  }

  const exam = db
    .prepare('SELECT * FROM exams WHERE exam_code = ?')
    .get(exam_code.trim().toUpperCase()) as any;

  if (!exam) {
    res.status(400).json({ error: 'Kode soal salah. Silakan masukkan kode soal yang benar dari guru.' });
    return;
  }

  if (!exam.is_active) {
    res.status(403).json({ error: 'Ujian dengan kode tersebut sedang dinonaktifkan oleh guru.' });
    return;
  }

  if (exam.class_level !== 'ALL' && exam.class_level !== student.class_level) {
    res.status(403).json({
      error: `Kode soal ini khusus untuk kelas ${exam.class_level}, sedangkan Anda terdaftar di kelas ${student.class_level}.`,
    });
    return;
  }

  const questionsCount = (
    db.prepare('SELECT COUNT(*) as c FROM questions WHERE exam_id = ?').get(exam.id) as { c: number }
  ).c;
  const maxScoreRow = db
    .prepare('SELECT COALESCE(SUM(points), 0) as total FROM questions WHERE exam_id = ?')
    .get(exam.id) as { total: number };

  if (questionsCount === 0) {
    res.status(400).json({ error: 'Ujian ini belum memiliki butir soal.' });
    return;
  }

  const now = new Date().toISOString();
  let attempt = db
    .prepare('SELECT * FROM attempts WHERE exam_id = ? AND student_id = ?')
    .get(exam.id, student.id) as any;

  if (attempt && attempt.status === 'submitted') {
    // Student is trying to re-login after submitting! Alert teacher portal immediately.
    db.prepare('UPDATE attempts SET relogin_attempts = relogin_attempts + 1 WHERE id = ?').run(attempt.id);
    db.prepare(
      `INSERT INTO cheat_logs (attempt_id, student_id, exam_id, event_type, detail, created_at)
       VALUES (?, ?, ?, 'relogin_attempt', ?, ?)`
    ).run(
      attempt.id,
      student.id,
      exam.id,
      `Murid ${student.full_name} (${student.nipd}) memaksa login ulang setelah submit ujian ${exam.exam_code}`,
      now
    );

    const updatedRow = getMonitoringRow(attempt.id);
    broadcastToStaff({
      type: 'monitor:cheat_alert',
      alert: {
        student_id: student.id,
        student_name: student.full_name,
        nipd: student.nipd,
        class_level: student.class_level,
        exam_code: exam.exam_code,
        event_type: 'relogin_attempt',
        detail: 'Memaksa login ulang setelah mengumpulkan soal!',
        created_at: now,
      },
      attempt: updatedRow,
    });

    res.status(403).json({
      lockedAfterSubmit: true,
      error:
        'Anda sudah mengumpulkan ujian ini dan tidak dapat mengerjakan untuk kedua kalinya tanpa izin dari akun Guru.',
    });
    return;
  }

  if (!attempt) {
    const info = db
      .prepare(
        `INSERT INTO attempts (exam_id, student_id, status, started_at, total_questions, max_score, last_heartbeat_at)
         VALUES (?, ?, 'in_progress', ?, ?, ?, ?)`
      )
      .run(exam.id, student.id, now, questionsCount, maxScoreRow.total, now);
    attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(info.lastInsertRowid);
  } else if (attempt.status === 'unlocked') {
    // Teacher unlocked this student -> start fresh retake
    db.prepare('DELETE FROM attempt_answers WHERE attempt_id = ?').run(attempt.id);
    db.prepare(
      `UPDATE attempts SET
        status = 'in_progress',
        started_at = ?,
        submitted_at = NULL,
        duration_seconds = 0,
        answered_count = 0,
        correct_count = 0,
        total_questions = ?,
        total_score = 0,
        max_score = ?,
        current_question_index = 0,
        last_heartbeat_at = ?
       WHERE id = ?`
    ).run(now, questionsCount, maxScoreRow.total, now, attempt.id);
    attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attempt.id);
  } else {
    db.prepare('UPDATE attempts SET last_heartbeat_at = ? WHERE id = ?').run(now, attempt.id);
  }

  const token = createSession({
    principalType: 'student',
    principalId: student.id,
    deviceId,
    examId: exam.id,
  });

  broadcastToStaff({
    type: 'monitor:update',
    attempt: getMonitoringRow(attempt.id),
  });

  res.json({
    token,
    student,
    exam: {
      id: exam.id,
      title: exam.title,
      exam_code: exam.exam_code,
      class_level: exam.class_level,
      duration_minutes: exam.duration_minutes,
    },
    attemptId: attempt.id,
  });
});

app.get('/api/student/exam-session', requireStudent, (req: AuthedRequest, res: Response) => {
  const studentId = req.session!.principal_id;
  const examId = req.session!.exam_id;
  if (!examId) {
    res.status(400).json({ error: 'Sesi ujian tidak ditemukan.' });
    return;
  }

  const student = db
    .prepare('SELECT id, nipd, full_name, class_level FROM students WHERE id = ?')
    .get(studentId);
  const exam = db.prepare('SELECT id, title, exam_code, class_level, duration_minutes FROM exams WHERE id = ?').get(examId) as any;
  const attempt = db
    .prepare('SELECT * FROM attempts WHERE exam_id = ? AND student_id = ?')
    .get(examId, studentId) as any;

  if (!exam || !attempt) {
    res.status(404).json({ error: 'Data ujian tidak ditemukan.' });
    return;
  }

  if (attempt.status === 'submitted') {
    res.status(403).json({ error: 'Ujian telah selesai dikumpulkan.' });
    return;
  }

  const rawQuestions = db
    .prepare(
      'SELECT id, exam_id, order_index, type, prompt_text, prompt_image, options_json, points FROM questions WHERE exam_id = ? ORDER BY order_index ASC, id ASC'
    )
    .all(examId) as Array<any>;

  const questions = rawQuestions.map((q) => ({
    id: q.id,
    exam_id: q.exam_id,
    order_index: q.order_index,
    type: q.type,
    prompt_text: q.prompt_text,
    prompt_image: q.prompt_image,
    options: JSON.parse(q.options_json || '{}'),
    points: q.points,
  }));

  const savedRows = db
    .prepare('SELECT question_id, answer_json FROM attempt_answers WHERE attempt_id = ?')
    .all(attempt.id) as Array<{ question_id: number; answer_json: string }>;

  const answers: Record<number, StudentAnswerPayload> = {};
  for (const row of savedRows) {
    answers[row.question_id] = JSON.parse(row.answer_json);
  }

  const elapsedSeconds = Math.max(
    0,
    Math.floor((Date.now() - new Date(attempt.started_at).getTime()) / 1000)
  );
  const remainingSeconds = Math.max(0, exam.duration_minutes * 60 - elapsedSeconds);

  res.json({
    student,
    exam,
    attempt: {
      id: attempt.id,
      started_at: attempt.started_at,
      remaining_seconds: remainingSeconds,
      cheat_count: attempt.cheat_count,
      current_question_index: attempt.current_question_index,
    },
    questions,
    answers,
  });
});

app.post('/api/student/save-answer', requireStudent, (req: AuthedRequest, res: Response) => {
  const studentId = req.session!.principal_id;
  const examId = req.session!.exam_id;
  const { question_id, answer, current_question_index } = req.body as {
    question_id?: number;
    answer?: StudentAnswerPayload;
    current_question_index?: number;
  };

  if (!examId || !question_id || !answer) {
    res.status(400).json({ error: 'Data jawaban tidak lengkap.' });
    return;
  }

  const attempt = db
    .prepare('SELECT * FROM attempts WHERE exam_id = ? AND student_id = ?')
    .get(examId, studentId) as any;

  if (!attempt || attempt.status === 'submitted') {
    res.status(403).json({ error: 'Ujian sudah dikumpulkan dan tidak dapat diubah.' });
    return;
  }

  db.prepare(
    `INSERT INTO attempt_answers (attempt_id, question_id, answer_json)
     VALUES (?, ?, ?)
     ON CONFLICT(attempt_id, question_id) DO UPDATE SET answer_json = excluded.answer_json`
  ).run(attempt.id, question_id, JSON.stringify(answer));

  const answeredRows = db
    .prepare('SELECT answer_json FROM attempt_answers WHERE attempt_id = ?')
    .all(attempt.id) as Array<{ answer_json: string }>;

  let answeredCount = 0;
  for (const r of answeredRows) {
    const a = JSON.parse(r.answer_json) as StudentAnswerPayload;
    const hasVal =
      Boolean(a.selectedChoiceId) ||
      typeof a.selectedBoolean === 'boolean' ||
      (a.pairs && Object.keys(a.pairs).length > 0) ||
      (a.order && a.order.length > 0) ||
      Boolean(a.textAnswer && a.textAnswer.trim().length > 0);
    if (hasVal) answeredCount++;
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE attempts SET
      answered_count = ?,
      current_question_index = COALESCE(?, current_question_index),
      last_heartbeat_at = ?
     WHERE id = ?`
  ).run(
    answeredCount,
    typeof current_question_index === 'number' ? current_question_index : null,
    now,
    attempt.id
  );

  broadcastToStaff({
    type: 'monitor:update',
    attempt: getMonitoringRow(attempt.id),
  });

  res.json({ ok: true, answered_count: answeredCount });
});

app.post('/api/student/cheat-event', requireStudent, (req: AuthedRequest, res: Response) => {
  const studentId = req.session!.principal_id;
  const examId = req.session!.exam_id;
  const { event_type, detail } = req.body as { event_type?: string; detail?: string };

  if (!examId || !event_type) {
    res.status(400).json({ error: 'Event pelanggaran tidak lengkap.' });
    return;
  }

  const attempt = db
    .prepare('SELECT id FROM attempts WHERE exam_id = ? AND student_id = ?')
    .get(examId, studentId) as { id: number } | undefined;

  if (!attempt) {
    res.status(404).json({ error: 'Sesi ujian tidak ditemukan.' });
    return;
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE attempts SET cheat_count = cheat_count + 1, last_heartbeat_at = ? WHERE id = ?').run(
    now,
    attempt.id
  );
  db.prepare(
    `INSERT INTO cheat_logs (attempt_id, student_id, exam_id, event_type, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(attempt.id, studentId, examId, event_type, detail || event_type, now);

  const student = db
    .prepare('SELECT nipd, full_name, class_level FROM students WHERE id = ?')
    .get(studentId) as { nipd: string; full_name: string; class_level: ClassLevel };
  const exam = db.prepare('SELECT exam_code FROM exams WHERE id = ?').get(examId) as { exam_code: string };

  const monitoringRow = getMonitoringRow(attempt.id);
  broadcastToStaff({
    type: 'monitor:cheat_alert',
    alert: {
      student_id: studentId,
      student_name: student.full_name,
      nipd: student.nipd,
      class_level: student.class_level,
      exam_code: exam.exam_code,
      event_type,
      detail: detail || event_type,
      created_at: now,
    },
    attempt: monitoringRow,
  });

  res.json({ ok: true });
});

app.post('/api/student/submit-attempt', requireStudent, async (req: AuthedRequest, res: Response) => {
  const studentId = req.session!.principal_id;
  const examId = req.session!.exam_id;
  const deviceId = req.deviceId || getOrCreateDeviceId(req, res);

  if (!examId) {
    res.status(400).json({ error: 'Sesi ujian tidak valid.' });
    return;
  }

  const attempt = db
    .prepare('SELECT * FROM attempts WHERE exam_id = ? AND student_id = ?')
    .get(examId, studentId) as any;

  if (!attempt) {
    res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });
    return;
  }
  if (attempt.status === 'submitted') {
    res.status(403).json({ error: 'Ujian sudah dikumpulkan sebelumnya.' });
    return;
  }

  const student = db
    .prepare('SELECT id, nipd, full_name, class_level FROM students WHERE id = ?')
    .get(studentId) as { id: number; nipd: string; full_name: string; class_level: ClassLevel };

  const questions = db
    .prepare('SELECT * FROM questions WHERE exam_id = ? ORDER BY order_index ASC, id ASC')
    .all(examId) as Array<any>;

  const savedRows = db
    .prepare('SELECT question_id, answer_json FROM attempt_answers WHERE attempt_id = ?')
    .all(attempt.id) as Array<{ question_id: number; answer_json: string }>;

  const answerMap = new Map<number, StudentAnswerPayload>();
  for (const row of savedRows) {
    answerMap.set(row.question_id, JSON.parse(row.answer_json));
  }

  let correctCount = 0;
  let totalScore = 0;
  let maxScore = 0;
  let answeredCount = 0;

  const upsertGrade = db.prepare(
    `INSERT INTO attempt_answers (attempt_id, question_id, answer_json, is_correct, points_earned, ai_feedback, graded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(attempt_id, question_id) DO UPDATE SET
       is_correct = excluded.is_correct,
       points_earned = excluded.points_earned,
       ai_feedback = excluded.ai_feedback,
       graded_by = excluded.graded_by`
  );

  for (const q of questions) {
    const qPoints = Number(q.points) || 10;
    maxScore += qPoints;
    const key = JSON.parse(q.answer_key_json || '{}') as QuestionAnswerKey;
    const ans = answerMap.get(q.id) || {};

    let isCorrect = false;
    let earned = 0;
    let feedback = '';
    let gradedBy = 'auto';

    if (q.type === 'pilihan_ganda') {
      if (ans.selectedChoiceId) answeredCount++;
      isCorrect = Boolean(
        ans.selectedChoiceId &&
          key.correctChoiceId &&
          ans.selectedChoiceId.toLowerCase() === key.correctChoiceId.toLowerCase()
      );
      earned = isCorrect ? qPoints : 0;
      feedback = isCorrect ? 'Jawaban tepat.' : `Kunci jawaban: ${String(key.correctChoiceId || '').toUpperCase()}`;
    } else if (q.type === 'benar_salah') {
      if (typeof ans.selectedBoolean === 'boolean') answeredCount++;
      isCorrect = ans.selectedBoolean === key.correctBoolean;
      earned = isCorrect ? qPoints : 0;
      feedback = isCorrect ? 'Benar.' : `Kunci: ${key.correctBoolean ? 'Benar' : 'Salah'}`;
    } else if (q.type === 'menjodohkan') {
      const targetPairs = key.pairs || {};
      const studentPairs = ans.pairs || {};
      const keys = Object.keys(targetPairs);
      if (Object.keys(studentPairs).length > 0) answeredCount++;
      if (keys.length > 0) {
        let matched = 0;
        for (const k of keys) {
          if (studentPairs[k] === targetPairs[k]) matched++;
        }
        earned = Math.round(((matched / keys.length) * qPoints + Number.EPSILON) * 10) / 10;
        isCorrect = matched === keys.length;
        feedback = `Tepat ${matched} dari ${keys.length} pasangan.`;
      }
    } else if (q.type === 'mengurutkan') {
      const targetOrder = key.correctOrder || [];
      const studentOrder = ans.order || [];
      if (studentOrder.length > 0) answeredCount++;
      if (targetOrder.length > 0) {
        isCorrect =
          studentOrder.length === targetOrder.length &&
          targetOrder.every((idVal, idx) => studentOrder[idx] === idVal);
        if (isCorrect) {
          earned = qPoints;
        } else {
          // Partial credit for items in exact right position
          let posCorrect = 0;
          targetOrder.forEach((idVal, idx) => {
            if (studentOrder[idx] === idVal) posCorrect++;
          });
          earned = Math.round(((posCorrect / targetOrder.length) * qPoints + Number.EPSILON) * 10) / 10;
        }
        feedback = isCorrect ? 'Urutan tepat.' : 'Urutan belum sepenuhnya tepat.';
      }
    } else if (q.type === 'esai' || q.type === 'uraian') {
      const textAns = (ans.textAnswer || '').trim();
      if (textAns) answeredCount++;
      if (!textAns) {
        isCorrect = false;
        earned = 0;
        feedback = 'Tidak dijawab.';
        gradedBy = 'auto';
      } else {
        try {
          const aiRes = await gradeOpenAnswerWithAI({
            questionPrompt: q.prompt_text,
            questionType: q.type,
            rubric: key.rubric || '',
            sampleAnswer: key.sampleAnswer || '',
            studentAnswer: textAns,
            maxPoints: qPoints,
          });
          earned = aiRes.pointsEarned;
          isCorrect = aiRes.isCorrect;
          feedback = aiRes.feedback;
          gradedBy = 'ai';
        } catch (err) {
          console.error('AI grading error:', err);
          earned = 0;
          isCorrect = false;
          feedback = 'Menunggu penilaian guru (AI sedang tidak tersedia).';
          gradedBy = 'pending';
        }
      }
    }

    if (isCorrect) correctCount++;
    totalScore += earned;

    upsertGrade.run(
      attempt.id,
      q.id,
      JSON.stringify(ans),
      isCorrect ? 1 : 0,
      earned,
      feedback,
      gradedBy
    );
  }

  totalScore = Math.round((totalScore + Number.EPSILON) * 10) / 10;
  const now = new Date();
  const durationSeconds = Math.max(
    1,
    Math.floor((now.getTime() - new Date(attempt.started_at).getTime()) / 1000)
  );

  db.prepare(
    `UPDATE attempts SET
      status = 'submitted',
      submitted_at = ?,
      duration_seconds = ?,
      answered_count = ?,
      correct_count = ?,
      total_questions = ?,
      total_score = ?,
      max_score = ?,
      last_heartbeat_at = ?
     WHERE id = ?`
  ).run(
    now.toISOString(),
    durationSeconds,
    answeredCount,
    correctCount,
    questions.length,
    totalScore,
    maxScore,
    now.toISOString(),
    attempt.id
  );

  // Release student session & device lock
  db.prepare('UPDATE sessions SET active = 0 WHERE token_hash = ?').run(req.session!.token_hash);
  revokeSessionsForDevice(deviceId);

  const monitoringRow = getMonitoringRow(attempt.id);
  broadcastToStaff({
    type: 'monitor:update',
    attempt: monitoringRow,
  });

  // Fire optional spreadsheet webhook in background if configured
  const settings = db.prepare('SELECT spreadsheet_webhook_url FROM school_settings WHERE id = 1').get() as
    | { spreadsheet_webhook_url: string | null }
    | undefined;
  if (settings?.spreadsheet_webhook_url) {
    try {
      const parsedUrl = new URL(settings.spreadsheet_webhook_url);
      if (parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:') {
        fetch(parsedUrl.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ event: 'exam_submitted', record: monitoringRow }),
        }).catch(() => {});
      }
    } catch {
      // Ignore invalid webhook URL
    }
  }

  res.json({
    studentName: student.full_name,
    classLevel: student.class_level,
    nipd: student.nipd,
    durationSeconds,
    correctCount,
    totalQuestions: questions.length,
    totalScore,
    maxScore,
  });
});

// =======================
// TEACHER MONITORING, UNLOCK & RESULTS
// =======================

app.get('/api/teacher/monitoring', requireStaff, (req: AuthedRequest, res: Response) => {
  const examId = req.query.exam_id ? Number(req.query.exam_id) : null;
  const classLevel = req.query.class_level as string | undefined;

  let sql = `
    SELECT
      a.id as attempt_id, a.exam_id, e.title as exam_title, e.exam_code,
      a.student_id, s.nipd, s.full_name as student_name, s.class_level,
      a.status, a.started_at, a.submitted_at, a.duration_seconds,
      a.answered_count, a.correct_count, a.total_questions,
      a.total_score, a.max_score, a.cheat_count, a.relogin_attempts,
      a.unlock_count, a.current_question_index, a.last_heartbeat_at
    FROM attempts a
    JOIN students s ON s.id = a.student_id
    JOIN exams e ON e.id = a.exam_id
    WHERE 1 = 1
  `;
  const params: Array<string | number> = [];

  if (examId) {
    sql += ' AND a.exam_id = ?';
    params.push(examId);
  }
  if (classLevel && ['VII', 'VIII', 'IX'].includes(classLevel)) {
    sql += ' AND s.class_level = ?';
    params.push(classLevel);
  }
  sql += ' ORDER BY a.last_heartbeat_at DESC, a.started_at DESC';

  const attempts = db.prepare(sql).all(...params);

  const cheatLogs = db
    .prepare(
      `SELECT c.*, s.nipd, s.full_name as student_name, s.class_level, e.exam_code
       FROM cheat_logs c
       JOIN students s ON s.id = c.student_id
       JOIN exams e ON e.id = c.exam_id
       ORDER BY c.id DESC
       LIMIT 100`
    )
    .all();

  res.json({ attempts, cheatLogs });
});

app.get('/api/teacher/attempts/:attemptId/answers', requireStaff, (req: AuthedRequest, res: Response) => {
  const attemptId = Number(req.params.attemptId);
  const rows = db
    .prepare(
      `SELECT aa.*, q.order_index, q.type, q.prompt_text, q.points, q.answer_key_json
       FROM attempt_answers aa
       JOIN questions q ON q.id = aa.question_id
       WHERE aa.attempt_id = ?
       ORDER BY q.order_index ASC, q.id ASC`
    )
    .all(attemptId) as Array<any>;

  res.json(
    rows.map((r) => ({
      id: r.id,
      attempt_id: r.attempt_id,
      question_id: r.question_id,
      order_index: r.order_index,
      type: r.type,
      prompt_text: r.prompt_text,
      points: r.points,
      answer: JSON.parse(r.answer_json || '{}'),
      answer_key: JSON.parse(r.answer_key_json || '{}'),
      is_correct: r.is_correct,
      points_earned: r.points_earned,
      ai_feedback: r.ai_feedback,
      graded_by: r.graded_by,
    }))
  );
});

app.post('/api/teacher/attempts/:attemptId/unlock', requireStaff, (req: AuthedRequest, res: Response) => {
  const attemptId = Number(req.params.attemptId);
  const attempt = db.prepare('SELECT * FROM attempts WHERE id = ?').get(attemptId) as any;
  if (!attempt) {
    res.status(404).json({ error: 'Data pengerjaan tidak ditemukan.' });
    return;
  }

  db.prepare(
    `UPDATE attempts SET
      status = 'unlocked',
      unlock_count = unlock_count + 1
     WHERE id = ?`
  ).run(attemptId);

  const row = getMonitoringRow(attemptId);
  broadcastToStaff({ type: 'monitor:update', attempt: row });
  res.json({ ok: true, attempt: row });
});

app.post('/api/teacher/attempts/:attemptId/grade-override', requireStaff, (req: AuthedRequest, res: Response) => {
  const attemptId = Number(req.params.attemptId);
  const { question_id, points_earned, is_correct, ai_feedback } = req.body as {
    question_id?: number;
    points_earned?: number;
    is_correct?: boolean;
    ai_feedback?: string;
  };
  if (!question_id || typeof points_earned !== 'number') {
    res.status(400).json({ error: 'Data penilaian tidak valid.' });
    return;
  }

  db.prepare(
    `UPDATE attempt_answers SET
      points_earned = ?,
      is_correct = ?,
      ai_feedback = COALESCE(?, ai_feedback),
      graded_by = 'teacher'
     WHERE attempt_id = ? AND question_id = ?`
  ).run(points_earned, is_correct ? 1 : 0, ai_feedback ?? null, attemptId, question_id);

  const sums = db
    .prepare(
      `SELECT COALESCE(SUM(points_earned), 0) as total_score,
              COALESCE(SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END), 0) as correct_count
       FROM attempt_answers WHERE attempt_id = ?`
    )
    .get(attemptId) as { total_score: number; correct_count: number };

  db.prepare('UPDATE attempts SET total_score = ?, correct_count = ? WHERE id = ?').run(
    Math.round((sums.total_score + Number.EPSILON) * 10) / 10,
    sums.correct_count,
    attemptId
  );

  const row = getMonitoringRow(attemptId);
  broadcastToStaff({ type: 'monitor:update', attempt: row });
  res.json({ ok: true, attempt: row });
});

app.post('/api/teacher/sync-spreadsheet', requireStaff, async (req: AuthedRequest, res: Response) => {
  const settings = db.prepare('SELECT spreadsheet_webhook_url FROM school_settings WHERE id = 1').get() as
    | { spreadsheet_webhook_url: string | null }
    | undefined;
  const webhookUrl = settings?.spreadsheet_webhook_url?.trim();
  if (!webhookUrl) {
    res.status(400).json({ error: 'URL Webhook Spreadsheet belum diatur di Pengaturan Sekolah.' });
    return;
  }

  try {
    const parsed = new URL(webhookUrl);
    if (parsed.protocol !== 'https:') {
      res.status(400).json({ error: 'URL Webhook Spreadsheet harus menggunakan HTTPS.' });
      return;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.')
    ) {
      res.status(400).json({ error: 'URL tujuan tidak diizinkan.' });
      return;
    }

    const { records } = req.body as { records?: unknown[] };
    const upstream = await fetch(parsed.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'bulk_sync', records: records || [] }),
    });
    if (!upstream.ok) {
      res.status(502).json({ error: `Spreadsheet endpoint merespons ${upstream.status}` });
      return;
    }
    res.json({ ok: true, syncedCount: Array.isArray(records) ? records.length : 0 });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Gagal sinkronisasi ke Spreadsheet.' });
  }
});

// =======================
// VITE / STATIC ENTRYPOINT
// =======================

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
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

  const PORT = Number(process.env.PORT || 3000);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SMP Kristen Aletheia Jember CBT Server running on port ${PORT}`);
  });
}

startServer();
