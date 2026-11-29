'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const F = require('../lib/fetcher');

test('服务端：本地工作台免登录直通、跨站写请求拒绝与敏感路径隔离', async (t) => {
  const parent = fs.realpathSync(os.tmpdir());
  const dataDir = fs.mkdtempSync(path.join(parent, 'rollboard-access-'));
  const child = spawn(process.execPath, ['-e', "const s=require('./server');s.on('listening',()=>process.send({port:s.address().port}));"], {
    cwd: path.join(__dirname, '..'), stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ROLLBOARD_DATA: dataDir }
  });
  t.after(async () => {
    if (child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    const target = path.resolve(dataDir);
    assert.equal(path.dirname(target), parent);
    assert.ok(path.basename(target).startsWith('rollboard-access-'));
    fs.rmSync(target, { recursive: true, force: true });
  });
  const { port } = await new Promise((resolve, reject) => {
    child.once('message', resolve); child.once('error', reject);
    child.once('exit', () => reject(new Error('测试服务未能启动')));
  });
  const base = `http://127.0.0.1:${port}`;
  const call = async (p, method = 'GET', body, headers = {}) => {
    const res = await F.request(base + p, { method, body, headers });
    return { ...res, json: JSON.parse(res.text) };
  };
  const sameOriginHeaders = { Origin: base };
  assert.equal((await call('/api/config', 'GET')).status, 200);
  assert.equal((await call('/api/sources', 'GET')).status, 200);
  assert.equal((await call('/api/config', 'PUT', { auth: { username: 'jury' }, medals: { gold: 2 } }, sameOriginHeaders)).status, 200);
  assert.equal((await call('/api/config', 'PUT', { medals: { gold: 99 } }, { Origin: 'https://other.test' })).status, 403);
  assert.equal((await call('/api/config', 'GET')).json.data.medals.gold, 2);
  const health = await call('/api/health');
  assert.equal(health.status, 200); assert.equal(health.json.data.dataDir, undefined);
  const config = await call('/api/board-config');
  assert.equal(config.status, 200); assert.deepEqual(Object.keys(config.json.data).sort(), ['board', 'keys']);
  const demo = await call('/api/demo', 'POST', {}, sameOriginHeaders);
  assert.equal(demo.status, 200);
  const id = demo.json.data.file.id;
  for (const p of ['/api/files', `/api/files/${id}`, `/api/files/${id}/download`]) assert.equal((await call(p)).status, 200);
});
