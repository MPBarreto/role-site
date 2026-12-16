export function buildResumeItems(rows) {
  const items = rows.map((row) => ({
    ticketTypeId: row.ticketTypeId,
    quantity: row.quantity,
  }));
  const unique = new Set();
  const total = items.reduce((sum, item) => {
    if (!/^[0-9a-f-]{36}$/i.test(item.ticketTypeId) || unique.has(item.ticketTypeId)
        || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10) return 11;
    unique.add(item.ticketTypeId);
    return sum + item.quantity;
  }, 0);
  return total > 0 && total <= 10 ? items : [];
}

export function buildResumedCheckoutUrl(rows) {
  const items = buildResumeItems(rows);
  return items.length ? '/checkout' : null;
}

export function buildCheckoutContinuationUrl(rows, authenticationPending) {
  return authenticationPending ? buildResumedCheckoutUrl(rows) : null;
}

export function persistPendingCheckout(eventId, rows, eventPath, storage = globalThis.localStorage) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(eventId)) return false;
  const items = buildResumeItems(rows);
  if (!items.length) return false;
  const returnPath = typeof eventPath === 'string' && /^\/events\/[0-9a-f]{16}\/[a-z0-9-]+$/i.test(eventPath)
    ? eventPath
    : '/events';
  try {
    storage.setItem('matchie.checkout-cart.v1', JSON.stringify({ eventId, items, returnPath }));
    return true;
  } catch {
    return false;
  }
}

export function isUsableQuote(quote, eventId, selection, expectedCurrency) {
  if (!quote || quote.event_id !== eventId || quote.is_advisory !== true
      || !['BRL', 'USD', 'EUR'].includes(quote.currency)
      || expectedCurrency && quote.currency !== expectedCurrency || !Array.isArray(quote.items)
      || quote.items.length !== selection.length) return false;
  const expected = new Map(selection.map((item) => [item.ticketTypeId, item.quantity]));
  let subtotal = 0;
  for (const item of quote.items) {
    const quantity = expected.get(item.ticket_type_id);
    if (quantity === undefined || quantity !== item.quantity
        || !Number.isSafeInteger(item.unit_price_minor) || item.unit_price_minor < 0
        || !Number.isSafeInteger(item.line_total_minor)
        || item.line_total_minor !== item.unit_price_minor * quantity) return false;
    subtotal += item.line_total_minor;
    expected.delete(item.ticket_type_id);
  }
  return expected.size === 0
    && Number.isSafeInteger(quote.subtotal_minor) && quote.subtotal_minor === subtotal
    && Number.isSafeInteger(quote.role_fee_minor) && quote.role_fee_minor >= 0
    && Number.isSafeInteger(quote.discount_minor) && quote.discount_minor >= 0
    && Number.isSafeInteger(quote.total_minor)
    && quote.total_minor === quote.subtotal_minor + quote.role_fee_minor - quote.discount_minor;
}

export function getNextTicketQuantity(quantity, direction, multiple, maxPerCheckout, totalQuantity) {
  const step = Number.isSafeInteger(multiple) && multiple > 0 ? multiple : 1;
  if (direction < 0) return Math.max(0, quantity - step);
  if (quantity + step > maxPerCheckout || totalQuantity + step > 10) return quantity;
  return quantity + step;
}

