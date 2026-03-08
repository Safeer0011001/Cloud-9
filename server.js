const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const querystring = require('querystring');
const { v4: uuidv4 } = require('uuid');
const initSqlJs = require('sql.js');
const sizeOf = require('image-size');
const archiver = require('archiver');

const app = express();
const PORT = 3001;
const IMGBB_KEY = '616a7a3a4274f95a9631715fbeadc3e8';

const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

let db;
const DB_PATH = path.join(__dirname, 'gallery.db');

async function initDB() {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    db = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    db = new SQL.Database();
  }

  db.run(`CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT DEFAULT '#6366f1',
    password TEXT DEFAULT NULL, position INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    is_deleted INTEGER DEFAULT 0, deleted_at TEXT DEFAULT NULL
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY, original_name TEXT NOT NULL, display_name TEXT NOT NULL,
    filename TEXT NOT NULL, mimetype TEXT NOT NULL, size INTEGER NOT NULL,
    width INTEGER DEFAULT 0, height INTEGER DEFAULT 0,
    uploaded_at TEXT DEFAULT (datetime('now')),
    is_deleted INTEGER DEFAULT 0, deleted_at TEXT DEFAULT NULL,
    views INTEGER DEFAULT 0, downloads INTEGER DEFAULT 0,
    folder_id TEXT DEFAULT NULL, password TEXT DEFAULT NULL,
    is_favorite INTEGER DEFAULT 0, color_label TEXT DEFAULT NULL,
    position INTEGER DEFAULT 0, cloud_url TEXT DEFAULT NULL
  )`);

  // Migrations
  const cols = dbAll("PRAGMA table_info(images)").map(c => c.name);
  const migrate = (col, def) => { if (!cols.includes(col)) try { db.run(`ALTER TABLE images ADD COLUMN ${col} ${def}`); } catch (e) { } };
  migrate('folder_id', 'TEXT DEFAULT NULL');
  migrate('password', 'TEXT DEFAULT NULL');
  migrate('is_favorite', 'INTEGER DEFAULT 0');
  migrate('color_label', 'TEXT DEFAULT NULL');
  migrate('position', 'INTEGER DEFAULT 0');
  migrate('cloud_url', 'TEXT DEFAULT NULL');
  migrate('tags', 'TEXT DEFAULT NULL');
  migrate('uploader_name', 'TEXT DEFAULT NULL');
  migrate('device', 'TEXT DEFAULT NULL');
  migrate('user_id', 'TEXT DEFAULT NULL');

  const fcols = dbAll("PRAGMA table_info(folders)").map(c => c.name);
  if (!fcols.includes('position')) try { db.run("ALTER TABLE folders ADD COLUMN position INTEGER DEFAULT 0"); } catch (e) { }
  if (!fcols.includes('uploader_name')) try { db.run("ALTER TABLE folders ADD COLUMN uploader_name TEXT DEFAULT NULL"); } catch (e) { }
  if (!fcols.includes('user_id')) try { db.run("ALTER TABLE folders ADD COLUMN user_id TEXT DEFAULT NULL"); } catch (e) { }

  db.run(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, google_id TEXT, email TEXT, profile_pic TEXT
  )`);
  const ucols = dbAll("PRAGMA table_info(users)").map(c => c.name);
  if (!ucols.includes('google_id')) db.run("ALTER TABLE users ADD COLUMN google_id TEXT");
  if (!ucols.includes('email')) db.run("ALTER TABLE users ADD COLUMN email TEXT");
  if (!ucols.includes('profile_pic')) db.run("ALTER TABLE users ADD COLUMN profile_pic TEXT");

  db.run(`CREATE TABLE IF NOT EXISTS item_tracking (
    id TEXT PRIMARY KEY, item_id TEXT NOT NULL, action TEXT NOT NULL, username TEXT NOT NULL, details TEXT, created_at TEXT DEFAULT (datetime('now'))
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS safe_links (
    id TEXT PRIMARY KEY, item_id TEXT NOT NULL, token TEXT UNIQUE NOT NULL,
    expire_seconds INTEGER DEFAULT 30, max_views INTEGER DEFAULT 1, current_views INTEGER DEFAULT 0,
    block_download INTEGER DEFAULT 1, block_rightclick INTEGER DEFAULT 1, block_inspect INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')), expired INTEGER DEFAULT 0
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS global_settings (
    key TEXT PRIMARY KEY, value TEXT
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS blocked_users (
    username TEXT PRIMARY KEY, reason TEXT, blocked_at TEXT DEFAULT (datetime('now'))
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS blocked_ips (
    ip TEXT PRIMARY KEY, reason TEXT, blocked_at TEXT DEFAULT (datetime('now'))
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS user_ips (
    username TEXT, ip TEXT, last_seen TEXT DEFAULT (datetime('now')),
    PRIMARY KEY(username, ip)
  )`);

  try {
    db.run("UPDATE images SET tags = '4K' WHERE tags IS NULL AND (width >= 3840 OR height >= 2160)");
    db.run("UPDATE images SET tags = '2K' WHERE tags IS NULL AND tags != '4K' AND (width >= 2560 OR height >= 1440)");
    db.run("UPDATE images SET tags = '1080p' WHERE tags IS NULL AND tags != '4K' AND tags != '2K' AND (width >= 1920 OR height >= 1080)");
    db.run("UPDATE images SET tags = '720p' WHERE tags IS NULL AND tags != '4K' AND tags != '2K' AND tags != '1080p' AND (width >= 1280 OR height >= 720)");
  } catch (e) { }

  if (!fcols.includes('password')) try { db.run("ALTER TABLE folders ADD COLUMN password TEXT DEFAULT NULL"); } catch (e) { }
  try { db.run("ALTER TABLE safe_links ADD COLUMN show_username INTEGER DEFAULT 0"); } catch (e) { }

  saveDB();
}

function saveDB() { fs.writeFileSync(DB_PATH, Buffer.from(db.export())); }
function dbAll(sql, params = []) {
  const s = db.prepare(sql); if (params.length) s.bind(params);
  const r = []; while (s.step()) r.push(s.getAsObject()); s.free(); return r;
}
function dbGet(sql, params = []) { const r = dbAll(sql, params); return r[0] || null; }
function dbRun(sql, params = []) { db.run(sql, params); saveDB(); }

// Multer
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => cb(null, `${uuidv4()}${path.extname(file.originalname)}`)
});
const upload = multer({
  storage, limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/jpeg|jpg|png|gif|webp|bmp|svg|ico|tiff|avif/.test(path.extname(file.originalname).toLowerCase().replace('.', ''))) return cb(null, true);
    cb(new Error('Only images'));
  }
});

app.use(express.json({ limit: '100mb' }));
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Accept-Ranges", "bytes");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Range");
  res.header("Access-Control-Expose-Headers", "Accept-Ranges, Content-Encoding, Content-Length, Content-Range");
  next();
});

app.use((req, res, next) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  const username = req.headers['x-username'] || (req.body && (req.body.uploader_name || req.body.username)) || req.query.username;

  if (db && username && ip !== 'unknown') {
    try { dbRun('INSERT OR REPLACE INTO user_ips (username, ip, last_seen) VALUES (?, ?, datetime("now"))', [username, ip]); } catch (e) { }
  }

  if (db && req.path.startsWith('/api') && req.path !== '/api/admin/unfreeze' && req.path !== '/api/admin/unblock_ip') {
    try {
      const blockedIp = dbGet('SELECT * FROM blocked_ips WHERE ip = ?', [ip]);
      if (blockedIp) return res.status(403).json({ error: 'You are blocked by Admin', blocked: true, reason: blockedIp.reason });

      if (username) {
        const blockedUser = dbGet('SELECT * FROM blocked_users WHERE username = ?', [username]);
        if (blockedUser) return res.status(403).json({ error: 'You are blocked by Admin', blocked: true, reason: blockedUser.reason });
      }

      if (req.headers['x-admin'] !== 'true') {
        const frozen = dbGet('SELECT value FROM global_settings WHERE key = "frozen"');
        if (frozen && frozen.value === '1') {
          if (['POST', 'PUT', 'DELETE'].includes(req.method)) {
            return res.status(403).json({ error: 'Admin froze the app', frozen: true });
          }
        }
      }
    } catch (e) { }
  }
  next();
});

app.use(express.static(__dirname));
app.use('/uploads', express.static(uploadsDir));

// ═══════════════════════ IMAGE ROUTES ═══════════════════════

app.post('/api/users/register', express.json(), (req, res) => {
  const { username } = req.body;
  if (!username) {
    let newName;
    while (true) {
      newName = 'User_' + Math.floor(1000 + Math.random() * 9000);
      if (!dbGet('SELECT id FROM users WHERE username = ?', [newName])) break;
    }
    const id = uuidv4();
    dbRun('INSERT INTO users (id, username) VALUES (?, ?)', [id, newName]);
    return res.json({ success: true, id, username: newName });
  } else {
    if (dbGet('SELECT id FROM users WHERE username = ?', [username])) return res.status(400).json({ error: 'Username taken' });
    const id = uuidv4();
    dbRun('INSERT INTO users (id, username) VALUES (?, ?)', [id, username]);
    return res.json({ success: true, id, username });
  }
});

app.put('/api/users/:id/rename', express.json(), (req, res) => {
  const { username } = req.body;
  if (!username) return res.status(400).json({ error: 'Username required' });
  const existing = dbGet('SELECT id FROM users WHERE username = ?', [username]);
  if (existing && existing.id !== req.params.id) return res.status(400).json({ error: 'Username taken' });

  const oldUser = dbGet('SELECT username FROM users WHERE id = ?', [req.params.id]);
  if (oldUser) {
    dbRun('UPDATE images SET uploader_name = ? WHERE uploader_name = ?', [username, oldUser.username]);
    dbRun('UPDATE folders SET uploader_name = ? WHERE uploader_name = ?', [username, oldUser.username]);
  }
  dbRun('UPDATE users SET username = ? WHERE id = ?', [username, req.params.id]);
  res.json({ success: true, username });
});

app.post('/api/users/sync-google', express.json(), (req, res) => {
  const { id, googleId, username, email, avatar } = req.body;
  if (!id) return res.status(400).json({ error: 'Local ID required' });

  // 1. Check if this Google account already has a record
  let user = dbGet('SELECT * FROM users WHERE google_id = ?', [googleId]);

  if (user) {
    // This Google account is already known. We should switch the user to this ID.
    // However, if the current anonymous ID has any data, we might want to "merge" it.
    // To keep it simple: just update the profile info and return the persistent ID.
    dbRun('UPDATE users SET username = ?, email = ?, profile_pic = ? WHERE id = ?',
      [username, email, avatar, user.id]);

    // BACKFILL: If there's data on the current 'id' that is NULL user_id, link it to the real user
    dbRun('UPDATE images SET user_id = ? WHERE user_id = ?', [user.id, id]);
    dbRun('UPDATE folders SET user_id = ? WHERE user_id = ?', [user.id, id]);

    return res.json({ success: true, username, id: user.id });
  } else {
    // 2. No record found for this Google ID. Link the current session ID to this Google account.
    const oldUser = dbGet('SELECT username FROM users WHERE id = ?', [id]);
    if (oldUser) {
      dbRun('UPDATE images SET uploader_name = ? WHERE uploader_name = ?', [username, oldUser.username]);
      dbRun('UPDATE folders SET uploader_name = ? WHERE uploader_name = ?', [username, oldUser.username]);
    }
    dbRun('UPDATE users SET username = ?, google_id = ?, email = ?, profile_pic = ? WHERE id = ?',
      [username, googleId, email, avatar, id]);

    return res.json({ success: true, username, id });
  }
});

app.post('/api/tracking', express.json(), (req, res) => {
  const { item_id, action, username, details } = req.body;
  if (!item_id || !action || !username) return res.status(400).json({ error: 'Missing fields' });
  const id = uuidv4();
  dbRun('INSERT INTO item_tracking (id, item_id, action, username, details) VALUES (?,?,?,?,?)', [id, item_id, action, username, details || null]);
  res.json({ success: true });
});

app.get('/api/tracking/:item_id', (req, res) => {
  const records = dbAll('SELECT * FROM item_tracking WHERE item_id = ? ORDER BY created_at DESC', [req.params.item_id]);
  res.json(records);
});

app.post('/api/upload', upload.array('images', 50), (req, res) => {
  try {
    const results = [];
    const folderId = req.body.folder_id || null;
    const password = req.body.password || null;
    const uploader_name = req.body.uploader_name || 'Anonymous';
    const userId = req.headers['x-user-id'] || null;
    const device = req.body.device || 'Unknown';
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0');
    let pos = (maxPos ? maxPos.m : 0) + 1;

    for (const file of req.files) {
      const id = uuidv4();
      const displayName = path.parse(file.originalname).name;
      let w = 0, h = 0, tags = null;
      try { const d = sizeOf(file.path); w = d.width || 0; h = d.height || 0; } catch (e) { }
      if (w >= 3840 || h >= 2160) tags = '4K';
      else if (w >= 2560 || h >= 1440) tags = '2K';
      else if (w >= 1920 || h >= 1080) tags = '1080p';
      else if (w >= 1280 || h >= 720) tags = '720p';
      dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,tags,uploader_name,device,user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, file.originalname, displayName, file.filename, file.mimetype, file.size, w, h, folderId, password, pos++, tags, uploader_name, device, userId]);
      results.push({ id, displayName, filename: file.filename });
    }
    res.json({ success: true, images: results });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Upload failed' }); }
});

app.get('/api/images', (req, res) => {
  const { sort = 'newest', search = '', folder_id, favorites, mediaType } = req.query;
  const userId = req.headers['x-user-id'] || null;
  const isAdminRequest = req.headers['x-admin'] === 'true';

  let orderBy = 'uploaded_at DESC';
  if (sort === 'oldest') orderBy = 'uploaded_at ASC';
  if (sort === 'name') orderBy = 'display_name ASC';
  if (sort === 'size') orderBy = 'size DESC';
  if (sort === 'popular') orderBy = 'views DESC';
  if (sort === 'position') orderBy = 'position ASC';

  let q = `SELECT *, CASE WHEN password IS NOT NULL AND password != '' THEN 1 ELSE 0 END as has_password FROM images WHERE is_deleted = 0`;
  const p = [];

  if (!isAdminRequest && userId) {
    q += " AND user_id = ?";
    p.push(userId);
  } else if (!isAdminRequest && !userId) {
    q += " AND user_id IS NULL"; // Only show public/anonymous if no user
  }

  if (mediaType === 'video') { q += " AND tags LIKE '%VIDEO%'"; }
  if (mediaType === 'website') { q += " AND tags LIKE '%WEBSITE%'"; }
  if (mediaType === 'image') { q += " AND (tags IS NULL OR (tags NOT LIKE '%VIDEO%' AND tags NOT LIKE '%WEBSITE%'))"; }
  if (folder_id === 'null' || folder_id === 'root') q += ` AND folder_id IS NULL`;
  else if (folder_id) { q += ` AND folder_id = ?`; p.push(folder_id); }
  if (favorites === '1') q += ` AND is_favorite = 1`;
  if (search) { q += ` AND (display_name LIKE ? OR original_name LIKE ?)`; p.push(`%${search}%`, `%${search}%`); }
  q += ` ORDER BY ${orderBy}`;

  const images = dbAll(q, p);
  images.forEach(i => { delete i.password; });
  res.json(images);
});

app.post('/api/upload-url', async (req, res) => {
  try {
    const { url, folder_id, password, uploader_name, device } = req.body;
    const userId = req.headers['x-user-id'] || null;
    if (!url) return res.status(400).json({ error: 'URL required' });
    const data = await downloadUrl(url);
    if (!data) return res.status(400).json({ error: 'Failed to download' });
    const id = uuidv4();
    const filename = `${id}.jpg`;
    const fp = path.join(uploadsDir, filename);
    fs.writeFileSync(fp, data);
    let w = 0, h = 0, tags = null;
    try { const d = sizeOf(fp); w = d.width || 0; h = d.height || 0; } catch (e) { }
    if (w >= 3840 || h >= 2160) tags = '4K'; else if (w >= 2560 || h >= 1440) tags = '2K'; else if (w >= 1920 || h >= 1080) tags = '1080p'; else if (w >= 1280 || h >= 720) tags = '720p';
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0');
    const pos = (maxPos ? maxPos.m : 0) + 1;
    const displayName = `URL-${id.slice(0, 6)}`;
    dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,tags,uploader_name,device,user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, url, displayName, filename, 'image/jpeg', data.length, w, h, folder_id || null, password || null, pos, tags, uploader_name || 'Anonymous', device || 'Unknown', userId]);
    res.json({ success: true, id, displayName, filename });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/upload-video-url', express.json(), async (req, res) => {
  try {
    const { url, folder_id, password, uploader_name, device } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });
    const id = uuidv4();
    const displayName = (() => {
      try {
        const u = new URL(url);
        const host = u.hostname.replace('www.', '');
        const platform = host.split('.')[0].charAt(0).toUpperCase() + host.split('.')[0].slice(1);
        const slug = u.pathname.split('/').filter(Boolean).pop() || u.searchParams.get('viewkey') || '';
        const cleanSlug = slug.replace(/[?&=]/g, '').slice(0, 30);
        return cleanSlug ? `${platform} — ${cleanSlug}` : `${platform} Video-${id.slice(0, 6)}`;
      } catch (e) { return url.split('/').pop().split('?')[0] || `Video-${id.slice(0, 6)}`; }
    })();
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0').m || 0;

    // We only save the remote URL in original_name, not in cloud_url
    dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,cloud_url,tags,uploader_name,device) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, url, displayName, id, 'video/link', 0, 0, 0, folder_id || null, password || null, maxPos + 1, null, 'VIDEO', uploader_name || 'Anonymous', device || 'Unknown']);

    res.json({ success: true, id, displayName });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/upload-website', express.json(), async (req, res) => {
  try {
    const { url, folder_id, password, uploader_name, device } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });
    let u;
    try { u = new URL(url); } catch (e) { return res.status(400).json({ error: 'Invalid URL' }); }

    let title = u.hostname;
    let iconUrl = `https://www.google.com/s2/favicons?domain=${title}&sz=256`;

    try {
      const data = await downloadUrl(url);
      if (data) {
        const body = data.toString('utf8');
        const titleMatch = body.match(/<title[^>]*>([^<]+)<\/title>/i);
        if (titleMatch && titleMatch[1]) title = titleMatch[1].trim();
        const ogImageMatch = body.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i) || body.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i) || body.match(/<link[^>]*rel=["'][^"']*icon["'][^>]*href=["']([^"']+)["']/i);
        if (ogImageMatch && ogImageMatch[1]) {
          iconUrl = ogImageMatch[1];
          if (!iconUrl.startsWith('http')) iconUrl = new URL(iconUrl, u.origin).href;
        }
      }
    } catch (e) { }

    const id = uuidv4();
    const maxPos = dbGet('SELECT COALESCE(MAX(position),0) as m FROM images WHERE is_deleted=0').m || 0;
    dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,folder_id,password,position,cloud_url,tags,uploader_name,device) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, url, title, id, 'website/link', 0, 0, 0, folder_id || null, password || null, maxPos + 1, iconUrl, 'WEBSITE', uploader_name || 'Anonymous', device || 'Unknown']);

    res.json({ success: true, id, title });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/images/:id', (req, res) => {
  const img = dbGet('SELECT *, CASE WHEN password IS NOT NULL AND password != \'\' THEN 1 ELSE 0 END as has_password FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  dbRun('UPDATE images SET views = views + 1 WHERE id = ?', [req.params.id]);
  img.views += 1;
  delete img.password;
  res.json(img);
});

