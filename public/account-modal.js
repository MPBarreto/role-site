const ACCOUNT_ROUTES = new Set(['/signin', '/login', '/signup', '/cadastro', '/verify-email', '/mfa', '/password-reset']);
const ACCOUNT_CONTEXTS = new Set(['home', 'event']);

export function buildAccountModalUrl(path, context, origin = 'https://matchie.events') {
  if (!ACCOUNT_CONTEXTS.has(context)) return null;
  let base;
  try { base = new URL(origin); } catch { return null; }
  let next;
  try { next = new URL(typeof path === 'string' ? path : '/signin', base); } catch { next = new URL('/signin', base); }
  if (next.origin !== base.origin || !ACCOUNT_ROUTES.has(next.pathname)) next = new URL('/signin', base);
  next.searchParams.set('modal', context);
  return `${next.pathname}${next.search}${next.hash}`;
}

function ensureStylesheet() {
  if (document.querySelector('link[data-matchie-account-modal-styles]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/account-modal.css';
  link.dataset.matchieAccountModalStyles = '';
  document.head.append(link);
}

function createAccountModal(context) {
  if (!ACCOUNT_CONTEXTS.has(context)) return null;
  ensureStylesheet();

  const dialog = document.createElement('dialog');
  dialog.className = 'matchie-account-modal';
  dialog.setAttribute('aria-labelledby', 'matchie-account-modal-title');
  dialog.innerHTML = `<div class="matchie-account-modal-panel"><div class="matchie-account-modal-toolbar"><h2 id="matchie-account-modal-title">Acesse sua conta Matchie</h2><button type="button" data-close-matchie-account aria-label="Fechar janela de acesso">×</button></div><iframe title="Entrar ou criar uma conta Matchie"></iframe></div>`;
  document.body.append(dialog);

  const frame = dialog.querySelector('iframe');
  let authenticated = false;
  let lastTrigger = null;
  let initialized = false;

  function notifyAuthenticated() {
    authenticated = true;
    close();
    document.dispatchEvent(new CustomEvent('matchie:account-authenticated', { detail: { context } }));
  }

  function open(path = '/signin', trigger = document.activeElement) {
    if (authenticated) {
      notifyAuthenticated();
      return;
    }
    lastTrigger = trigger;
    if (!initialized) {
      frame.src = buildAccountModalUrl(path, context, window.location.origin);
      initialized = true;
    }
    if (!dialog.open) dialog.showModal();
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-open-account-modal]');
    if (!trigger) return;
    event.preventDefault();
    open(trigger.dataset.accountPath || trigger.getAttribute('href') || '/signin', trigger);
  });

  dialog.querySelector('[data-close-matchie-account]')?.addEventListener('click', close);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  dialog.addEventListener('close', () => lastTrigger?.focus?.());

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin || event.source !== frame.contentWindow
        || event.data?.type !== 'matchie-account-authenticated') return;
    notifyAuthenticated();
  });

  return {
    open,
    close,
    isAuthenticated: () => authenticated,
  };
}

const accountContext = typeof document === 'undefined' ? '' : document.body.dataset.accountModalContext;
const accountModal = createAccountModal(accountContext);
if (accountModal && typeof window !== 'undefined') window.matchieAccountModal = accountModal;
