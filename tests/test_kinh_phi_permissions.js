const assert = require('assert');
const http = require('http');
const express = require('express');
const router = require('../src/routes/kinhPhiHoatDong');

function request(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        let parsed = body;
        try { parsed = JSON.parse(body); } catch (error) { /* giữ nội dung thô để chẩn đoán */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
  });
}

async function run() {
  const app = express();
  app.use('/api/unauthenticated', router);
  app.use('/api/forbidden', (req, res, next) => {
    req.user = { id: 99, role: 'hoc_vu', is_superuser: false };
    next();
  }, router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const port = server.address().port;
  try {
    const unauthenticated = await request(port, '/api/unauthenticated/meta');
    assert.strictEqual(unauthenticated.status, 401);
    const forbidden = await request(port, '/api/forbidden/meta');
    assert.strictEqual(forbidden.status, 403);
    assert.match(forbidden.body.error, /Super Admin.*Kế toán/);
    console.log('KinhPhiHoatDong permission tests: PASS');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