app.get('/api/raw/:id', (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  // Allow vault access for deleted images (bypass password)
  if (img.password && !img.is_deleted) {
    const key = req.query.key;
    if (!key || (key !== img.password && key !== '0000000000')) return res.status(403).json({ error: 'Password required' });
  }
  const fp = path.join(uploadsDir, img.filename);
  if (!fs.existsSync(fp)) {
    const targetUrl = img.cloud_url || (img.original_name && img.original_name.startsWith('http') ? img.original_name : null);
    if (!targetUrl) return res.status(404).json({ error: 'File missing' });
    const client = targetUrl.startsWith('https') ? require('https') : require('http');
    const proxyReq = client.get(targetUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (proxyRes) => {
      if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
        return res.redirect(proxyRes.headers.location);
      }
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', () => { if (!res.headersSent) res.status(500).end(); });
    req.on('close', () => proxyReq.destroy());
    return;
  }
  res.sendFile(fp);
});

app.get('/api/proxy/video', (req, res) => {
  const videoUrl = req.query.url;
  if (!videoUrl) return res.status(400).end();

  const options = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      'Accept': '*/*'
    }
  };
  try { options.headers['Referer'] = new URL(videoUrl).origin + '/'; } catch (e) { }
  if (req.headers.range) {
    options.headers['Range'] = req.headers.range;
  }

  const client = videoUrl.startsWith('https') ? https : http;
  const proxyReq = client.get(videoUrl, options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.status(502).end();
    }
  });

  req.on('close', () => {
    proxyReq.destroy();
  });
});