function initTicketCheckout(root, accountModal) {
  const eventId = root.dataset.eventId || '';
  const currency = root.dataset.currency || 'BRL';
  const options = [...root.querySelectorAll('[data-ticket-option]')];
  const checkoutLink = root.querySelector('[data-ticket-checkout-link]');
  if (!eventId || !options.length || !checkoutLink) return;

  const subtotalNode = root.querySelector('[data-ticket-subtotal]');
  const feeNode = root.querySelector('[data-ticket-fee]');
  const totalNode = root.querySelector('[data-ticket-total]');
  const statusNode = root.querySelector('[data-ticket-status]');
  const counts = new Map(options.map((option) => [option.dataset.ticketId, 0]));
  let quoteVersion = 0;
  let quoteController;
  let activeQuote = false;
  let quoteTimer;
  let accountAuthenticated = Boolean(accountModal?.isAuthenticated?.());
  let pendingCheckoutNavigation = false;

  const selection = () => [...counts.entries()]
    .filter(([, quantity]) => quantity > 0)
    .map(([ticketTypeId, quantity]) => ({ ticketTypeId, quantity }));

  const money = (minor) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(minor / 100);

  function renderCounts() {
    const totalQuantity = [...counts.values()].reduce((sum, value) => sum + value, 0);
    for (const option of options) {
      const id = option.dataset.ticketId;
      const quantity = counts.get(id) || 0;
      const multiple = Math.max(1, Math.floor(Number(option.dataset.purchaseMultiple) || 1));
      const max = Math.max(1, Math.min(10, Number(option.dataset.maxPerCheckout) || 10));
      option.querySelector('[data-quantity]').textContent = String(quantity);
      option.querySelector('[data-quantity-minus]').disabled = quantity === 0;
      option.querySelector('[data-quantity-plus]').disabled = ['sold_out', 'reserved'].includes(option.dataset.ticketState)
        || getNextTicketQuantity(quantity, 1, multiple, max, totalQuantity) === quantity;
    }
  }

  function setUnavailable(message) {
    activeQuote = false;
    checkoutLink.setAttribute('aria-disabled', 'true');
    if (subtotalNode) subtotalNode.textContent = '—';
    if (feeNode) feeNode.textContent = '—';
    if (totalNode) totalNode.textContent = '—';
    statusNode.textContent = message;
  }

  async function loadQuote(version, selected) {
    const controller = new AbortController();
    quoteController = controller;
    try {
      const response = await fetch('/api/event-quote', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, items: selected }),
        signal: controller.signal,
      });
      const quote = await response.json();
      if (version !== quoteVersion) return;
      if (!response.ok || !isUsableQuote(quote, eventId, selected, currency)) {
        const changed = response.status === 409;
        setUnavailable(changed
          ? 'A disponibilidade ou o prazo de venda mudou. Atualize a página para conferir.'
          : 'Não foi possível calcular o total agora. Tente novamente.');
        return;
      }
      if (subtotalNode) subtotalNode.textContent = money(quote.subtotal_minor);
      if (feeNode) feeNode.textContent = money(quote.role_fee_minor);
      if (totalNode) totalNode.textContent = money(quote.total_minor);
      const checkoutPath = buildResumedCheckoutUrl(selected);
      if (!checkoutPath) {
        setUnavailable('Não foi possível preparar esta seleção. Atualize a página e tente novamente.');
        return;
      }
      checkoutLink.href = checkoutPath;
      checkoutLink.setAttribute('aria-disabled', 'false');
      activeQuote = true;
      statusNode.textContent = accountAuthenticated
        ? 'Total atualizado. Sua conta está conectada; continue para revisar a compra.'
        : 'Total atualizado. Entre ou crie sua conta para seguir com a compra.';
    } catch (error) {
      if (error?.name === 'AbortError' || version !== quoteVersion) return;
      setUnavailable('Não foi possível calcular o total agora. Tente novamente.');
    }
  }

  function updateSelection() {
    renderCounts();
    const selected = selection();
    const version = ++quoteVersion;
    quoteController?.abort();
    clearTimeout(quoteTimer);
    if (!selected.length) {
      setUnavailable('Escolha ao menos um ingresso para calcular o total.');
      return;
    }
    activeQuote = false;
    checkoutLink.setAttribute('aria-disabled', 'true');
    if (subtotalNode) subtotalNode.textContent = 'Calculando…';
    if (feeNode) feeNode.textContent = 'Calculando…';
    if (totalNode) totalNode.textContent = 'Calculando…';
    statusNode.textContent = 'Atualizando o total…';
    quoteTimer = setTimeout(() => { void loadQuote(version, selected); }, 160);
  }

  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-quantity-plus], [data-quantity-minus]');
    if (!button || button.disabled) return;
    const option = button.closest('[data-ticket-option]');
    const id = option?.dataset.ticketId;
    if (!id) return;
    const direction = button.hasAttribute('data-quantity-plus') ? 1 : -1;
    const multiple = Math.max(1, Math.floor(Number(option.dataset.purchaseMultiple) || 1));
    const max = Math.max(1, Math.min(10, Number(option.dataset.maxPerCheckout) || 10));
    const totalQuantity = [...counts.values()].reduce((sum, value) => sum + value, 0);
    counts.set(id, getNextTicketQuantity(counts.get(id) || 0, direction, multiple, max, totalQuantity));
    updateSelection();
  });

  document.addEventListener('matchie:account-authenticated', (event) => {
    if (event.detail?.context !== 'event') return;
    accountAuthenticated = true;
    if (pendingCheckoutNavigation) {
      pendingCheckoutNavigation = false;
      const checkoutPath = buildCheckoutContinuationUrl(selection(), true);
      if (!checkoutPath || !persistPendingCheckout(eventId, selection(), window.location.pathname)) {
        statusNode.textContent = 'Não foi possível guardar sua seleção. Atualize a página e tente novamente.';
        return;
      }
      window.location.assign(checkoutPath);
      return;
    }
    const status = selection().length
      ? 'Conta Matchie conectada. Sua seleção continua salva nesta página.'
      : 'Conta Matchie conectada. Escolha seus ingressos para continuar.';
    statusNode.textContent = status;
    const accountLink = document.querySelector('[data-open-account-modal]');
    if (accountLink) {
      accountLink.href = '#tickets';
      accountLink.removeAttribute('data-open-account-modal');
      accountLink.innerHTML = 'Conta conectada <span aria-hidden="true">✓</span>';
    }
  });

  checkoutLink.addEventListener('click', (event) => {
    if (!selection().length || !activeQuote) {
      event.preventDefault();
      statusNode.textContent = selection().length
        ? 'Aguarde a atualização do total para continuar.'
        : 'Escolha ao menos um ingresso para continuar.';
      return;
    }
    if (!persistPendingCheckout(eventId, selection(), window.location.pathname)) {
      event.preventDefault();
      statusNode.textContent = 'Não foi possível guardar sua seleção neste navegador. Ative o armazenamento e tente novamente.';
      return;
    }
    if (!accountAuthenticated) {
      event.preventDefault();
      statusNode.textContent = 'Entre ou crie sua conta Matchie para continuar com esta seleção.';
      pendingCheckoutNavigation = true;
      if (accountModal) accountModal.open('/signin', checkoutLink);
      else window.location.assign('/signin');
    }
  });

  updateSelection();
}

if (typeof document !== 'undefined') {
  const accountModal = window.matchieAccountModal;
  const root = document.querySelector('[data-ticket-checkout]');
  if (root) initTicketCheckout(root, accountModal);
}
