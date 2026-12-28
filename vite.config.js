import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { isPreview, STAGING_APP_ORIGIN } from './deployment-environment.js';

const projectRoot = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  define: {
    'import.meta.env.VITE_MATCHIE_PREVIEW': JSON.stringify(isPreview()),
  },
  plugins: [{
    name: 'vercel-matchie-preview',
    apply: 'build',
    transformIndexHtml(html) {
      if (!isPreview()) return html;
      return html
        .replaceAll('https://app.matchie.club', STAGING_APP_ORIGIN)
        .replaceAll('https://host.matchie.club', STAGING_APP_ORIGIN)
        .replace(/<meta\s+name=["']robots["'][^>]*>/gi, '')
        .replace('</head>', '<meta name="robots" content="noindex,nofollow">\n</head>');
    },
  }, {
    name: 'local-producer-qualification-route',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? '';
        const match = url.match(/^\/produtores\/qualificacao\/?(\?.*)?$/);
        if (match) req.url = '/produtores-qualificacao.html' + (match[1] ?? '');
        next();
      });
    }
  }],
  build: {
    rolldownOptions: {
      input: {
        home: resolve(projectRoot, 'index.html'),
        terms: resolve(projectRoot, 'terms.html'),
        privacy: resolve(projectRoot, 'privacy.html'),
        accountDeletion: resolve(projectRoot, 'account-deletion.html'),
        childSafety: resolve(projectRoot, 'child-safety.html'),
        refunds: resolve(projectRoot, 'reembolsos.html'),
        producers: resolve(projectRoot, 'produtores.html'),
        producerQuiz: resolve(projectRoot, 'produtores-qualificacao.html'),
        tutorial: resolve(projectRoot, 'tutorial.html'),
        investmentPitch: resolve(projectRoot, 'pitch/investment/index.html')
      }
    }
  }
});