app.all('/api/proxy/cors', (req, res) => {
  const target = req.query.url;
  if (!target) return res.status(400).end();

  try {
    const urlObj = new URL(target);
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: req.method,
      headers: { ...req.headers }
    };

    delete options.headers.host;
    delete options.headers['accept-encoding']; // let the proxy handle raw uncompressed for simplicity, or pipe as is
    options.headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
    options.headers['Referer'] = urlObj.origin + '/';
    options.headers['Origin'] = urlObj.origin;

    const client = urlObj.protocol === 'https:' ? https : http;
    const proxyReq = client.request(options, (proxyRes) => {
      proxyRes.headers['access-control-allow-origin'] = '*';
      proxyRes.headers['access-control-allow-methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
      proxyRes.headers['access-control-allow-headers'] = '*';
      delete proxyRes.headers['x-frame-options'];
      delete proxyRes.headers['content-security-policy'];
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    });

    proxyReq.on('error', err => res.status(502).end());
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      req.pipe(proxyReq);
    } else {
      proxyReq.end();
    }
  } catch (e) {
    res.status(500).end();
  }
});

app.get('/api/proxy/embed', (req, res) => {
  const urlParam = req.query.url;
  if (!urlParam) return res.status(400).end();

  const options = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5',
      'Accept-Encoding': 'gzip, deflate',
      'Sec-Fetch-Dest': 'iframe',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'cross-site'
    }
  };

  try { options.headers['Referer'] = new URL(urlParam).origin + '/'; } catch (e) { }

  const fetchUrl = (targetUrl) => {
    const client = targetUrl.startsWith('https') ? https : http;
    const proxyReq = client.get(targetUrl, options, (proxyRes) => {
      if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
        let redirectUrl = proxyRes.headers.location;
        if (!redirectUrl.startsWith('http')) {
          redirectUrl = new URL(redirectUrl, targetUrl).href;
        }
        return fetchUrl(redirectUrl);
      }

      delete proxyRes.headers['x-frame-options'];
      delete proxyRes.headers['content-security-policy'];
      delete proxyRes.headers['strict-transport-security'];

      const contentType = proxyRes.headers['content-type'] || '';
      let isHtml = contentType.includes('text/html');

      if (isHtml) {
        const zlib = require('zlib');
        let stream = proxyRes;
        if (proxyRes.headers['content-encoding'] === 'gzip') {
          stream = proxyRes.pipe(zlib.createGunzip());
        } else if (proxyRes.headers['content-encoding'] === 'deflate') {
          stream = proxyRes.pipe(zlib.createInflate());
        }

        delete proxyRes.headers['content-encoding'];
        delete proxyRes.headers['content-length'];

        let body = '';
        stream.on('data', chunk => { body += chunk.toString('utf8'); });
        stream.on('end', () => {
          try {
            const u = new URL(targetUrl);
            const baseTag = `<base href="${u.protocol}//${u.host}/">`;

            const interceptorScript = `<script>
                  window.corsProxy = '/api/proxy/cors?url=';
                  const originalFetch = window.fetch;
                  window.fetch = async function() {
                    let url = arguments[0];
                    if (typeof url === 'string' && url.startsWith('http') && !url.includes(location.host)) {
                        arguments[0] = window.corsProxy + encodeURIComponent(url);
                    } else if (url && typeof url === 'object' && url.url && url.url.startsWith('http') && !url.url.includes(location.host)) {
                        arguments[0] = new Request(window.corsProxy + encodeURIComponent(url.url), url);
                    }
                    return originalFetch.apply(this, arguments);
                  };
                  const originalOpen = XMLHttpRequest.prototype.open;
                  XMLHttpRequest.prototype.open = function(method, url) {
                    if (typeof url === 'string' && url.startsWith('http') && !url.includes(location.host)) {
                        url = window.corsProxy + encodeURIComponent(url);
                    }
                    return originalOpen.apply(this, [method, url, ...Array.prototype.slice.call(arguments, 2)]);
                  };
                  try {
                      Object.defineProperty(window, 'top', { value: window, writable: false, configurable: false });
                      Object.defineProperty(window, 'parent', { value: window, writable: false, configurable: false });
                  } catch(e) {}
               </script>`;

            if (body.match(/<head/i)) {
              body = body.replace(/(<head[^>]*>)/i, '$1' + baseTag + interceptorScript);
            } else {
              body = baseTag + interceptorScript + body;
            }
            body = body.replace(/<body/i, '<body style="margin:0;padding:0;"');

            proxyRes.headers['content-type'] = 'text/html; charset=utf-8';
            res.writeHead(proxyRes.statusCode, proxyRes.headers);
            res.end(body);
          } catch (e) {
            res.status(500).end(e.message);
          }
        });
      } else {
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(res);
      }
    });

    proxyReq.on('error', (err) => {
      if (!res.headersSent) res.status(502).end();
    });
    proxyReq.end();
  };

  fetchUrl(urlParam);
});

