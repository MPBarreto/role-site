import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const projectRoot = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [{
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
