import express from 'express';
import session from 'express-session';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'stryx.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), status TEXT NOT NULL DEFAULT 'new',
  admin_notes TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'website'
)`);
db.exec(`CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expires INTEGER NOT NULL)`);

class SQLiteSessionStore extends session.Store {
  get(sid, callback) {
    try {
      const row = db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?').get(sid);
      if (!row) return callback(null, null);
      if (row.expires <= Date.now()) { db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid); return callback(null, null); }
      callback(null, JSON.parse(row.sess));
    } catch (error) { callback(error); }
  }
  set(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 8 * 60 * 60 * 1000;
      db.prepare('INSERT INTO sessions(sid, sess, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires').run(sid, JSON.stringify(sess), expires);
      callback();
    } catch (error) { callback(error); }
  }
  destroy(sid, callback = () => {}) {
    try { db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid); callback(); } catch (error) { callback(error); }
  }
  touch(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 8 * 60 * 60 * 1000;
      db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?').run(expires, sid);
      callback();
    } catch (error) { callback(error); }
  }
}

const app = express();
const production = process.env.NODE_ENV === 'production';
if (production && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32 || !process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD)) {
  throw new Error('Production requires SESSION_SECRET (32+ characters), ADMIN_EMAIL and ADMIN_PASSWORD.');
}
if (production) app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '10kb' }));
app.use(session({
  store: new SQLiteSessionStore(),
  name: 'stryx.sid', secret: process.env.SESSION_SECRET || 'development-only-change-this-secret',
  resave: false, saveUninitialized: false, cookie: { httpOnly: true, secure: production, sameSite: 'strict', maxAge: 8 * 60 * 60 * 1000 }
}));
const submitLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false });
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false });
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const requireAdmin = (req, res, next) => req.session?.admin ? next() : res.status(401).json({ error: 'Please sign in to continue.' });

app.post('/api/interest', submitLimiter, (req, res) => {
  const { email, name = '', website = '' } = req.body || {};
  if (website) return res.json({ ok: true }); // quiet honeypot
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(name || '').trim().slice(0, 120);
  if (!emailPattern.test(cleanEmail) || cleanEmail.length > 254) return res.status(400).json({ error: 'Enter a valid email address.' });
  try {
    db.prepare('INSERT INTO registrations(email, name) VALUES (?, ?)').run(cleanEmail, cleanName);
    return res.status(201).json({ ok: true });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(200).json({ ok: true, duplicate: true });
    console.error('Could not save registration');
    return res.status(500).json({ error: 'We could not save that just now. Please try again.' });
  }
});

app.post('/api/admin/login', loginLimiter, async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const adminEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD || '';
  if (!adminEmail || !adminPassword || email !== adminEmail || !(await bcrypt.compare(password, await bcrypt.hash(adminPassword, 10)))) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  req.session.regenerate(error => {
    if (error) return res.status(500).json({ error: 'Could not start a secure session.' });
    req.session.admin = true;
    req.session.adminEmail = adminEmail;
    res.json({ ok: true });
  });
});
app.get('/api/admin/session', (req, res) => res.json({ authenticated: !!req.session?.admin, email: req.session?.adminEmail || '' }));
app.post('/api/admin/logout', requireAdmin, (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/admin/registrations', requireAdmin, (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = 25;
  const search = String(req.query.search || '').trim().slice(0, 160);
  const from = String(req.query.from || '').slice(0, 10);
  const to = String(req.query.to || '').slice(0, 10);
  const sort = req.query.sort === 'oldest' ? 'ASC' : 'DESC';
  const clauses = [];
  const args = [];
  if (search) { clauses.push('(email LIKE ? OR name LIKE ?)'); args.push(`%${search}%`, `%${search}%`); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) { clauses.push('date(created_at) >= date(?)'); args.push(from); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) { clauses.push('date(created_at) <= date(?)'); args.push(to); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const total = db.prepare(`SELECT count(*) n FROM registrations ${where}`).get(...args).n;
  const rows = db.prepare(`SELECT * FROM registrations ${where} ORDER BY created_at ${sort}, id ${sort} LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit);
  const today = new Date().toISOString().slice(0, 10);
  const todayCount = db.prepare("SELECT count(*) n FROM registrations WHERE date(created_at) = date('now', 'localtime')").get().n;
  res.json({ rows, total, page, pages: Math.max(1, Math.ceil(total / limit)), today: todayCount, latest: db.prepare('SELECT * FROM registrations ORDER BY created_at DESC LIMIT 5').all() });
});

app.get('/api/admin/export', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT name, email, created_at, status, admin_notes, source FROM registrations ORDER BY created_at DESC').all();
  const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const csv = ['name,email,created_at,status,admin_notes,source', ...rows.map(row => Object.values(row).map(quote).join(','))].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="stryx-registrations.csv"');
  res.send(csv);
});
app.patch('/api/admin/registrations/:id', requireAdmin, (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid registration.' });
  const status = req.body?.status === 'contacted' ? 'contacted' : 'new';
  const notes = String(req.body?.admin_notes || '').slice(0, 2000);
  const result = db.prepare('UPDATE registrations SET status = ?, admin_notes = ? WHERE id = ?').run(status, notes, id);
  return result.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Registration not found.' });
});
app.delete('/api/admin/registrations/:id', requireAdmin, (req, res) => {
  const result = db.prepare('DELETE FROM registrations WHERE id = ?').run(Number.parseInt(req.params.id, 10));
  return result.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'Registration not found.' });
});

app.use(express.static(path.join(root, 'dist')));
app.get('*', (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')));
const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`STRYX server listening on ${port}`));