app.get('/api/download/:id', (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  if (img.password) { const k = req.query.key; if (!k || (k !== img.password && k !== '0000000000')) return res.status(403).json({ error: 'Password required' }); }
  const fp = path.join(uploadsDir, img.filename);
  dbRun('UPDATE images SET downloads = downloads + 1 WHERE id = ?', [req.params.id]);
  if (!fs.existsSync(fp)) {
    const targetUrl = img.cloud_url || (img.original_name && img.original_name.startsWith('http') ? img.original_name : null);
    if (!targetUrl) return res.status(404).json({ error: 'File missing' });
    const client = targetUrl.startsWith('https') ? require('https') : require('http');
    const proxyReq = client.get(targetUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (proxyRes) => {
      if (proxyRes.statusCode >= 300 && proxyRes.statusCode < 400 && proxyRes.headers.location) {
        return res.redirect(proxyRes.headers.location);
      }
      res.setHeader('Content-Disposition', `attachment; filename="${img.display_name}${path.extname(img.filename)}"`);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', () => { if (!res.headersSent) res.status(500).end(); });
    req.on('close', () => proxyReq.destroy());
    return;
  }
  res.download(fp, `${img.display_name}${path.extname(img.filename)}`);
});

app.put('/api/images/:id/rename', (req, res) => {
  const { name } = req.body; if (!name) return res.status(400).json({ error: 'Name required' });
  dbRun('UPDATE images SET display_name = ? WHERE id = ?', [name.trim(), req.params.id]);
  res.json({ success: true });
});

app.put('/api/images/:id/favorite', (req, res) => {
  const i = dbGet('SELECT is_favorite FROM images WHERE id = ?', [req.params.id]);
  if (!i) return res.status(404).json({ error: 'Not found' });
  dbRun('UPDATE images SET is_favorite = ? WHERE id = ?', [i.is_favorite ? 0 : 1, req.params.id]);
  res.json({ success: true, is_favorite: !i.is_favorite });
});

app.put('/api/images/:id/color', (req, res) => {
  dbRun('UPDATE images SET color_label = ? WHERE id = ?', [req.body.color || null, req.params.id]);
  res.json({ success: true });
});

app.put('/api/images/:id/move', (req, res) => {
  dbRun('UPDATE images SET folder_id = ? WHERE id = ?', [req.body.folder_id || null, req.params.id]);
  res.json({ success: true });
});

app.put('/api/images/:id/lock', (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: 'Password required' });
  dbRun('UPDATE images SET password = ? WHERE id = ?', [password, req.params.id]);
  res.json({ success: true });
});

app.put('/api/images/:id/unlock-remove', (req, res) => {
  const { password } = req.body;
  const i = dbGet('SELECT password FROM images WHERE id = ?', [req.params.id]);
  if (!i) return res.status(404).json({ error: 'Not found' });
  if (i.password && i.password !== password) return res.status(403).json({ error: 'Wrong password' });
  dbRun('UPDATE images SET password = NULL WHERE id = ?', [req.params.id]);
  res.json({ success: true });
});

app.post('/api/images/:id/verify', (req, res) => {
  const i = dbGet('SELECT password FROM images WHERE id = ?', [req.params.id]);
  if (!i) return res.status(404).json({ error: 'Not found' });
  if (i.password === req.body.password || req.body.password === '0000000000') res.json({ success: true, key: req.body.password === '0000000000' ? '0000000000' : i.password });
  else res.status(403).json({ error: 'Wrong password' });
});

app.delete('/api/images/:id', (req, res) => {
  dbRun("UPDATE images SET is_deleted = 1, deleted_at = datetime('now') WHERE id = ?", [req.params.id]);
  res.json({ success: true });
});

