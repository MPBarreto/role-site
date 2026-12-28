import { defineConfig, loadEnv, mergeConfig } from 'vite';
import baseConfig from './vite.config.js';
import events from './api/events.js';
import eventShare from './api/event-share.js';

const stagingDatabase = 'https://zilnfxbgzrwzqvspfkev.supabase.co';
const stagingApp = 'https://staging-app.matchie.events';
const port = 5176;

export default defineConfig(({ command, mode }) => {
  if (command !== 'serve' || mode !== 'staging') {
    throw new Error('Use Vite com --config vite.staging.config.js --mode staging.');
  }
  const env = loadEnv(mode, process.cwd(), 'MATCHIE_STAGING_');
  const key = env.MATCHIE_STAGING_SUPABASE_PUBLISHABLE_KEY;
  if (env.MATCHIE_STAGING_SUPABASE_URL !== stagingDatabase || !/^sb_publishable_[\w-]+$/.test(key ?? '')) {
    throw new Error('A prévia exige a URL e a chave publicável do Role-Staging.');
  }

  Object.assign(process.env, {
    SUPABASE_URL: stagingDatabase,
    SUPABASE_PUBLISHABLE_KEY: key,
    EVENT_APP_ORIGIN: stagingApp,
    EVENT_SHARE_ORIGIN: `http://localhost:${port}`,
  });

  return mergeConfig(baseConfig, {
    server: { host: '127.0.0.1', port, strictPort: true },
    envPrefix: 'MATCHIE_PREVIEW_PUBLIC_',
    define: { 'import.meta.env.VITE_CLARITY_PROJECT_ID': JSON.stringify('disabled-preview') },
    plugins: [{
      name: 'local-staging-events',
      transformIndexHtml(html) {
        return html.replaceAll('https://app.matchie.club', stagingApp)
          .replaceAll('https://host.matchie.club', stagingApp);
      },
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          const remote = req.socket.remoteAddress;
          if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) {
            res.writeHead(403).end();
            return;
          }

          const url = new URL(req.url ?? '/', 'http://localhost');
          const isFeed = /^\/api\/events\/?$/.test(url.pathname);
          const isCatalog = /^\/events\/?$/.test(url.pathname);
          const detail = /^\/events\/([0-9a-f]{16})(?:\/[^/]+)?\/?$/i.exec(url.pathname);
          if (!isFeed && !isCatalog && !detail) {
            if (url.pathname.startsWith('/api/')) {
              res.writeHead(404).end();
              return;
            }
            return next();
          }

          if (!['GET', 'HEAD'].includes(req.method)) {
            res.setHeader('Allow', 'GET, HEAD');
            res.writeHead(405).end();
            return;
          }

          req.query = { ...Object.fromEntries(url.searchParams) };
          res.status = (status) => { res.statusCode = status; return res; };
          res.send = (body) => {
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Robots-Tag', 'noindex, nofollow');
            res.end(body);
          };
          res.json = (body) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.send(JSON.stringify(body));
          };

          try {
            if (isFeed) return await events(req, res);
            req.query.directory = isCatalog ? '1' : '0';
            req.query.shareCode = detail?.[1] ?? '';
            return await eventShare(req, res);
          } catch (error) {
            return next(error);
          }
        });
      },
    }],
  });
});
