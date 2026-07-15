import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.get('/api/config', (req, res) => {
    res.json({
      GEMINI_API_KEY: process.env.GEMINI_API_KEY || ''
    });
  });

  // Add middleware to configure headers for iframe embedding
  app.use((req, res, next) => {
    // Remove X-Frame-Options to allow framing
    res.removeHeader('X-Frame-Options');
    
    // Set Content-Security-Policy to allow framing from specified origins
    // 'frame-ancestors *' allows all, but we can specify the requested URL alongside others if needed
    // 'frame-ancestors *' is straightforward and covers the user's request.
    const csp = res.getHeader('Content-Security-Policy')?.toString() || '';
    if (!csp.includes('frame-ancestors')) {
      const newCsp = csp ? `${csp}; frame-ancestors *` : 'frame-ancestors *';
      res.setHeader('Content-Security-Policy', newCsp);
    }

    next();
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, {
      setHeaders: (res) => {
        res.removeHeader('X-Frame-Options');
        const csp = res.getHeader('Content-Security-Policy')?.toString() || '';
        if (!csp.includes('frame-ancestors')) {
          const newCsp = csp ? `${csp}; frame-ancestors *` : 'frame-ancestors *';
          res.setHeader('Content-Security-Policy', newCsp);
        }
      }
    }));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