app.put('/api/images/reorder', (req, res) => {
  const { ids } = req.body;
  if (!ids || !ids.length) return res.status(400).json({ error: 'No IDs' });
  ids.forEach((id, i) => dbRun('UPDATE images SET position = ? WHERE id = ?', [i + 1, id]));
  res.json({ success: true });
});

// ═══════════════════════ FOLDER ROUTES ═══════════════════════

app.post('/api/folders', express.json(), (req, res) => {
  const { name, color, uploader_name } = req.body;
  const userId = req.headers['x-user-id'] || null;
  if (!name) return res.status(400).json({ error: 'Name required' });
  const id = uuidv4();
  dbRun('INSERT INTO folders (id, name, color, uploader_name, user_id) VALUES (?, ?, ?, ?, ?)', [id, name.trim(), color || '#6366f1', uploader_name || 'Anonymous', userId]);
  res.json({ success: true, id, name: name.trim() });
});

app.get('/api/folders', (req, res) => {
  const userId = req.headers['x-user-id'] || null;
  const isAdminRequest = req.headers['x-admin'] === 'true';

  let q = 'SELECT * FROM folders WHERE is_deleted = 0';
  const p = [];
  if (!isAdminRequest && userId) { q += ' AND user_id = ?'; p.push(userId); }
  else if (!isAdminRequest && !userId) { q += ' AND user_id IS NULL'; }
  q += ' ORDER BY created_at DESC';

  const folders = dbAll(q, p);
  folders.forEach(f => {
    const s = dbGet('SELECT COUNT(*) as count, COALESCE(SUM(size),0) as total_size FROM images WHERE folder_id = ? AND is_deleted = 0', [f.id]);
    f.image_count = s.count;
    f.total_size = s.total_size;
    f.previews = dbAll('SELECT id, password, tags, original_name, cloud_url FROM images WHERE folder_id = ? AND is_deleted = 0 LIMIT 4', [f.id]).filter(p => !p.password);
    f.has_password = !!(f.password);
    delete f.password;
  });
  res.json(folders);
});

app.get('/api/folders/:id', (req, res) => {
  const f = dbGet('SELECT * FROM folders WHERE id = ? AND is_deleted = 0', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Not found' });
  f.has_password = !!(f.password);
  delete f.password;
  res.json(f);
});

app.put('/api/folders/:id/rename', (req, res) => {
  if (!req.body.name) return res.status(400).json({ error: 'Name required' });
  dbRun('UPDATE folders SET name = ? WHERE id = ?', [req.body.name.trim(), req.params.id]);
  res.json({ success: true });
});

app.put('/api/folders/:id/color', (req, res) => {
  dbRun('UPDATE folders SET color = ? WHERE id = ?', [req.body.color || '#6366f1', req.params.id]);
  res.json({ success: true });
});

app.put('/api/folders/:id/lock', (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: 'Password required' });
  dbRun('UPDATE folders SET password = ? WHERE id = ?', [password, req.params.id]);
  res.json({ success: true });
});

app.put('/api/folders/:id/unlock-remove', (req, res) => {
  const { password } = req.body;
  const f = dbGet('SELECT password FROM folders WHERE id = ?', [req.params.id]);
  if (f && f.password && f.password !== password) return res.status(403).json({ error: 'Wrong password' });
  dbRun('UPDATE folders SET password = NULL WHERE id = ?', [req.params.id]);
  res.json({ success: true });
});

app.post('/api/folders/:id/verify', (req, res) => {
  const f = dbGet('SELECT password FROM folders WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Not found' });
  if (f.password === req.body.password || req.body.password === '0000000000') res.json({ success: true });
  else res.status(403).json({ error: 'Wrong password' });
});

app.delete('/api/folders/:id', (req, res) => {
  dbRun("UPDATE folders SET is_deleted = 1, deleted_at = datetime('now') WHERE id = ?", [req.params.id]);
  dbRun("UPDATE images SET is_deleted = 1, deleted_at = datetime('now') WHERE folder_id = ? AND is_deleted = 0", [req.params.id]);
  res.json({ success: true });
});

