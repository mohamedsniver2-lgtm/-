const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');

const app = express();
const uploadDir = path.resolve(__dirname, process.env.UPLOAD_DIR || 'uploads');
const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, '');
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabaseBucket = process.env.SUPABASE_BUCKET || 'pdf-files';
const maxFileSize = 20 * 1024 * 1024;

if (Boolean(supabaseUrl) !== Boolean(supabaseKey)) {
  throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be configured.');
}

const upload = multer({
  dest: uploadDir,
  limits: { fileSize: maxFileSize, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (path.extname(file.originalname).toLowerCase() !== '.pdf') {
      callback(new Error('INVALID_FILE_TYPE'));
      return;
    }

    callback(null, true);
  },
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.sendStatus(200);
});

async function uploadToSupabase(id, filePath) {
  const objectName = `${id}.pdf`;
  const objectPath = `${encodeURIComponent(supabaseBucket)}/${encodeURIComponent(objectName)}`;
  const response = await fetch(`${supabaseUrl}/storage/v1/object/${objectPath}`, {
    method: 'POST',
    headers: {
      apikey: supabaseKey,
      authorization: `Bearer ${supabaseKey}`,
      'content-type': 'application/pdf',
      'x-upsert': 'false',
    },
    body: await fs.readFile(filePath),
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Supabase Storage returned ${response.status}: ${details}`);
  }
}

app.post('/api/files', (req, res) => {
  upload.single('pdf')(req, res, async (error) => {
    if (error) {
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'حجم الملف يتجاوز الحد المسموح (20 ميغابايت).' });
        return;
      }

      if (error.message === 'INVALID_FILE_TYPE') {
        res.status(400).json({ error: 'يرجى اختيار ملف بامتداد PDF.' });
        return;
      }

      console.error('File upload failed:', error);
      res.status(500).json({ error: 'تعذر رفع الملف.' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'يرجى اختيار ملف PDF.' });
      return;
    }

    let storedFilePath;
    try {
      const handle = await fs.open(req.file.path, 'r');
      const header = Buffer.alloc(5);
      let bytesRead;
      try {
        ({ bytesRead } = await handle.read(header, 0, header.length, 0));
      } finally {
        await handle.close();
      }

      if (bytesRead !== header.length || header.toString() !== '%PDF-') {
        await fs.unlink(req.file.path);
        res.status(400).json({ error: 'محتوى الملف ليس ملف PDF صالحًا.' });
        return;
      }

      const id = crypto.randomUUID();
      const baseUrl = (
        process.env.PUBLIC_URL
        || process.env.RENDER_EXTERNAL_URL
        || `${req.protocol}://${req.get('host')}`
      )
        .replace(/\/+$/, '');
      const fileUrl = supabaseUrl
        ? `${supabaseUrl}/storage/v1/object/public/${encodeURIComponent(supabaseBucket)}/${encodeURIComponent(`${id}.pdf`)}`
        : `${baseUrl}/files/${id}`;
      const qrCode = await QRCode.toDataURL(fileUrl, { width: 280, margin: 2 });

      if (supabaseUrl) {
        await uploadToSupabase(id, req.file.path);
        await fs.unlink(req.file.path).catch((cleanupError) => {
          console.error('Failed to remove temporary PDF:', cleanupError);
        });
      } else {
        const filePath = path.join(uploadDir, `${id}.pdf`);
        await fs.rename(req.file.path, filePath);
        storedFilePath = filePath;
      }

      res.status(201).json({ fileName: req.file.originalname, fileUrl, qrCode });
    } catch (uploadError) {
      await fs.unlink(storedFilePath || req.file.path).catch((cleanupError) => {
        if (cleanupError.code !== 'ENOENT') {
          console.error('Failed to clean up uploaded file:', cleanupError);
        }
      });
      console.error('Could not process uploaded PDF:', uploadError);
      res.status(500).json({ error: 'تعذر تجهيز الملف ورمز QR.' });
    }
  });
});

app.get('/files/:id', async (req, res, next) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) {
    res.sendStatus(404);
    return;
  }

  const filePath = path.join(uploadDir, `${req.params.id}.pdf`);
  try {
    await fs.access(filePath);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.sendFile(filePath, (error) => {
      if (error && !res.headersSent) {
        next(error);
      }
    });
  } catch (error) {
    if (error.code === 'ENOENT') {
      res.sendStatus(404);
      return;
    }
    next(error);
  }
});

app.use((error, _req, res, _next) => {
  console.error('Request failed:', error);
  res.status(500).json({ error: 'حدث خطأ أثناء معالجة الطلب.' });
});

if (require.main === module) {
  fs.mkdir(uploadDir, { recursive: true })
    .then(() => {
      const port = Number(process.env.PORT) || 3000;
      app.listen(port, () => {
        console.log(`PDF QR app listening on port ${port}`);
      });
    })
    .catch((error) => {
      console.error('Could not create upload directory:', error);
      process.exitCode = 1;
    });
}

module.exports = app;
