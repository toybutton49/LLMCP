import type { Express } from 'express';
import { isChatImageId } from '../../src/utils/chatImages';
import { readChatImage, saveChatImage } from '../vision/chatImageStore';
import { asyncRoute, isPlainObjectBody } from './routeHelpers';

export function registerChatImageRoutes(app: Express): void {
  app.post('/api/chat/images', asyncRoute(async (req, res) => {
    if (!isPlainObjectBody(req.body)) {
      res.status(400).json({ error: 'Image upload requires a JSON object.' });
      return;
    }
    try {
      const image = await saveChatImage(req.body);
      res.json({ ok: true, image });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'The image could not be stored.' });
    }
  }));

  app.get('/api/chat/images/:id', (req, res) => {
    const id = String(req.params.id || '');
    if (!isChatImageId(id)) {
      res.status(400).json({ error: 'The image id is invalid.' });
      return;
    }
    const stored = readChatImage(id);
    if (!stored) {
      res.status(404).json({ error: 'The image is not in local chat storage.' });
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.send(stored.bytes);
  });
}
