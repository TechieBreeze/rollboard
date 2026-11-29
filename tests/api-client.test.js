'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const code = fs.readFileSync(path.join(__dirname, '../public/js/api.js'), 'utf8');

test('API 客户端直接请求 JSON 并在业务错误时透传错误信息', async () => {
  const calls = [];
  const context = {
    window: {},
    fetch: async (url, options) => {
      calls.push({ url, ...options });
      if (url === '/api/fail') return { ok: false, status: 400, json: async () => ({ ok: false, error: '参数错误' }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { name: 'RollBoard' } }) };
    }
  };
  vm.createContext(context); vm.runInContext(code, context);
  const res = await context.window.API.get('/api/health');
  assert.equal(res.name, 'RollBoard');
  assert.equal(calls.length, 1);
  await assert.rejects(() => context.window.API.post('/api/fail', { a: 1 }), /参数错误/);
});
