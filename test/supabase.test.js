const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const serviceRoleKey = 'test-service-role-key';
let app;
let baseUrl;
let uploadDir;
let server;
let storageServer;
let storedObject;

before(async () => {
  uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdf-qr-supabase-test-'));

  storageServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    storedObject = {
      url: req.url,
      apiKey: req.headers.apikey,
      authorization: req.headers.authorization,
      contentType: req.headers['content-type'],
      body: Buffer.concat(chunks).toString(),
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"Key":"pdf-files/test.pdf"}');
  });
  storageServer.listen(0, '127.0.0.1');
  await new Promise((resolve) => storageServer.once('listening', resolve));

  process.env.UPLOAD_DIR = uploadDir;
  process.env.SUPABASE_URL = `http://127.0.0.1:${storageServer.address().port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = serviceRoleKey;
  process.env.SUPABASE_BUCKET = 'pdf-files';
  app = require('../server');

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await Promise.all([
    new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
    new Promise((resolve, reject) => {
      storageServer.close((error) => (error ? reject(error) : resolve()));
    }),
  ]);
  await fs.rm(uploadDir, { recursive: true, force: true });
});

test('stores uploaded PDFs in Supabase and returns a public URL for the QR code', async () => {
  const form = new FormData();
  form.append('pdf', new Blob(['%PDF-1.4\n%%EOF'], { type: 'application/pdf' }), 'guide.pdf');

  const response = await fetch(`${baseUrl}/api/files`, { method: 'POST', body: form });
  const result = await response.json();

  assert.equal(response.status, 201);
  assert.equal(result.fileName, 'guide.pdf');
  assert.match(result.fileUrl, /^http:\/\/127\.0\.0\.1:\d+\/storage\/v1\/object\/public\/pdf-files\/[0-9a-f-]+\.pdf$/);
  assert.match(result.qrCode, /^data:image\/png;base64,/);
  assert.equal(storedObject.url, new URL(result.fileUrl).pathname.replace('/public/', '/'));
  assert.equal(storedObject.apiKey, serviceRoleKey);
  assert.equal(storedObject.authorization, `Bearer ${serviceRoleKey}`);
  assert.equal(storedObject.contentType, 'application/pdf');
  assert.equal(storedObject.body, '%PDF-1.4\n%%EOF');
  assert.deepEqual(await fs.readdir(uploadDir), []);
  assert.equal(JSON.stringify(result).includes(serviceRoleKey), false);
});
