// SkillGraphics Office Messenger — real backend, zero dependencies.
// Run: node server.js   (Node 22.5+; uses built-in node:sqlite)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');
const DEFAULT_PASSWORD = process.env.DEFAULT_PASSWORD || 'Skill@1234'; // Mamun Bhai's chosen default
const ADMIN_USERNAME = 'mamunur-rasid';

const db = new DatabaseSync(DB_PATH);
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  username TEXT PRIMARY KEY, name TEXT, role TEXT, team TEXT, shift TEXT,
  is_admin INTEGER DEFAULT 0, pass_hash TEXT, salt TEXT,
  must_change INTEGER DEFAULT 1, last_seen INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT, from_user TEXT, to_user TEXT,
  body TEXT DEFAULT '', file_name TEXT, file_mime TEXT, file_data TEXT,
  created_at INTEGER, read_at INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, username TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS typing(username TEXT, to_user TEXT, at INTEGER, PRIMARY KEY(username,to_user));
CREATE TABLE IF NOT EXISTS reset_requests(username TEXT PRIMARY KEY, at INTEGER);
`);

function hash(pw, salt) { return crypto.scryptSync(pw, salt, 64).toString('hex'); }
function setPassword(username, pw, mustChange) {
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE users SET pass_hash=?, salt=?, must_change=? WHERE username=?')
    .run(hash(pw, salt), salt, mustChange ? 1 : 0, username);
}

// Seed roster on first run
if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 0) {
  const roster = JSON.parse(fs.readFileSync(path.join(__dirname, 'roster.json'), 'utf8'));
  const ins = db.prepare('INSERT INTO users(username,name,role,team,shift,is_admin) VALUES(?,?,?,?,?,?)');
  for (const u of roster) {
    ins.run(u.username, u.name, u.role, u.team, u.shift, u.admin ? 1 : 0);
    setPassword(u.username, DEFAULT_PASSWORD, true);
  }
  console.log(`Seeded ${roster.length} accounts. Default password: ${DEFAULT_PASSWORD}`);
}

const json = (res, code, obj) => { res.writeHead(code, {'Content-Type':'application/json'}); res.end(JSON.stringify(obj)); };
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 6e6) { reject(new Error('too large')); req.destroy(); } chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { resolve({}); } });
    req.on('error', reject);
  });
}
function sessionUser(req) {
  const m = /(?:^|;\s*)sg_session=([a-f0-9]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const s = db.prepare('SELECT username FROM sessions WHERE token=?').get(m[1]);
  if (!s) return null;
  db.prepare('UPDATE users SET last_seen=? WHERE username=?').run(Date.now(), s.username);
  return db.prepare('SELECT username,name,role,team,shift,is_admin,must_change FROM users WHERE username=?').get(s.username);
}
const pub = u => ({username:u.username,name:u.name,role:u.role,team:u.team,shift:u.shift,admin:!!u.is_admin,mustChange:!!u.must_change});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/' || p === '/index.html') {
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    }
    if (p === '/api/login' && req.method === 'POST') {
      const {username, password, remember} = await readBody(req);
      const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(username||'').trim().toLowerCase());
      if (!u || hash(String(password||''), u.salt) !== u.pass_hash) return json(res, 401, {error:'Wrong username or password'});
      const token = crypto.randomBytes(32).toString('hex');
      db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(token, u.username, Date.now());
      db.prepare('UPDATE users SET last_seen=? WHERE username=?').run(Date.now(), u.username);
      const maxAge = remember ? `; Max-Age=${30*86400}` : ''; // remember me = stay signed in 30 days; otherwise session-only
      res.writeHead(200, {'Content-Type':'application/json','Set-Cookie':`sg_session=${token}; HttpOnly; Path=/${maxAge}; SameSite=Lax`});
      return res.end(JSON.stringify({user: pub(u)}));
    }
    if (p === '/api/forgot' && req.method === 'POST') {
      const {username} = await readBody(req);
      const uname = String(username||'').trim().toLowerCase();
      if (uname && db.prepare('SELECT 1 FROM users WHERE username=?').get(uname))
        db.prepare('INSERT OR REPLACE INTO reset_requests VALUES(?,?)').run(uname, Date.now());
      return json(res, 200, {ok:true}); // same reply either way; admin sees the request and resets
    }
    const me = sessionUser(req);
    if (!me) return json(res, 401, {error:'Not logged in'});

    if (p === '/api/me') return json(res, 200, {user: pub(me)});
    if (p === '/api/logout' && req.method === 'POST') {
      const m = /(?:^|;\s*)sg_session=([a-f0-9]+)/.exec(req.headers.cookie || '');
      if (m) db.prepare('DELETE FROM sessions WHERE token=?').run(m[1]);
      res.writeHead(200, {'Content-Type':'application/json','Set-Cookie':'sg_session=; Path=/; Max-Age=0'});
      return res.end('{}');
    }
    if (p === '/api/change-password' && req.method === 'POST') {
      const {current, next} = await readBody(req);
      const u = db.prepare('SELECT * FROM users WHERE username=?').get(me.username);
      if (hash(String(current||''), u.salt) !== u.pass_hash) return json(res, 400, {error:'Current password is wrong'});
      if (!next || String(next).length < 6) return json(res, 400, {error:'New password must be at least 6 characters'});
      if (next === DEFAULT_PASSWORD) return json(res, 400, {error:'Choose a password different from the default'});
      setPassword(me.username, String(next), false);
      return json(res, 200, {ok:true});
    }
    if (p === '/api/users') {
      const now = Date.now();
      const rows = db.prepare('SELECT username,name,role,team,shift,is_admin,last_seen FROM users WHERE username<>? ORDER BY name').all(me.username);
      const unread = db.prepare('SELECT from_user, COUNT(*) c FROM messages WHERE to_user=? AND read_at IS NULL GROUP BY from_user').all(me.username);
      const last = db.prepare(`SELECT CASE WHEN from_user=? THEN to_user ELSE from_user END peer, body, file_name, MAX(created_at) at
        FROM messages WHERE from_user=? OR to_user=? GROUP BY peer`).all(me.username, me.username, me.username);
      const um = Object.fromEntries(unread.map(r=>[r.from_user,r.c]));
      const lm = Object.fromEntries(last.map(r=>[r.peer,r]));
      return json(res, 200, {users: rows.map(u=>({username:u.username,name:u.name,role:u.role,team:u.team,shift:u.shift,
        admin:!!u.is_admin, online: now-u.last_seen < 70000, unread: um[u.username]||0,
        lastBody: lm[u.username] ? (lm[u.username].body || ('📎 '+lm[u.username].file_name)) : '',
        lastAt: lm[u.username] ? lm[u.username].at : 0 }))});
    }
    if (p === '/api/messages' && req.method === 'GET') {
      const peer = url.searchParams.get('with'); const after = Number(url.searchParams.get('after')||0);
      const rows = db.prepare(`SELECT id,from_user,to_user,body,file_name,file_mime,created_at,read_at FROM messages
        WHERE ((from_user=? AND to_user=?) OR (from_user=? AND to_user=?)) AND id>? ORDER BY id LIMIT 500`)
        .all(me.username, peer, peer, me.username, after);
      db.prepare('UPDATE messages SET read_at=? WHERE from_user=? AND to_user=? AND read_at IS NULL').run(Date.now(), peer, me.username);
      const t = db.prepare('SELECT at FROM typing WHERE username=? AND to_user=?').get(peer, me.username);
      return json(res, 200, {messages: rows, typing: !!(t && Date.now()-t.at < 4000)});
    }
    if (p === '/api/messages' && req.method === 'POST') {
      const {to, body, fileName, fileMime, fileData} = await readBody(req);
      if (!db.prepare('SELECT 1 FROM users WHERE username=?').get(to)) return json(res, 400, {error:'Unknown user'});
      if (!body && !fileData) return json(res, 400, {error:'Empty message'});
      if (fileData && fileData.length > 4.5e6) return json(res, 400, {error:'File too large (max ~3 MB)'});
      const r = db.prepare('INSERT INTO messages(from_user,to_user,body,file_name,file_mime,file_data,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(me.username, to, String(body||'').slice(0,4000), fileName||null, fileMime||null, fileData||null, Date.now());
      return json(res, 200, {id: Number(r.lastInsertRowid)});
    }
    if (p === '/api/file') {
      const id = Number(url.searchParams.get('id'));
      const m = db.prepare('SELECT * FROM messages WHERE id=?').get(id);
      if (!m || (m.from_user!==me.username && m.to_user!==me.username) || !m.file_data) return json(res,404,{error:'Not found'});
      const buf = Buffer.from(m.file_data, 'base64');
      res.writeHead(200, {'Content-Type': m.file_mime||'application/octet-stream',
        'Content-Disposition': `inline; filename="${encodeURIComponent(m.file_name||'file')}"`});
      return res.end(buf);
    }
    if (p === '/api/typing' && req.method === 'POST') {
      const {to} = await readBody(req);
      db.prepare('INSERT OR REPLACE INTO typing VALUES(?,?,?)').run(me.username, to, Date.now());
      return json(res, 200, {ok:true});
    }
    if (p === '/api/admin/reset-requests') {
      if (!me.is_admin) return json(res, 403, {error:'Admin only'});
      const rows = db.prepare(`SELECT r.username, r.at, u.name FROM reset_requests r
        JOIN users u ON u.username=r.username ORDER BY r.at`).all();
      return json(res, 200, {requests: rows});
    }
    if (p === '/api/admin/reset' && req.method === 'POST') {
      if (!me.is_admin) return json(res, 403, {error:'Admin only'});
      const {username} = await readBody(req);
      if (!db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) return json(res,400,{error:'Unknown user'});
      setPassword(username, DEFAULT_PASSWORD, true);
      db.prepare('DELETE FROM sessions WHERE username=?').run(username);
      db.prepare('DELETE FROM reset_requests WHERE username=?').run(username);
      return json(res, 200, {ok:true, defaultPassword: DEFAULT_PASSWORD});
    }
    return json(res, 404, {error:'Not found'});
  } catch (e) { console.error(e); return json(res, 500, {error:'Server error'}); }
});
server.listen(PORT, () => console.log(`SkillGraphics Office Messenger on http://localhost:${PORT}`));
