import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { createPortfolioApp } from './server/app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = createPortfolioApp();

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use('/data', express.static(path.resolve(__dirname, 'data')));
    app.use('/assets/images', express.static(path.resolve(__dirname, 'assets', 'images')));
    app.use(express.static(distDir));
  } else {
    app.use('/data', express.static(path.resolve(__dirname, 'data')));
    app.use('/assets', express.static(path.resolve(__dirname, 'assets')));
    app.get('/firebase-applet-config.json', (_req, res) =>
      res.sendFile(path.resolve(__dirname, 'firebase-applet-config.json'))
    );
    app.get('/favicon.svg', (_req, res) => res.sendFile(path.resolve(__dirname, 'favicon.svg')));
    app.get('/robots.txt', (_req, res) => res.sendFile(path.resolve(__dirname, 'robots.txt')));
    app.get('/sitemap.xml', (_req, res) => res.sendFile(path.resolve(__dirname, 'sitemap.xml')));

    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Portfolio server running at http://localhost:${PORT}`);
  });
}

startServer();
