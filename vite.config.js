import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import eventQuoteHandler from './api/event-quote.js';
import eventCheckoutHandler from './api/event-checkout.js';
import completeSavedProfileHandler from './api/complete-saved-profile.js';
import eventShareHandler from './api/event-share.js';
import eventsHandler from './api/events.js';
import publicCheckoutConfigHandler from './api/public-checkout-config.js';
import { getPublicSupabaseConfig } from './api/supabase-public-config.js';
import { defineConfig, loadEnv } from 'vite';

const projectRoot = dirname(fileURLToPath(import.meta.url));

const LOCAL_DEV_CONNECT_SOURCES = "ws://localhost:3000 ws://127.0.0.1:3000";
const ACCOUNT_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  `connect-src 'self' ${LOCAL_DEV_CONNECT_SOURCES} https://*.supabase.co wss://*.supabase.co`,
  "frame-src 'none'",
  "worker-src 'self' blob:",
].join('; ');
const CHECKOUT_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self' https://hooks.stripe.com https://*.stripe.com",
  "img-src 'self' data: blob: https://*.stripe.com https://link.com https://*.link.com",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' https://js.stripe.com https://*.js.stripe.com",
  `connect-src 'self' ${LOCAL_DEV_CONNECT_SOURCES} https://*.supabase.co wss://*.supabase.co https://api.stripe.com https://link.com https://*.link.com`,
  "frame-src 'self' https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://link.com https://*.link.com",
  "worker-src 'self' blob:",
].join('; ');

function matchLocalApi(pathname, query) {
  if (pathname === '/api/events') return eventsHandler;
  if (pathname === '/api/event-share') return eventShareHandler;
  if (pathname === '/api/event-quote') return eventQuoteHandler;
  if (pathname === '/api/event-checkout') return eventCheckoutHandler;
  if (pathname === '/api/complete-saved-profile') return completeSavedProfileHandler;
  if (pathname === '/api/public-checkout-config') return publicCheckoutConfigHandler;
  if (pathname === '/events' || pathname === '/events/') {
    query.directory = '1';
    return eventShareHandler;
  }
  const eventPath = pathname.match(/^\/events\/([a-f\d]{16})\/[^/]+\/?$/i);
  if (eventPath) {
    query.shareCode = decodeURIComponent(eventPath[1]).toLowerCase();
    return eventShareHandler;
  }
  return null;
}

function matchLocalPage(pathname) {
  if (pathname === '/account.html') return '/account.html';
  if (pathname === '/checkout.html') return '/checkout.html';
  if (['/signin', '/login', '/signup', '/cadastro', '/verify-email', '/mfa', '/password-reset'].includes(pathname)) {
    return '/account.html';
  }
  if (pathname === '/checkout' || pathname === '/checkout/return' || pathname === '/tickets') return '/checkout.html';
  return null;
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size <= 16_384) chunks.push(chunk);
  }
  if (!size || size > 16_384) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

function localApiPlugin(env) {
  return {
    name: 'matchie-local-api',
    configureServer(server) {
      const { supabaseUrl, publishableKey } = getPublicSupabaseConfig(env);
      if (!process.env.SUPABASE_URL && supabaseUrl) process.env.SUPABASE_URL = supabaseUrl;
      if (!process.env.SUPABASE_PUBLISHABLE_KEY && publishableKey) {
        process.env.SUPABASE_PUBLISHABLE_KEY = publishableKey;
      }
      const stripePublishableKey = env.STRIPE_PUBLISHABLE_KEY
        || env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY
        || env.VITE_STRIPE_PUBLISHABLE_KEY;
      if (!process.env.STRIPE_PUBLISHABLE_KEY && stripePublishableKey) {
        process.env.STRIPE_PUBLISHABLE_KEY = stripePublishableKey;
      }
      for (const [target, source] of [
        ['IOS_APP_STORE_URL', 'EXPO_PUBLIC_IOS_APP_STORE_URL'],
        ['ANDROID_PLAY_STORE_URL', 'EXPO_PUBLIC_ANDROID_PLAY_STORE_URL'],
      ]) {
        if (!process.env[target] && env[source]) process.env[target] = env[source];
      }
      if (!process.env.IOS_APP_STORE_URL && env.VITE_APP_STORE_URL) process.env.IOS_APP_STORE_URL = env.VITE_APP_STORE_URL;
      if (!process.env.ANDROID_PLAY_STORE_URL && env.VITE_GOOGLE_PLAY_URL) process.env.ANDROID_PLAY_STORE_URL = env.VITE_GOOGLE_PLAY_URL;

      server.middlewares.use(async (request, response, next) => {
        let url;
        try {
          url = new URL(request.url || '/', 'http://localhost');
        } catch {
          return next();
        }
        if (url.pathname === '/complete-profile') {
          const destination = new URL('/signin', 'http://localhost');
          destination.searchParams.set('flow', 'profile');
          if (url.searchParams.get('modal') === 'checkout') destination.searchParams.set('modal', 'checkout');
          response.statusCode = 307;
          response.setHeader('Location', `${destination.pathname}${destination.search}`);
          response.end();
          return;
        }
        const query = Object.fromEntries(url.searchParams.entries());
        const handler = matchLocalApi(url.pathname, query);
        if (!handler) {
          const localPage = matchLocalPage(url.pathname);
          if (!localPage) return next();
          if (['/signin', '/login', '/signup', '/cadastro', '/verify-email', '/mfa', '/password-reset', '/account.html'].includes(url.pathname)) {
            response.setHeader('Content-Security-Policy', ACCOUNT_CSP);
          } else if (['/checkout', '/checkout/return', '/tickets', '/checkout.html'].includes(url.pathname)) {
            response.setHeader('Content-Security-Policy', CHECKOUT_CSP);
          }
          request.url = `${localPage}${url.search}`;
          return next();
        }

        request.query = query;
        if (request.method === 'POST' && ['/api/event-quote', '/api/event-checkout'].includes(url.pathname)) {
          request.body = await readJsonBody(request);
        }
        response.status = (status) => {
          response.statusCode = status;
          return response;
        };
        response.json = (body) => {
          if (!response.hasHeader('Content-Type')) response.setHeader('Content-Type', 'application/json; charset=utf-8');
          response.end(JSON.stringify(body));
          return response;
        };
        response.send = (body) => {
          if (!response.hasHeader('Content-Type')) response.setHeader('Content-Type', 'text/html; charset=utf-8');
          response.end(body);
          return response;
        };

        try {
          await handler(request, response);
        } catch (error) {
          server.config.logger.error(`[local api] ${error instanceof Error ? error.message : 'request failed'}`);
          if (!response.headersSent) response.status(500).json({ error: 'local_api_unavailable' });
        }
      });
    }
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [localApiPlugin(loadEnv(mode, projectRoot, ''))],
  build: {
    rolldownOptions: {
      input: {
        home: resolve(projectRoot, 'index.html'),
        account: resolve(projectRoot, 'account.html'),
        checkout: resolve(projectRoot, 'checkout.html'),
        terms: resolve(projectRoot, 'terms.html'),
        privacy: resolve(projectRoot, 'privacy.html'),
        accountDeletion: resolve(projectRoot, 'account-deletion.html'),
        childSafety: resolve(projectRoot, 'child-safety.html'),
        refunds: resolve(projectRoot, 'reembolsos.html'),
        producers: resolve(projectRoot, 'produtores.html'),
        tutorial: resolve(projectRoot, 'tutorial.html'),
        investmentPitch: resolve(projectRoot, 'pitch/investment/index.html')
      }
    }
  }
}));
