import { Router, type Request } from 'express';
import { currentUserId } from '../auth/middleware.js';
import {
  createDocument,
  deleteDocument,
  getActiveFile,
  getDocument,
  listDocuments,
  replaceDocument,
} from '../documents/service.js';
import { rejectOversizedUpload, uploadMiddleware, validateUpload } from '../documents/upload.js';
import { notFound } from '../lib/errors.js';
import { isUuid } from '../lib/validate.js';

/** Invalid IDs get the same 404 as someone else's document. */
function documentId(req: Request): string {
  const id = req.params.id;
  if (!isUuid(id)) throw notFound('Document');
  return id;
}

export function documentsRouter(): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    res.json({ documents: await listDocuments(currentUserId(req)) });
  });

  router.post('/', rejectOversizedUpload, uploadMiddleware, async (req, res) => {
    const upload = await validateUpload(req.file);
    res.status(201).json({ document: await createDocument(currentUserId(req), upload) });
  });

  router.get('/:id', async (req, res) => {
    res.json({ document: await getDocument(currentUserId(req), documentId(req)) });
  });

  /** Upload a new version of an existing document. */
  router.post('/:id/versions', rejectOversizedUpload, uploadMiddleware, async (req, res) => {
    const id = documentId(req);
    const upload = await validateUpload(req.file);
    res.status(201).json({ document: await replaceDocument(currentUserId(req), id, upload) });
  });

  router.delete('/:id', async (req, res) => {
    await deleteDocument(currentUserId(req), documentId(req));
    res.status(204).end();
  });

  /**
   * Streams the active version's original PDF to its owner. There are no
   * public or long-lived URLs: every request is authenticated and authorised.
   */
  router.get('/:id/file', async (req, res) => {
    const file = await getActiveFile(currentUserId(req), documentId(req));
    const asciiName = file.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.data);
  });

  return router;
}