app.get('/api/folders/:id/download', (req, res) => {
  const f = dbGet('SELECT * FROM folders WHERE id = ?', [req.params.id]);
  if (!f) return res.status(404).json({ error: 'Not found' });
  const imgs = dbAll('SELECT * FROM images WHERE folder_id = ? AND is_deleted = 0 AND (password IS NULL OR password = "")', [req.params.id]);
  if (!imgs.length) return res.status(404).json({ error: 'No images' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${f.name}.zip"`);
  const archive = archiver('zip', { zlib: { level: 5 } });
  archive.pipe(res);
  imgs.forEach(i => { const fp = path.join(uploadsDir, i.filename); if (fs.existsSync(fp)) archive.file(fp, { name: `${i.display_name}${path.extname(i.filename)}` }); });
  archive.finalize();
});

// ═══════════════════════ BULK ═══════════════════════

app.post('/api/bulk/delete', (req, res) => {
  (req.body.ids || []).forEach(id => dbRun("UPDATE images SET is_deleted = 1, deleted_at = datetime('now') WHERE id = ?", [id]));
  res.json({ success: true });
});

app.post('/api/bulk/move', (req, res) => {
  (req.body.ids || []).forEach(id => dbRun('UPDATE images SET folder_id = ? WHERE id = ?', [req.body.folder_id || null, id]));
  res.json({ success: true });
});

app.post('/api/bulk/favorite', (req, res) => {
  (req.body.ids || []).forEach(id => dbRun('UPDATE images SET is_favorite = ? WHERE id = ?', [req.body.value ? 1 : 0, id]));
  res.json({ success: true });
});

app.post('/api/bulk/download', (req, res) => {
  const imgs = (req.body.ids || []).map(id => dbGet('SELECT * FROM images WHERE id = ? AND (password IS NULL OR password = "")', [id])).filter(Boolean);
  if (!imgs.length) return res.status(404).json({ error: 'No images' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="pixelvault.zip"');
  const archive = archiver('zip', { zlib: { level: 5 } });
  archive.pipe(res);
  imgs.forEach(i => { const fp = path.join(uploadsDir, i.filename); if (fs.existsSync(fp)) archive.file(fp, { name: `${i.display_name}${path.extname(i.filename)}` }); });
  archive.finalize();
});

// ═══════════════════════ CLOUD (ImageBB) ═══════════════════════

app.post('/api/cloud/upload/:id', async (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  if (img.cloud_url) return res.json({ success: true, url: img.cloud_url });

  if (img.tags && img.tags.includes('VIDEO')) {
    return res.json({ success: true, url: img.original_name });
  }

  const fp = path.join(uploadsDir, img.filename);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: 'File missing' });

  try {
    const imageBase64 = fs.readFileSync(fp).toString('base64');
    const postData = querystring.stringify({ key: IMGBB_KEY, image: imageBase64, name: img.display_name });

    const result = await new Promise((resolve, reject) => {
      const options = {
        hostname: 'api.imgbb.com', port: 443, path: '/1/upload', method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(postData) }
      };
      const r = https.request(options, (response) => {
        let d = ''; response.on('data', c => d += c);
        response.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      });
      r.on('error', reject);
      r.write(postData);
      r.end();
    });

    if (result.success) {
      const cloudUrl = result.data.url;
      dbRun('UPDATE images SET cloud_url = ? WHERE id = ?', [cloudUrl, req.params.id]);
      res.json({ success: true, url: cloudUrl });
    } else {
      res.status(500).json({ error: result.error?.message || 'Upload failed' });
    }
  } catch (err) {
    console.error('Cloud upload error:', err.message);
    res.status(500).json({ error: 'Cloud upload failed' });
  }
});

app.get('/api/cloud/images', (req, res) => {
  const imgs = dbAll("SELECT id, display_name, cloud_url, size, tags FROM images WHERE cloud_url IS NOT NULL AND cloud_url != '' AND is_deleted = 0 AND (password IS NULL OR password = '') ORDER BY uploaded_at DESC");
  res.json(imgs);
});

app.post('/api/cloud/upload-base64/:id', express.json({ limit: '50mb' }), async (req, res) => {
  const { image, name } = req.body;
  if (!image) return res.status(400).json({ error: 'No image data' });
  try {
    const postData = querystring.stringify({ key: IMGBB_KEY, image: image, name: name || 'VideoThumb' });
    const result = await new Promise((resolve, reject) => {
      const options = { hostname: 'api.imgbb.com', port: 443, path: '/1/upload', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(postData) } };
      const r = https.request(options, (response) => {
        let d = ''; response.on('data', c => d += c);
        response.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
      });
      r.on('error', reject); r.write(postData); r.end();
    });
    if (result.success) {
      dbRun('UPDATE images SET cloud_url = ? WHERE id = ?', [result.data.url, req.params.id]);
      res.json({ success: true, url: result.data.url });
    } else { res.status(500).json({ error: result.error?.message || 'ImgBB failed' }); }
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/cloud/export-db', (req, res) => {
  const images = dbAll("SELECT * FROM images WHERE is_deleted = 0");
  const folders = dbAll("SELECT * FROM folders WHERE is_deleted = 0");

  images.forEach(i => {
    if (i.password) {
      i.password_enc = Buffer.from(i.password).toString('base64');
      i.password = null; // hide raw
    }
    if (i.has_password || (i.password_enc)) {
      if (i.cloud_url) { i.cloud_url_enc = Buffer.from(i.cloud_url).toString('base64'); i.cloud_url = null; }
      if (i.original_name) { i.original_name_enc = Buffer.from(i.original_name).toString('base64'); i.original_name = null; }
    }
  });
  folders.forEach(f => {
    if (f.password) {
      f.password_enc = Buffer.from(f.password).toString('base64');
      f.password = null;
    }
  });

  const payload = { type: 'pixelvault-full-v1', folders, images };
  res.json({ payload: Buffer.from(JSON.stringify(payload)).toString('base64') });
});

app.get('/api/cloud/all-urls', (req, res) => {
  const imgs = dbAll("SELECT cloud_url, display_name FROM images WHERE cloud_url IS NOT NULL AND cloud_url != '' AND is_deleted = 0");
  res.json(imgs);
});

// Import from cloud Archive DB
app.post('/api/cloud/import-db', async (req, res) => {
  try {
    const { b64 } = req.body;
    if (!b64) return res.status(400).json({ error: 'No data' });
    const jsonStr = Buffer.from(b64, 'base64').toString('utf8');
    const data = JSON.parse(jsonStr);

    if (data.type === 'pixelvault-full-v1') {
      let imported = 0;
      for (const obj of data.folders) {
        let pwd = obj.password_enc ? Buffer.from(obj.password_enc, 'base64').toString('utf8') : null;
        const existing = dbGet("SELECT id FROM folders WHERE id = ?", [obj.id]);
        if (existing) {
          dbRun("UPDATE folders SET name=?, color=?, position=?, created_at=?, password=?, is_deleted=0, deleted_at=NULL WHERE id=?",
            [obj.name, obj.color, obj.position || 0, obj.created_at, pwd, obj.id].map(x => x === undefined ? null : x));
          imported++;
        } else {
          dbRun(`INSERT INTO folders (id, name, color, position, created_at, password) VALUES (?, ?, ?, ?, ?, ?)`,
            [obj.id, obj.name, obj.color, obj.position || 0, obj.created_at, pwd].map(x => x === undefined ? null : x));
          imported++;
        }
      }
      for (const obj of data.images) {
        let pwd = obj.password_enc ? Buffer.from(obj.password_enc, 'base64').toString('utf8') : null;
        let cloud = obj.cloud_url_enc ? Buffer.from(obj.cloud_url_enc, 'base64').toString('utf8') : obj.cloud_url;
        let orig = obj.original_name_enc ? Buffer.from(obj.original_name_enc, 'base64').toString('utf8') : obj.original_name;

        const existing = dbGet("SELECT id FROM images WHERE id = ?", [obj.id]);
        if (existing) {
          dbRun("UPDATE images SET is_deleted=0, deleted_at=NULL, folder_id=?, cloud_url=?, original_name=?, display_name=?, tags=? WHERE id=?",
            [obj.folder_id || null, cloud || null, orig || null, obj.display_name, obj.tags || null, obj.id].map(x => x === undefined ? null : x));
          imported++;
        } else {
          const ext = obj.tags && obj.tags.includes('VIDEO') ? '.mp4' : '.png';
          const filename = obj.filename || `${obj.id}${ext}`;
          dbRun(`INSERT INTO images (id, original_name, display_name, filename, mimetype, size, width, height, is_favorite, uploaded_at, folder_id, password, position, is_deleted, deleted_at, cloud_url, tags, views, downloads, color_label) 
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [obj.id, orig, obj.display_name, filename, obj.mimetype, obj.size, obj.width, obj.height, obj.is_favorite || 0, obj.uploaded_at, obj.folder_id || null, pwd, obj.position || 0, obj.is_deleted || 0, obj.deleted_at || null, cloud || null, obj.tags || null, obj.views || 0, obj.downloads || 0, obj.color_label || null].map(x => x === undefined ? null : x));
          imported++;
        }
      }
      return res.json({ success: true, imported });
    }
  } catch (e) { console.error(e); }
  return res.status(500).json({ error: 'Import failed' });
});

// Import from cloud URLs (fallback)
app.post('/api/cloud/import', async (req, res) => {
  const { urls } = req.body;
  if (!urls || !urls.length) return res.status(400).json({ error: 'No URLs' });
  let imported = 0;
  for (const item of urls) {
    const url = typeof item === 'string' ? item : (item.cloud_url || item.url);
    if (!url || typeof url !== 'string') continue;

    // Check if we already have this cloud_url
    const existing = dbGet("SELECT id, is_deleted FROM images WHERE cloud_url = ?", [url]);
    if (existing) {
      if (existing.is_deleted === 1) {
        dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [existing.id]);
        imported++;
      }
      continue;
    }
    // Download from URL and save
    try {
      const data = await downloadUrl(url);
      if (data) {
        const id = uuidv4();
        const ext = '.png';
        const filename = `${id}${ext}`;
        const fp = path.join(uploadsDir, filename);
        fs.writeFileSync(fp, data);
        let w = 0, h = 0;
        try { const d = sizeOf(fp); w = d.width || 0; h = d.height || 0; } catch (e) { }
        const name = (typeof item === 'object' ? (item.display_name || item.name) : null) || `Cloud-${id.slice(0, 8)}`;
        dbRun(`INSERT INTO images (id,original_name,display_name,filename,mimetype,size,width,height,cloud_url) VALUES (?,?,?,?,?,?,?,?,?)`,
          [id, name, name, filename, 'image/png', data.length, w, h, url]);
        imported++;
      }
    } catch (e) { console.error('Import error:', e.message); }
  }
  res.json({ success: true, imported });
});

function downloadUrl(url) {
  return new Promise((resolve, reject) => {
    const protocol = url.startsWith('https') ? https : require('http');
    protocol.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        let redirectUrl = res.headers.location;
        if (!redirectUrl.startsWith('http')) {
          redirectUrl = new URL(redirectUrl, url).href;
        }
        return downloadUrl(redirectUrl).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`Failed to download: status code ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// ═══════════════════════ VAULT ═══════════════════════

app.get('/api/vault/items', (req, res) => {
  const userId = req.headers['x-user-id'] || null;
  const isAdminRequest = req.headers['x-admin'] === 'true';
  const p = [];
  let userFilter = "";
  if (!isAdminRequest && userId) { userFilter = " AND user_id = ?"; p.push(userId); }
  else if (!isAdminRequest && !userId) { userFilter = " AND user_id IS NULL"; }

  const imgs = dbAll(`SELECT *, 'image' as item_type, CASE WHEN password IS NOT NULL AND password != '' THEN 1 ELSE 0 END as has_password FROM images WHERE is_deleted = 1 ${userFilter} ORDER BY deleted_at DESC`, p);
  imgs.forEach(i => { delete i.password; });
  const folders = dbAll(`SELECT *, 'folder' as item_type FROM folders WHERE is_deleted = 1 ${userFilter} ORDER BY deleted_at DESC`, p);
  folders.forEach(f => { f.display_name = f.name; f.has_password = !!(f.password); delete f.password; });
  res.json([...folders, ...imgs]);
});

app.put('/api/vault/:id/restore', (req, res) => {
  // Try restoring as image first
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (img) {
    dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [req.params.id]);
    // Also restore the parent folder if it was deleted
    if (img.folder_id) {
      dbRun('UPDATE folders SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [img.folder_id]);
    }
    return res.json({ success: true });
  }
  // Try restoring as folder
  const folder = dbGet('SELECT * FROM folders WHERE id = ?', [req.params.id]);
  if (folder) {
    dbRun('UPDATE folders SET is_deleted = 0, deleted_at = NULL WHERE id = ?', [req.params.id]);
    // Also restore all images that belonged to this folder
    dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE folder_id = ? AND is_deleted = 1', [req.params.id]);
    return res.json({ success: true });
  }
  res.status(404).json({ error: 'Not found' });
});

app.delete('/api/vault/:id/permanent', (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ?', [req.params.id]);
  if (!img) return res.status(404).json({ error: 'Not found' });
  const fp = path.join(uploadsDir, img.filename);
  if (fs.existsSync(fp)) fs.unlinkSync(fp);
  dbRun('DELETE FROM images WHERE id = ?', [req.params.id]);
  res.json({ success: true });
});

app.post('/api/vault/restore-all', (req, res) => {
  dbRun('UPDATE images SET is_deleted = 0, deleted_at = NULL WHERE is_deleted = 1');
  dbRun('UPDATE folders SET is_deleted = 0, deleted_at = NULL WHERE is_deleted = 1');
  res.json({ success: true });
});

app.delete('/api/vault/delete-all', (req, res) => {
  const imgs = dbAll('SELECT filename FROM images WHERE is_deleted = 1');
  imgs.forEach(i => { const fp = path.join(uploadsDir, i.filename); if (fs.existsSync(fp)) fs.unlinkSync(fp); });
  dbRun('DELETE FROM images WHERE is_deleted = 1');
  dbRun('DELETE FROM folders WHERE is_deleted = 1');
  res.json({ success: true });
});

app.delete('/api/fire', (req, res) => {
  dbRun("UPDATE images SET is_deleted = 1, deleted_at = datetime('now') WHERE is_deleted = 0");
  dbRun("UPDATE folders SET is_deleted = 1, deleted_at = datetime('now') WHERE is_deleted = 0");
  res.json({ success: true });
});

// ═══════════════════════ STATS & MISC ═══════════════════════

app.get('/api/stats', (req, res) => {
  const userId = req.headers['x-user-id'] || null;
  const isAdminRequest = req.headers['x-admin'] === 'true';
  const p = [];
  let userFilter = "";
  if (!isAdminRequest && userId) { userFilter = " AND user_id = ?"; p.push(userId); }
  else if (!isAdminRequest && !userId) { userFilter = " AND user_id IS NULL"; }

  res.json({
    totalImages: dbGet(`SELECT COUNT(*) as c FROM images WHERE is_deleted=0 ${userFilter} AND (tags IS NULL OR (tags NOT LIKE '%VIDEO%' AND tags NOT LIKE '%WEBSITE%'))`, p).c,
    totalVideos: dbGet(`SELECT COUNT(*) as c FROM images WHERE is_deleted=0 ${userFilter} AND tags LIKE '%VIDEO%'`, p).c,
    totalWebsites: dbGet(`SELECT COUNT(*) as c FROM images WHERE is_deleted=0 ${userFilter} AND tags LIKE '%WEBSITE%'`, p).c,
    totalSize: dbGet(`SELECT COALESCE(SUM(size),0) as c FROM images WHERE is_deleted=0 ${userFilter}`, p).c,
    totalViews: dbGet(`SELECT COALESCE(SUM(views),0) as c FROM images WHERE 1=1 ${userFilter}`, p).c,
    totalDownloads: dbGet(`SELECT COALESCE(SUM(downloads),0) as c FROM images WHERE 1=1 ${userFilter}`, p).c,
    deletedCount: dbGet(`SELECT COUNT(*) as c FROM images WHERE is_deleted=1 ${userFilter}`, p).c,
    folderCount: dbGet(`SELECT COUNT(*) as c FROM folders WHERE is_deleted=0 ${userFilter}`, p).c,
    cloudCount: dbGet(`SELECT COUNT(*) as c FROM images WHERE cloud_url IS NOT NULL AND cloud_url != '' AND is_deleted=0 ${userFilter}`, p).c
  });
});

app.get('/view/:id', (req, res) => {
  const img = dbGet('SELECT * FROM images WHERE id = ? AND is_deleted = 0', [req.params.id]);
  if (!img) return res.status(404).sendFile(path.join(__dirname, 'index.html'));
  dbRun('UPDATE images SET views = views + 1 WHERE id = ?', [req.params.id]);
  res.sendFile(path.join(__dirname, 'viewer.html'));
});

// === Safe Link System ===
app.post('/api/safe-link', express.json(), (req, res) => {
  try {
    const { item_id, expire_seconds, max_views, block_download, block_rightclick, block_inspect, show_username } = req.body;
    if (!item_id) return res.status(400).json({ error: 'item_id required' });
    const img = dbGet('SELECT id FROM images WHERE id = ? AND is_deleted = 0', [item_id]);
    if (!img) return res.status(404).json({ error: 'Item not found' });
    const crypto = require('crypto');
    const token = crypto.randomBytes(20).toString('hex');
    const id = uuidv4();
    dbRun(`INSERT INTO safe_links (id, item_id, token, expire_seconds, max_views, block_download, block_rightclick, block_inspect, show_username) VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, item_id, token, expire_seconds || 30, max_views || 1, block_download ? 1 : 0, block_rightclick ? 1 : 0, block_inspect ? 1 : 0, show_username ? 1 : 0]);
    res.json({ success: true, token, url: `/safe/${token}` });
  } catch (e) {
    console.error('[SafeLink Create Error]', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/safe-link/:token', (req, res) => {
  try {
    const link = dbGet(`SELECT sl.*, i.display_name, i.mimetype, i.tags, i.width, i.height, i.size, i.original_name, i.cloud_url, i.uploader_name,
      CASE WHEN i.password IS NOT NULL AND i.password != '' THEN 1 ELSE 0 END as has_password
      FROM safe_links sl JOIN images i ON sl.item_id = i.id WHERE sl.token = ?`, [req.params.token]);
    if (!link) return res.status(404).json({ error: 'Link not found' });
    const isAdmin = req.headers['x-admin'] === 'true' || req.query.admin === '1';
    if (!isAdmin) {
      if (link.expired) return res.status(410).json({ error: 'Link expired', expired: true });
      if (link.current_views >= link.max_views) return res.status(410).json({ error: 'Link expired', expired: true });
    }
    res.json(link);
  } catch (e) {
    console.error('[SafeLink Read Error]', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/safe-link/:token/view', express.json(), (req, res) => {
  try {
    const link = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!link) return res.status(404).json({ error: 'Link not found' });
    const isAdmin = req.headers['x-admin'] === 'true' || req.query.admin === '1';
    if (isAdmin) return res.json({ success: true, remaining: 'Unlimited', isAdmin: true });

    if (link.expired || link.current_views >= link.max_views) return res.status(410).json({ error: 'expired' });
    dbRun('UPDATE safe_links SET current_views = current_views + 1 WHERE token = ?', [req.params.token]);
    const updated = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    const remaining = updated.max_views - updated.current_views;
    if (remaining <= 0) {
      dbRun('UPDATE safe_links SET expired = 1 WHERE token = ?', [req.params.token]);
    }
    res.json({ success: true, remaining: Math.max(0, remaining) });
  } catch (e) {
    console.error('[SafeLink View Error]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Serve image/video through token only — hides real image ID
app.get('/api/safe-raw/:token', (req, res) => {
  try {
    const link = dbGet('SELECT sl.*, i.filename, i.mimetype FROM safe_links sl JOIN images i ON sl.item_id = i.id WHERE sl.token = ?', [req.params.token]);
    if (!link) return res.status(404).send('Not found');
    const isAdmin = req.query.admin === '1' || req.headers['x-admin'] === 'true';
    if (!isAdmin && link.current_views > link.max_views) return res.status(410).send('Expired');
    const fp = path.join(uploadsDir, link.filename);
    if (!fs.existsSync(fp)) return res.status(404).send('File not found');
    res.setHeader('Content-Type', link.mimetype || 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.sendFile(fp);
  } catch (e) {
    console.error('[SafeRaw Error]', e.message);
    res.status(500).send('Error');
  }
});

app.get('/api/safe-proxy/:token', (req, res) => {
  try {
    const link = dbGet('SELECT sl.*, i.original_name, i.cloud_url FROM safe_links sl JOIN images i ON sl.item_id = i.id WHERE sl.token = ?', [req.params.token]);
    if (!link) return res.status(404).send('Not found');
    const isAdmin = req.query.admin === '1' || req.headers['x-admin'] === 'true';
    if (!isAdmin && link.current_views > link.max_views) return res.status(410).send('Expired');
    const vidUrl = link.original_name || link.cloud_url;
    if (!vidUrl) return res.status(404).send('No video');
    res.redirect(`/api/proxy/video?url=${encodeURIComponent(vidUrl)}`);
  } catch (e) {
    console.error('[SafeProxy Error]', e.message);
    res.status(500).send('Error');
  }
});

app.get('/safe/:token', (req, res) => {
  try {
    const link = dbGet('SELECT * FROM safe_links WHERE token = ?', [req.params.token]);
    if (!link) return res.status(404).send('<html><body style="font-family:Inter,sans-serif;background:#07070d;color:#e0e0e0;display:flex;align-items:center;justify-content:center;height:100vh"><h2>Link not found</h2></body></html>');
    res.sendFile(path.join(__dirname, 'safe-viewer.html'));
  } catch (e) {
    console.error('[SafeLink Page Error]', e.message);
    res.status(500).send('Server error');
  }
});

// === Admin Routes ===
app.post('/api/admin/block_user', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  const { username, reason } = req.body;
  if (!username) return res.status(400).json({ error: 'username required' });
  dbRun('INSERT OR REPLACE INTO blocked_users (username, reason) VALUES (?, ?)', [username, reason]);
  res.json({ success: true });
});

app.post('/api/admin/unblock_user', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  dbRun('DELETE FROM blocked_users WHERE username = ?', [req.body.username]);
  res.json({ success: true });
});

app.post('/api/admin/block_ip', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true' && req.path !== '/api/admin/block_ip') return res.status(403).json({ error: 'Unauthorized' });
  const ip = req.body.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const reason = req.body.reason || 'DevTools abuse';
  dbRun('INSERT OR REPLACE INTO blocked_ips (ip, reason) VALUES (?, ?)', [ip, reason]);
  res.json({ success: true });
});

app.post('/api/admin/freeze', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  dbRun('INSERT OR REPLACE INTO global_settings (key, value) VALUES ("frozen", "1")');
  res.json({ success: true });
});

app.post('/api/admin/unfreeze', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  dbRun('INSERT OR REPLACE INTO global_settings (key, value) VALUES ("frozen", "0")');
  res.json({ success: true });
});

app.post('/api/admin/rename_user', express.json(), (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  const { old_name, new_name } = req.body;
  if (!old_name || !new_name) return res.status(400).json({ error: 'Requires old and new name' });
  const oldEsc = old_name.trim();
  const newEsc = new_name.trim();

  // Transfer ownership across all tables
  dbRun('UPDATE images SET uploader_name = ? WHERE uploader_name = ?', [newEsc, oldEsc]);
  dbRun('UPDATE folders SET uploader_name = ? WHERE uploader_name = ?', [newEsc, oldEsc]);
  dbRun('UPDATE user_ips SET username = ? WHERE username = ?', [newEsc, oldEsc]);
  dbRun('UPDATE item_tracking SET username = ? WHERE username = ?', [newEsc, oldEsc]);

  try {
    dbRun('UPDATE blocked_users SET username = ? WHERE username = ?', [newEsc, oldEsc]);
  } catch (e) { }

  res.json({ success: true, message: `Renamed ${oldEsc} to ${newEsc}` });
});

app.get('/api/admin/status', (req, res) => {
  if (req.headers['x-admin'] !== 'true') return res.status(403).json({ error: 'Unauthorized' });
  const frozen = dbGet('SELECT value FROM global_settings WHERE key = "frozen"');
  res.json({
    frozen: frozen && frozen.value === '1',
    user_ips: dbAll('SELECT * FROM user_ips WHERE last_seen >= datetime("now", "-2 hours") ORDER BY last_seen DESC LIMIT 50'),
    blocked_users: dbAll('SELECT * FROM blocked_users'),
    blocked_ips: dbAll('SELECT * FROM blocked_ips')
  });
});

app.get('/api/online_count', (req, res) => {
  // Count unique users seen in the last 3 minutes
  const active = dbGet('SELECT COUNT(DISTINCT username) as count FROM user_ips WHERE last_seen >= datetime("now", "-3 minutes")');
  res.json({ count: active ? active.count : 0 });
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

// === Global Error Handler ===
app.use((err, req, res, next) => {
  console.error('[Express Error]', req.method, req.url, '-', err.message);
  console.error(err.stack);
  res.status(500).json({ error: err.message });
});

process.on('uncaughtException', (err) => {
  console.error('[Uncaught Exception]', err.message);
  console.error(err.stack);
});

process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]', reason);
});

initDB().then(() => {
  const startServer = (port) => {
    const server = app.listen(port, () => {
      console.log(`\n  PixelVault running → http://localhost:${port}\n`);
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.log(`  Port ${port} is already in use, trying ${port + 1}...`);
        startServer(port + 1);
      } else {
        console.error('Server error:', err);
        process.exit(1);
      }
    });
  };

  startServer(PORT);
}).catch(err => {
  console.error('DB init failed:', err);
  process.exit(1);
});
