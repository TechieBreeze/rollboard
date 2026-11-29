#!/usr/bin/env node
/**
 * RollBoard Studio —— 本地滚榜工作台
 *
 *   npm start      → http://127.0.0.1:5173
 *   HOST=0.0.0.0 PORT=8080 npm start   → 同一局域网可访问（现场大屏用）
 *
 * 零第三方依赖，Node >= 18 直接运行。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const store = require('./lib/store.js');
const S = require('./lib/schema.js');
const Adapters = require('./lib/adapters/index.js');
const Demo = require('./lib/demo.js');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 32 * 1024 * 1024;

function sameOrigin(req) {
  if (!req.headers.origin) return true;
  const protocol = req.socket.encrypted ? 'https:' : 'http:';
  return req.headers.origin === protocol + '//' + req.headers.host;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};
const LOGO_EXTS = new Set(['.svg', '.png', '.webp', '.jpg', '.jpeg', '.ico']);

function scanLogos(dir, urlPrefix) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const ext = path.extname(name).toLowerCase();
    if (!LOGO_EXTS.has(ext)) continue;
    const stem = path.basename(name, ext).trim();
    if (!stem) continue;
    // 同名文件优先保留 svg > png > webp > jpg
    if (!out[stem] || ext === '.svg') out[stem] = urlPrefix + encodeURIComponent(name);
  }
  return out;
}

function listLogoEntries(dir, urlPrefix) {
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const name of fs.readdirSync(dir)) {
    const ext = path.extname(name).toLowerCase();
    if (!LOGO_EXTS.has(ext)) continue;
    const stem = path.basename(name, ext).trim();
    if (!stem) continue;
    const stat = fs.statSync(path.join(dir, name));
    entries.push({
      name: stem,
      filename: name,
      url: urlPrefix + encodeURIComponent(name),
      size: stat.size,
      mtime: stat.mtime.toISOString()
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

function cleanLogoName(raw) {
  return String(raw || '')
    .trim()
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/g, '')
    .replace(/\.+$/g, '')
    .trim()
    .slice(0, 64);
}

function send(res, status, body, headers) {
  const h = Object.assign({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, headers || {});
  if (body === undefined || body === null) {
    res.writeHead(status, h); res.end(); return;
  }
  if (typeof body === 'object' && !Buffer.isBuffer(body)) {
    const s = JSON.stringify(body);
    res.writeHead(status, Object.assign({ 'Content-Type': MIME['.json'], 'Content-Length': Buffer.byteLength(s) }, h));
    res.end(s);
    return;
  }
  res.writeHead(status, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, h));
  res.end(body);
}

const ok = (res, data) => send(res, 200, { ok: true, data });
const fail = (res, err, status) => {
  const e = err instanceof Error ? err : new Error(String(err));
  const payload = { ok: false, error: e.message };
  if (e.details) payload.details = e.details;
  console.error('[API ERROR]', e.message);
  send(res, status || 400, payload);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); }
      catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  try { rel = decodeURIComponent(rel); } catch (e) { return send(res, 400, 'Bad path'); }
  let file;
  let allowed = [PUBLIC, path.join(ROOT, 'lib')];
  if (rel === 'vendor/schema.js') file = path.join(ROOT, 'lib', 'schema.js');
  else if (rel === 'vendor/engine.js') file = path.join(ROOT, 'lib', 'engine.js');
  else if (rel.startsWith('logos/custom/')) {
    file = path.join(store.DIR_LOGOS, rel.slice('logos/custom/'.length));
    allowed = [store.DIR_LOGOS];
  } else file = path.join(PUBLIC, rel);

  // 目录穿越防护
  const abs = path.resolve(file);
  if (!allowed.some((d) => abs.startsWith(path.resolve(d) + path.sep))) {
    return send(res, 403, 'Forbidden');
  }
  fs.stat(abs, (err, stat) => {
    if (err || !stat.isFile()) {
      if (rel === 'index.html') return send(res, 404, '缺少 public/index.html');
      return send(res, 404, 'Not found: ' + rel);
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(abs).pipe(res);
  });
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method.toUpperCase();
  if (!['GET', 'HEAD'].includes(method) && !sameOrigin(req)) {
    return send(res, 403, { ok: false, error: '拒绝跨站请求' });
  }
  if (['POST', 'PUT'].includes(method) && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    return send(res, 415, { ok: false, error: '请求必须使用 application/json' });
  }
  const body = (method === 'POST' || method === 'PUT') ? await readBody(req) : {};
  const seg = p.split('/').filter(Boolean); // ['api', ...]

  if (p === '/api/health' && method === 'GET') {
    return ok(res, { name: 'RollBoard Studio', version: '1.0.0' });
  }
  if (p === '/api/logos' && method === 'GET') {
    store.ensure();
    return ok(res, {
      custom: scanLogos(store.DIR_LOGOS, '/logos/custom/'),
      builtin: scanLogos(path.join(PUBLIC, 'logos'), '/logos/'),
      customList: listLogoEntries(store.DIR_LOGOS, '/logos/custom/'),
      builtinList: listLogoEntries(path.join(PUBLIC, 'logos'), '/logos/')
    });
  }
  if (p === '/api/logos/fetch-url' && method === 'POST') {
    const rawUrl = String(body.url || '').trim();
    let parsed;
    try { parsed = new URL(rawUrl); } catch (e) { throw new Error('图片网址格式不正确'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('仅支持 http / https 图片网址');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let resp;
    try {
      resp = await fetch(parsed.href, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'RollBoardStudio/1.0' }
      });
    } finally { clearTimeout(timer); }
    if (!resp.ok) throw new Error(`拉取图片失败：HTTP ${resp.status}`);
    const ct = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const arrBuf = await resp.arrayBuffer();
    if (arrBuf.byteLength > 8 * 1024 * 1024) throw new Error('图片超过 8 MB 限制');
    const buf = Buffer.from(arrBuf);
    let mime = ct.startsWith('image/') ? ct : '';
    if (!mime) {
      const ext = path.extname(parsed.pathname).toLowerCase();
      mime = MIME[ext] || (buf.slice(0, 64).toString('utf8').includes('<svg') ? 'image/svg+xml' : '');
    }
    if (!mime || !mime.startsWith('image/')) throw new Error('该网址返回的不是图片文件');
    const guessedName = cleanLogoName(decodeURIComponent(path.basename(parsed.pathname, path.extname(parsed.pathname))));
    return ok(res, {
      mime,
      filename: guessedName,
      dataUrl: `data:${mime};base64,${buf.toString('base64')}`
    });
  }
  if (p === '/api/logos' && method === 'POST') {
    store.ensure();
    const name = cleanLogoName(body.name);
    if (!name) throw new Error('请填写学校名称或简称');
    const dataUrl = String(body.dataUrl || '');
    const m = /^data:(image\/(?:png|svg\+xml|webp|jpeg));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!m) throw new Error('图片数据格式不受支持（仅支持 PNG / SVG / WebP / JPEG）');
    const mime = m[1].toLowerCase();
    const ext = mime === 'image/svg+xml' ? '.svg' : mime === 'image/webp' ? '.webp' : mime === 'image/jpeg' ? '.jpg' : '.png';
    const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    if (!buf.length || buf.length > 4 * 1024 * 1024) throw new Error('图片大小须在 1 B ~ 4 MB 之间');
    // 若存在同名不同后缀的旧自定义校徽，先清理避免冲突
    for (const oldExt of LOGO_EXTS) {
      const oldFile = path.join(store.DIR_LOGOS, name + oldExt);
      if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
    }
    const filename = name + ext;
    const target = path.resolve(path.join(store.DIR_LOGOS, filename));
    if (!target.startsWith(path.resolve(store.DIR_LOGOS) + path.sep)) throw new Error('非法文件名');
    fs.writeFileSync(target, buf);
    return ok(res, { name, filename, url: '/logos/custom/' + encodeURIComponent(filename), size: buf.length });
  }
  if (seg[1] === 'logos' && seg[2] && method === 'DELETE') {
    store.ensure();
    const fname = decodeURIComponent(seg[2]);
    if (fname.includes('/') || fname.includes('\\') || fname.includes('..')) throw new Error('非法文件名');
    const target = path.resolve(path.join(store.DIR_LOGOS, fname));
    if (!target.startsWith(path.resolve(store.DIR_LOGOS) + path.sep)) throw new Error('非法文件名');
    if (!fs.existsSync(target)) return ok(res, { deleted: false });
    fs.unlinkSync(target);
    return ok(res, { deleted: true });
  }

  if (p === '/api/types' && method === 'GET') return ok(res, Adapters.listTypes());
  if (p === '/api/board-config' && method === 'GET') {
    const cfg = store.getConfig();
    return ok(res, { board: cfg.board, keys: cfg.keys });
  }

  /* 全局配置 */
  if (p === '/api/config' && method === 'GET') return ok(res, store.getConfig());
  if (p === '/api/config' && method === 'PUT') return ok(res, store.saveConfig(body));
  if (p === '/api/config' && method === 'DELETE') return ok(res, store.resetConfig());

  /* 数据源 */
  if (p === '/api/sources' && method === 'GET') return ok(res, store.listSources());
  if (p === '/api/sources' && method === 'POST') {
    if (!body.baseUrl) throw new Error('请填写 OJ 地址');
    return ok(res, store.saveSource(body));
  }
  if (seg[1] === 'sources' && seg[2] && method === 'DELETE') {
    return ok(res, { deleted: store.deleteSource(decodeURIComponent(seg[2])) });
  }

  /* 连接测试 / 比赛列表 */
  if (p === '/api/contests' && method === 'POST') {
    const source = store.getSource(body.sourceId);
    if (!source) throw new Error('数据源不存在：' + body.sourceId);
    return ok(res, await Adapters.listContests(source, body.auth || {}));
  }
  if (p === '/api/test' && method === 'POST') {
    const source = store.getSource(body.sourceId);
    if (!source) throw new Error('数据源不存在：' + body.sourceId);
    if (!body.contestId) throw new Error('请填写比赛 ID 用于测试');
    return ok(res, await Adapters.testContest(source, body.auth || {}, body.contestId));
  }

  /* 拉取并生成统一数据文件 */
  if (p === '/api/fetch' && method === 'POST') {
    const source = store.getSource(body.sourceId);
    if (!source) throw new Error('数据源不存在：' + body.sourceId);
    if (!body.contestId) throw new Error('请填写比赛 ID');
    const options = body.options || {};
    const result = await Adapters.fetchContest(source, body.auth || {}, body.contestId, options);
    const entry = store.saveFile(result.data, result.raw);
    return ok(res, {
      file: entry,
      summary: S.summarize(result.data),
      validation: result.data.meta.validation,
      warnings: result.warnings
    });
  }

  /* 导入任意原始 JSON */
  if (p === '/api/import' && method === 'POST') {
    if (body.raw === undefined) throw new Error('缺少 raw 内容');
    const raw = typeof body.raw === 'string' ? JSON.parse(body.raw) : body.raw;
    const { data, warnings, kind } = Adapters.importAny(raw, body.options || {});
    const entry = store.saveFile(data, { kind: 'import', importedAt: new Date().toISOString(), original: raw });
    return ok(res, { file: entry, kind, warnings, summary: S.summarize(data) });
  }

  /* 生成演示数据 */
  if (p === '/api/demo' && method === 'POST') {
    const data = Demo.generate(Number(body.seed) || 20261110);
    const entry = store.saveFile(data, null);
    return ok(res, { file: entry, summary: S.summarize(data) });
  }

  /* 本地数据文件 */
  if (p === '/api/files' && method === 'GET') return ok(res, store.listFiles());
  if (p === '/api/files' && method === 'PUT') {
    // 直接覆盖保存一份 rollboard/1 数据（前端编辑器/导入使用）
    const { data, warnings, kind } = Adapters.importAny(body.data || body, body.options || {});
    const entry = store.saveFile(data, null);
    return ok(res, { file: entry, kind, warnings });
  }
  if (seg[1] === 'files' && seg[2]) {
    const id = decodeURIComponent(seg[2]);
    if (seg[3] === 'download' && method === 'GET') {
      const data = store.getFile(id);
      if (!data) return send(res, 404, '文件不存在');
      return send(res, 200, data, {
        'Content-Type': MIME['.json'],
        'Content-Disposition': `attachment; filename="${S.slug(id)}.rboard.json"`
      });
    }
    if (seg[3] === 'raw' && method === 'GET') {
      const f = store.rawFileOf(id);
      if (!f) return send(res, 404, '原始快照不存在');
      return send(res, 200, fs.readFileSync(f, 'utf8'), { 'Content-Type': MIME['.json'] });
    }
    if (method === 'GET') {
      const data = store.getFile(id);
      if (!data) return send(res, 404, '文件不存在');
      return ok(res, data);
    }
    if (method === 'DELETE') return ok(res, { deleted: store.deleteFile(id) });
  }

  return send(res, 404, { ok: false, error: '未知接口: ' + method + ' ' + p });
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch (e) { return send(res, 400, 'Bad request'); }
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((e) => fail(res, e));
    return;
  }
  serveStatic(res, url.pathname);
});

store.ensure();
server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════╗');
  console.log('  ║            RollBoard Studio  ·  滚榜工作台            ║');
  console.log('  ╚══════════════════════════════════════════════════════╝');
  const port = server.address().port;
  const host = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : (HOST.includes(':') ? `[${HOST}]` : HOST);
  console.log(`  工作台   http://${host}:${port}/`);
  console.log(`  配置中心 http://${host}:${port}/setup.html`);
  console.log(`  滚榜大屏 http://${host}:${port}/board.html`);
  console.log(`  数据目录 ${store.DATA}`);
  console.log('');
});

module.exports = server;
