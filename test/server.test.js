const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

let app;
let baseUrl;
let uploadDir;
let server;

before(async () => {
  uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdf-qr-test-'));
  process.env.UPLOAD_DIR = uploadDir;
  app = require('../server');

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await fs.rm(uploadDir, { recursive: true, force: true });
});

function pdfForm(filename, content) {
  const form = new FormData();
  form.append('pdf', new Blob([content], { type: 'application/pdf' }), filename);
  return form;
}

test('uploads a PDF, returns a QR code, and serves the PDF at its URL', async () => {
  const response = await fetch(`${baseUrl}/api/files`, {
    method: 'POST',
    body: pdfForm('sample.pdf', '%PDF-1.4\n%%EOF'),
  });

  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.fileName, 'sample.pdf');
  assert.match(result.qrCode, /^data:image\/png;base64,/);

  const fileResponse = await fetch(result.fileUrl);
  assert.equal(fileResponse.status, 200);
  assert.equal(fileResponse.headers.get('content-type'), 'application/pdf');
  assert.equal(fileResponse.headers.get('content-disposition'), 'inline');
  assert.equal(await fileResponse.text(), '%PDF-1.4\n%%EOF');
});

test('rejects a PDF filename with non-PDF content and removes the upload', async () => {
  const filesBefore = await fs.readdir(uploadDir);
  const response = await fetch(`${baseUrl}/api/files`, {
    method: 'POST',
    body: pdfForm('fake.pdf', 'not a PDF'),
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await fs.readdir(uploadDir), filesBefore);
});

test('rejects files that do not have a PDF extension', async () => {
  const filesBefore = await fs.readdir(uploadDir);
  const response = await fetch(`${baseUrl}/api/files`, {
    method: 'POST',
    body: pdfForm('notes.txt', 'text'),
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await fs.readdir(uploadDir), filesBefore);
});
