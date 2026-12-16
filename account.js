import { createClient } from '@supabase/supabase-js';
import {
  isStrongPassword,
  isUuid,
  isValidIdentityDocument,
  meetsMinimumAge18,
  normalizeIdentityDocument,
  isMfaRequiredForSession,
} from './account-utils.js';
import { normalizeOptionalPhone } from './phone-utils.js';

const root = document.querySelector('#account-root');
const SIGNUP_DRAFT_KEY = 'matchie.signup-draft.v1';
const OTP_STATE_KEY = 'matchie.pending-email.v1';
const CHECKOUT_CART_KEY = 'matchie.checkout-cart.v1';
const CHECKOUT_RETURN_KEY = 'matchie.checkout-return-order.v1';
const ACCOUNT_RETURN_KEY = 'matchie.account-return.v1';
const EXISTING_ACCOUNT_EMAIL_KEY = 'matchie.existing-account-email.v1';
const AUTH_EMAIL_DRAFT_KEY = 'matchie.auth-email-draft.v1';
let supabase;
let pendingIdentityDocument = null;
let config;
let activeAccountEmail = '';

function accountModalContext() {
  const context = new URLSearchParams(location.search).get('modal');
  return ['checkout', 'event', 'home'].includes(context) ? context : '';
}

function isEmbeddedAccountModal() {
  return window.parent !== window && Boolean(accountModalContext());
}

if (isEmbeddedAccountModal()) document.body.classList.add('account-modal');

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function getSignupDraft() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(SIGNUP_DRAFT_KEY) || 'null');
    if (!draft || typeof draft !== 'object' || !isUuid(draft.createdFor)) return null;
    return draft;
  } catch { return null; }
}

function getOtpState() {
  try {
    const state = JSON.parse(sessionStorage.getItem(OTP_STATE_KEY) || 'null');
    if (!state || typeof state.email !== 'string' || !['signup', 'email'].includes(state.type)) return null;
    return state;
  } catch { return null; }
}

function saveAuthEmailDraft(email) {
  if (typeof email !== 'string' || !email.trim()) return;
  try { sessionStorage.setItem(AUTH_EMAIL_DRAFT_KEY, email.trim()); } catch { /* storage may be disabled */ }
}

function getAuthEmailDraft() {
  try { return sessionStorage.getItem(AUTH_EMAIL_DRAFT_KEY) || ''; } catch { return ''; }
}

function saveOtpState(email, type) {
  sessionStorage.setItem(OTP_STATE_KEY, JSON.stringify({ email: email.trim(), type }));
}

function saveSignupDraft(draft) {
  // The identity document number and password are deliberately kept in memory only.
  sessionStorage.setItem(SIGNUP_DRAFT_KEY, JSON.stringify({ ...draft, createdFor: crypto.randomUUID() }));
}

function clearSignupDraft() {
  pendingIdentityDocument = null;
  sessionStorage.removeItem(SIGNUP_DRAFT_KEY);
}

function signInError(error) {
  const code = String(error?.code || '').toLowerCase();
  const message = String(error?.message || '').toLowerCase();
  if (code === 'email_not_confirmed' || /email (address )?not confirmed/.test(message)) return 'Confirme seu e-mail para entrar. Enviamos um novo código.';
  if (/invalid login credentials/.test(message)) return 'E-mail ou senha incorretos.';
  if (/rate limit|too many requests/.test(message)) return 'Muitas tentativas. Aguarde um pouco e tente novamente.';
  if (code === 'weak_password' || /password.*too short|weak password/.test(message)) return 'Use uma senha com pelo menos 10 caracteres, incluindo letras e números.';
  if (/minimum_age_18_required/.test(message)) return 'Para comprar ingressos, você precisa ter 18 anos ou mais.';
  if (/identity_document_unavailable/.test(message)) return 'Este documento já está associado a outra conta Matchie.';
  if (/identity_document_required/.test(message)) return 'Informe seu CPF ou passaporte para concluir o perfil.';
  if (/identity_document_invalid/.test(message)) return 'Confira o CPF ou passaporte informado.';
  if (/identity_document_locked/.test(message)) return 'Não é possível alterar o documento enquanto houver ingressos válidos vinculados à conta.';
  if (/terms_acceptance_required/.test(message)) return 'É necessário aceitar os termos para continuar.';
  if (/birth_date_immutable/.test(message)) return 'A data de nascimento cadastrada não pode ser alterada.';
  if (/identity_document_rate_limited/.test(message)) return 'Muitas tentativas de validação do documento. Aguarde e tente novamente.';
  return 'Não foi possível concluir agora. Confira os dados e tente novamente.';
}

function accountModeSwitcher(mode) {
  if (!['signin', 'signup'].includes(mode)) return '';
  const signinState = mode === 'signin' ? ' aria-current="page"' : '';
  const signupState = mode === 'signup' ? ' aria-current="page"' : '';
  return `<nav class="account-auth-switch" aria-label="Acesso à conta"><a href="/signin" data-account-route data-auth-switch${signinState}>Entrar</a><a href="/signup" data-account-route data-auth-switch${signupState}>Criar conta</a></nav>`;
}

function accountCard({ eyebrow = 'CONTA MATCHIE', title, subtitle, form, footer = '', authMode = '' }) {
  root.innerHTML = `<section class="account-story"><p class="eyebrow">EVENTOS QUE VIRAM CONEXÕES</p><h1>Seu rolê<br><span>começa aqui.</span></h1><p>Entre para garantir seu ingresso e combinar a noite com quem também vai.</p><div class="account-benefit"><span>Compra segura pelo navegador</span><span>Ingressos na sua conta Matchie</span></div></section><section class="account-card"><div class="account-form">${accountModeSwitcher(authMode)}<p class="eyebrow">${esc(eyebrow)}</p><h2>${esc(title)}</h2><p class="account-subtitle">${esc(subtitle)}</p>${form}${footer}</div></section>`;
}

function errorMarkup(message) {
  return message ? `<p class="account-error" role="alert">${esc(message)}</p>` : '';
}

function successMarkup(message) {
  return message ? `<p class="account-success" role="status">${esc(message)}</p>` : '';
}

function navigate(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return;
  const next = new URL(path, location.origin);
  const accountRoutes = new Set(['/signin', '/login', '/signup', '/cadastro', '/verify-email', '/mfa', '/password-reset']);
  if (!accountRoutes.has(next.pathname)) {
    window.location.assign(`${next.pathname}${next.search}${next.hash}`);
    return;
  }
  const modalContext = accountModalContext();
  if (modalContext) next.searchParams.set('modal', modalContext);
  history.pushState({}, '', `${next.pathname}${next.search}${next.hash}`);
  void renderRoute();
}

function eventHandler(event) {
  const link = event.target.closest('[data-account-route]');
  if (!link) return;
  event.preventDefault();
  if (link.hasAttribute('data-auth-switch')) {
    const email = root.querySelector('#signin-email, #signup-email')?.value;
    saveAuthEmailDraft(email);
  }
  navigate(link.getAttribute('href'));
}

root.addEventListener('click', eventHandler);

async function loadPublicConfig() {
  const response = await fetch('/api/public-checkout-config', { credentials: 'same-origin', cache: 'no-store' });
  const body = await response.json();
  if (!response.ok || !body.supabaseUrl || !body.publishableKey) throw new Error('auth_service_unavailable');
  return body;
}

async function sendEmailCode(email, type = 'email') {
  if (type === 'signup') {
    const { error } = await supabase.auth.resend({ type: 'signup', email: email.trim() });
    if (error) throw error;
    return;
  }
  const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: false } });
  if (error && !/user not found|not found/i.test(error.message || '')) throw error;
}

async function continueAfterAuth() {
  const { data: sessionData } = await supabase.auth.getSession();
  const user = sessionData.session?.user;
  if (!user) { navigate('/signin'); return; }
  activeAccountEmail = user.email || '';
  if (!user.email_confirmed_at) {
    const email = user.email || '';
    if (email) {
      await sendEmailCode(email, 'signup');
      saveOtpState(email, 'signup');
      navigate('/verify-email');
      return;
    }
  }
  const hasPendingCheckout = Boolean(localStorage.getItem(CHECKOUT_CART_KEY) || localStorage.getItem(CHECKOUT_RETURN_KEY));
  if (hasPendingCheckout) {
    const { data: assurance, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error || !assurance || await currentSessionRequiresMfa(assurance)) { navigate('/mfa'); return; }
    if (isEmbeddedAccountModal()) {
      window.parent.postMessage({ type: 'matchie-account-authenticated' }, location.origin);
      return;
    }
    const pendingOrderId = localStorage.getItem(CHECKOUT_RETURN_KEY) || '';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(pendingOrderId)) {
      localStorage.removeItem(CHECKOUT_RETURN_KEY);
      navigate(`/checkout/return?order_id=${encodeURIComponent(pendingOrderId)}`);
      return;
    }
    localStorage.removeItem(ACCOUNT_RETURN_KEY);
    navigate('/checkout');
    return;
  }
  if (isEmbeddedAccountModal()) {
    window.parent.postMessage({ type: 'matchie-account-authenticated' }, location.origin);
    return;
  }
  const returnPath = localStorage.getItem(ACCOUNT_RETURN_KEY);
  localStorage.removeItem(ACCOUNT_RETURN_KEY);
  navigate(['/tickets', '/checkout'].includes(returnPath) ? returnPath : '/events');
}

async function currentSessionRequiresMfa(assurance) {
  if (assurance?.currentLevel === 'aal2') return false;
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error || !data) return true;
  return isMfaRequiredForSession(assurance, data.all || []);
}

function renderSignin(message = '', success = '', emailValue = '') {
  const params = new URLSearchParams(location.search);
  let existingAccountEmail = '';
  if (params.get('account_exists') === '1') {
    try { existingAccountEmail = sessionStorage.getItem(EXISTING_ACCOUNT_EMAIL_KEY) || ''; } catch { /* storage may be disabled */ }
  }
  const existingAccountNotice = params.get('account_exists') === '1'
    ? '<p class="account-note">Este e-mail pode já estar associado a uma conta. Entre com sua senha ou solicite um código por e-mail.</p>'
    : '';
  const emailDraft = existingAccountEmail || emailValue || getAuthEmailDraft();
  const form = `<form id="signin-form" novalidate><div class="account-fields">
    <div class="account-field wide"><label for="signin-email">E-mail</label><input id="signin-email" name="email" type="email" autocomplete="username" inputmode="email" maxlength="254" value="${esc(emailDraft)}" required></div>
    <div class="account-field wide"><label for="signin-password">Senha</label><input id="signin-password" name="password" type="password" autocomplete="current-password" required></div>
  </div>${existingAccountNotice}${errorMarkup(message)}${successMarkup(success)}
  <button class="account-button" type="submit" data-submit>Entrar e continuar</button>
  <button class="account-secondary" type="button" id="signin-code">Entrar com código por e-mail</button>
  <div class="account-links"><a class="account-text-link" href="/password-reset" data-account-route>Esqueci minha senha</a></div>
  </form>`;
  accountCard({ title: 'Entre na sua conta', subtitle: 'Use a conta Matchie onde seus ingressos ficam guardados.', form, authMode: 'signin' });
  const formNode = root.querySelector('#signin-form');
  formNode.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = formNode.elements.email.value.trim();
    const password = formNode.elements.password.value;
    const button = formNode.querySelector('[data-submit]');
    if (!email || !password) { renderSignin('Informe seu e-mail e senha.', '', email); return; }
    button.disabled = true;
    button.textContent = 'Entrando…';
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        if (String(error.code).toLowerCase() === 'email_not_confirmed' || /email (address )?not confirmed/i.test(error.message || '')) {
          await sendEmailCode(email, 'signup');
          saveOtpState(email, 'signup');
          navigate('/verify-email');
          return;
        }
        renderSignin(signInError(error), '', email);
        return;
      }
      try { sessionStorage.removeItem(EXISTING_ACCOUNT_EMAIL_KEY); } catch { /* storage may be disabled */ }
      try { sessionStorage.removeItem(AUTH_EMAIL_DRAFT_KEY); } catch { /* storage may be disabled */ }
      await continueAfterAuth();
    } catch (error) {
      renderSignin(signInError(error), '', email);
    }
  });
  root.querySelector('#signin-code').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    const email = formNode.elements.email.value.trim();
    if (!email) { renderSignin('Informe seu e-mail para receber um código.', '', email); return; }
    button.disabled = true;
    try {
      await sendEmailCode(email, 'email');
      saveOtpState(email, 'email');
      navigate('/verify-email');
    } catch (error) {
      renderSignin(signInError(error), '', email);
    }
  });
}

function dateMaxForAdult() {
  const now = new Date();
  return `${String(now.getUTCFullYear() - 18).padStart(4, '0')}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
}

function renderSignup(message = '', values = {}) {
  const value = (name, fallback = '') => esc(typeof values[name] === 'string' ? values[name] : fallback);
  const emailDraft = value('email', getAuthEmailDraft());
  const documentType = values.documentType === 'passport' ? 'passport' : 'cpf';
  const form = `<form id="signup-form" novalidate><div class="account-fields">
    <div class="account-field"><label for="signup-first">Nome</label><input id="signup-first" name="firstName" autocomplete="given-name" maxlength="80" value="${value('firstName')}" required></div>
    <div class="account-field"><label for="signup-last">Sobrenome</label><input id="signup-last" name="lastName" autocomplete="family-name" maxlength="100" value="${value('lastName')}" required></div>
    <div class="account-field"><label for="signup-email">E-mail</label><input id="signup-email" name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" value="${esc(emailDraft)}" required></div>
    <div class="account-field"><label for="signup-birth">Data de nascimento</label><input id="signup-birth" name="birthDate" type="date" max="${dateMaxForAdult()}" autocomplete="bday" value="${value('birthDate')}" required></div>
    <div class="account-field"><label for="signup-document-type">Documento</label><select id="signup-document-type" name="documentType"><option value="cpf"${documentType === 'cpf' ? ' selected' : ''}>CPF</option><option value="passport"${documentType === 'passport' ? ' selected' : ''}>Passaporte</option></select></div>
    <div class="account-field"><label for="signup-document">Número do documento</label><input id="signup-document" name="documentNumber" autocomplete="off" maxlength="40" value="${value('documentNumber')}" required></div>
    <div class="account-field"><label for="signup-password">Senha</label><input id="signup-password" name="password" type="password" autocomplete="new-password" minlength="10" required></div>
    <div class="account-field wide"><label class="account-checkbox"><input name="acceptedTerms" type="checkbox"${values.acceptedTerms === 'on' ? ' checked' : ''} required><span>Li e aceito os <a href="/terms" target="_blank" rel="noopener noreferrer">Termos de Uso</a> e a <a href="/privacy" target="_blank" rel="noopener noreferrer">Política de Privacidade</a>.</span></label></div>
  </div>${errorMarkup(message)}<button class="account-button" type="submit" data-submit>Criar conta e continuar</button></form>`;
  accountCard({ eyebrow: 'CRIE SUA CONTA', title: 'Vamos começar?', subtitle: 'Seus dados serão usados para criar seu perfil Matchie e emitir ingressos no seu nome.', form, authMode: 'signup' });
  const formNode = root.querySelector('#signup-form');
  formNode.elements.documentType.addEventListener('change', () => {
    formNode.elements.documentNumber.value = '';
    formNode.elements.documentNumber.inputMode = formNode.elements.documentType.value === 'cpf' ? 'numeric' : 'text';
    formNode.elements.documentNumber.placeholder = formNode.elements.documentType.value === 'cpf' ? '000.000.000-00' : 'Número do passaporte';
  });
  formNode.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(formNode).entries());
    const email = String(values.email || '').trim();
    const firstName = String(values.firstName || '').trim();
    const lastName = String(values.lastName || '').trim();
    const phone = null;
    const documentType = String(values.documentType || '');
    const documentNumber = normalizeIdentityDocument(values.documentNumber, documentType);
    if (!firstName || !lastName || !email || !values.birthDate) { renderSignup('Preencha os campos obrigatórios.', values); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { renderSignup('Informe um e-mail válido.', values); return; }
    if (!meetsMinimumAge18(String(values.birthDate))) { renderSignup('Para criar uma conta e comprar ingressos, você precisa ter 18 anos ou mais.', values); return; }
    if (!isStrongPassword(String(values.password || ''))) { renderSignup('Use uma senha com pelo menos 10 caracteres, incluindo letras e números.', values); return; }
    if (!isValidIdentityDocument(documentNumber, documentType)) { renderSignup(documentType === 'cpf' ? 'Confira o CPF informado.' : 'Confira o número do passaporte.', values); return; }
    if (values.acceptedTerms !== 'on') { renderSignup('É necessário aceitar os termos para criar uma conta.', values); return; }

    const draft = {
      firstName, lastName, birthDate: String(values.birthDate), email,
      phone, acceptedTerms: true,
    };
    pendingIdentityDocument = { type: documentType, number: documentNumber };
    saveSignupDraft(draft);
    const button = formNode.querySelector('[data-submit]');
    button.disabled = true;
    button.textContent = 'Criando sua conta…';
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password: String(values.password),
        options: { data: { first_name: firstName, last_name: lastName } },
      });
      const duplicate = error && (['email_exists', 'user_already_exists'].includes(String(error.code || '').toLowerCase())
        || /^user already registered\.?$/i.test(String(error.message || '').trim()));
      const hiddenDuplicate = !error && data.user?.identities?.length === 0;
      if (duplicate || hiddenDuplicate) {
        clearSignupDraft();
        pendingIdentityDocument = null;
        try { sessionStorage.setItem(EXISTING_ACCOUNT_EMAIL_KEY, email); } catch { /* storage may be disabled */ }
        navigate('/signin?account_exists=1');
        return;
      }
      if (error) throw error;
      saveOtpState(email, 'signup');
      if (data.session && data.user?.email_confirmed_at) {
        await submitMemberProfile(draft, pendingIdentityDocument);
        clearSignupDraft();
        await continueAfterAuth();
        return;
      }
      navigate('/verify-email');
    } catch (error) {
      clearSignupDraft();
      renderSignup(signInError(error), values);
    }
  });
}

function renderVerifyEmail(message = '', resent = '') {
  const state = getOtpState();
  if (!state) { renderSignin('Solicite um novo código para continuar.'); return; }
  const form = `<form id="otp-form" novalidate><div class="account-fields">
    <div class="account-field wide"><label for="otp-email">E-mail</label><input id="otp-email" name="email" type="email" autocomplete="email" maxlength="254" value="${esc(state.email)}" readonly required></div>
    <div class="account-field wide"><label for="otp-code">Código de 8 dígitos</label><input id="otp-code" class="account-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" pattern="[0-9]{8}" required></div>
  </div><p class="account-note">Se este endereço puder receber um código, você receberá uma mensagem. Confira também a pasta de spam.</p>${errorMarkup(message)}${successMarkup(resent)}<button class="account-button" type="submit" data-submit>Confirmar e continuar</button><div class="account-links"><button class="account-text-link" type="button" id="otp-resend">Enviar outro código</button><a class="account-text-link" href="/signin" data-account-route>Voltar ao login</a></div></form>`;
  accountCard({ eyebrow: 'CONFIRME SEU E-MAIL', title: 'Verifique sua caixa de entrada', subtitle: 'Digite o código enviado para confirmar o endereço e continuar sua compra.', form });
  const formNode = root.querySelector('#otp-form');
  formNode.elements.code.addEventListener('input', () => { formNode.elements.code.value = formNode.elements.code.value.replace(/\D/g, '').slice(0, 8); });
  formNode.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = formNode.elements.email.value.trim();
    const token = formNode.elements.code.value.trim();
    if (email.toLocaleLowerCase() !== state.email.trim().toLocaleLowerCase()) { renderVerifyEmail('Solicite um novo código para este e-mail.'); return; }
    const signupDraft = state.type === 'signup' ? getSignupDraft() : null;
    if (signupDraft && signupDraft.email.trim().toLocaleLowerCase() !== email.toLocaleLowerCase()) {
      clearSignupDraft();
      renderVerifyEmail('Esta sessão de cadastro expirou. Comece novamente para proteger sua conta.');
      return;
    }
    if (!/^[0-9]{8}$/.test(token)) { renderVerifyEmail('Informe o código de 8 dígitos.'); return; }
    const button = formNode.querySelector('[data-submit]');
    button.disabled = true;
    button.textContent = 'Confirmando…';
    try {
      let result = await supabase.auth.verifyOtp({ email, token, type: state.type });
      if (result.error && state.type === 'signup' && !getSignupDraft()) {
        result = await supabase.auth.verifyOtp({ email, token, type: 'email' });
      }
      if (result.error) throw result.error;
      sessionStorage.removeItem(OTP_STATE_KEY);
      if (state.type === 'signup' && signupDraft) {
        const draft = signupDraft;
        if (pendingIdentityDocument) {
          await submitMemberProfile(draft, pendingIdentityDocument);
          clearSignupDraft();
        } else {
          navigate('/signin?flow=profile');
          return;
        }
      } else {
        clearSignupDraft();
      }
      await continueAfterAuth();
    } catch (error) {
      renderVerifyEmail(signInError(error));
    }
  });
  root.querySelector('#otp-resend').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await sendEmailCode(formNode.elements.email.value.trim(), state.type);
      renderVerifyEmail('', 'Se o endereço puder receber um código, uma nova mensagem foi enviada.');
    } catch (error) {
      renderVerifyEmail(signInError(error));
    }
  });
}

async function submitMemberProfile(draft, identityDocument) {
  if (!draft) throw new Error('profile_completion_unconfirmed');
  const { data, error } = await supabase.rpc('complete_member_profile', {
    p_first_name: String(draft.firstName).trim(),
    p_last_name: String(draft.lastName).trim(),
    p_birth_date: draft.birthDate,
    p_gender: draft.gender || null,
    p_phone: draft.phone || null,
    p_terms_accepted: draft.acceptedTerms === true,
    p_identity_documents_type: identityDocument?.type || null,
    p_identity_documents_number: identityDocument?.number || null,
  });
  if (error) throw error;
  if (data !== 'completed') throw new Error(typeof data === 'string' ? data : 'profile_completion_unconfirmed');
  pendingIdentityDocument = null;
  sessionStorage.removeItem(SIGNUP_DRAFT_KEY);
}

function renderCompleteProfile(message = '') {
  const form = `<form id="complete-profile-form" novalidate><div class="account-fields">
    <div class="account-field wide"><label for="complete-account-email">Conta Matchie</label><input id="complete-account-email" type="email" value="${esc(activeAccountEmail)}" readonly aria-readonly="true"></div>
    <div class="account-field"><label for="complete-first">Nome</label><input id="complete-first" name="firstName" autocomplete="given-name" maxlength="80" required></div>
    <div class="account-field"><label for="complete-last">Sobrenome</label><input id="complete-last" name="lastName" autocomplete="family-name" maxlength="100" required></div>
    <div class="account-field"><label for="complete-birth">Data de nascimento</label><input id="complete-birth" name="birthDate" type="date" max="${dateMaxForAdult()}" autocomplete="bday" required></div>
    <div class="account-field"><label for="complete-phone">Celular (opcional)</label><input id="complete-phone" name="phone" type="tel" autocomplete="tel" placeholder="+55 11 99999-0000" maxlength="24"></div>
    <div class="account-field"><label for="complete-document-type">Documento</label><select id="complete-document-type" name="documentType"><option value="cpf">CPF</option><option value="passport">Passaporte</option></select></div>
    <div class="account-field wide"><label for="complete-document">Número do documento</label><input id="complete-document" name="documentNumber" autocomplete="off" maxlength="40" required></div>
    <div class="account-field wide"><label class="account-checkbox"><input name="acceptedTerms" type="checkbox" required><span>Aceito os <a href="/terms" target="_blank" rel="noopener noreferrer">Termos de Uso</a> e a <a href="/privacy" target="_blank" rel="noopener noreferrer">Política de Privacidade</a>.</span></label></div>
  </div>${errorMarkup(message)}<button class="account-button" type="submit" data-submit>Salvar dados e continuar compra</button></form>`;
  accountCard({ eyebrow: 'DADOS DO TITULAR', title: 'Dados para emitir seu ingresso', subtitle: 'Essas informações validam a idade e vinculam o ingresso nominal à sua conta. Depois de salvar, você volta ao checkout.', form });
  const formNode = root.querySelector('#complete-profile-form');
  const submitButton = formNode.querySelector('[data-submit]');
  submitButton.disabled = true;
  submitButton.textContent = 'Carregando perfil…';
  void fillProfileDraft(formNode).finally(() => {
    if (!submitButton.isConnected) return;
    submitButton.disabled = false;
    submitButton.textContent = 'Salvar dados e continuar compra';
  });
  formNode.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(formNode).entries());
    const phone = normalizeOptionalPhone(values.phone);
    const type = String(values.documentType || '');
    const documentNumber = normalizeIdentityDocument(values.documentNumber, type);
    if (!values.firstName || !values.lastName || !values.birthDate) { renderCompleteProfile('Preencha os campos obrigatórios.'); return; }
    if (!meetsMinimumAge18(String(values.birthDate))) { renderCompleteProfile('Para comprar ingressos, você precisa ter 18 anos ou mais.'); return; }
    const keepSavedDocument = formNode.elements.documentNumber.disabled && !String(values.documentNumber || '').trim();
    if (!keepSavedDocument && !isValidIdentityDocument(documentNumber, type)) { renderCompleteProfile(type === 'cpf' ? 'Confira o CPF informado.' : 'Confira o número do passaporte.'); return; }
    if (phone === null) { renderCompleteProfile('Informe um celular válido ou deixe o campo em branco.'); return; }
    if (values.acceptedTerms !== 'on') { renderCompleteProfile('É necessário aceitar os termos para continuar.'); return; }
    const button = formNode.querySelector('[data-submit]');
    button.disabled = true;
    button.textContent = 'Salvando…';
    try {
      await submitMemberProfile({
        firstName: String(values.firstName), lastName: String(values.lastName), birthDate: String(values.birthDate),
        gender: formNode.dataset.gender || '', phone, acceptedTerms: true,
      }, keepSavedDocument ? null : { type, number: documentNumber });
      await continueAfterAuth();
    } catch (error) {
      renderCompleteProfile(signInError(error));
    }
  });
}

async function fillProfileDraft(form) {
  try {
    const draft = getSignupDraft();
    const { data: sessionData } = await supabase.auth.getSession();
    const user = sessionData.session?.user;
    const userId = user?.id;
    let profile = null;
    let savedDocument = null;
    if (userId) {
      const [profileResult, preferenceResult, documentResult] = await Promise.all([
        supabase.from('profiles').select('first_name,last_name,birth_date,phone,terms_accepted_at').eq('user_id', userId).maybeSingle(),
        supabase.from('member_profile_preferences').select('gender').eq('user_id', userId).maybeSingle(),
        supabase.rpc('get_my_identity_document'),
      ]);
      if (profileResult.error || preferenceResult.error || documentResult.error) return;
      profile = profileResult.data;
      form.dataset.gender = preferenceResult.data?.gender || draft?.gender || '';
      savedDocument = Array.isArray(documentResult.data) ? documentResult.data[0] : null;
    } else {
      form.dataset.gender = draft?.gender || '';
    }
    if (profile) {
      form.elements.firstName.value = profile.first_name || draft?.firstName || user?.user_metadata?.first_name || '';
      form.elements.lastName.value = profile.last_name || draft?.lastName || user?.user_metadata?.last_name || '';
      form.elements.birthDate.value = profile.birth_date || draft?.birthDate || '';
      form.elements.birthDate.readOnly = Boolean(profile.birth_date);
      form.elements.phone.value = profile.phone || draft?.phone || '';
      form.elements.acceptedTerms.checked = Boolean(profile.terms_accepted_at || draft?.acceptedTerms);
    } else if (draft) {
      form.elements.firstName.value = draft.firstName || '';
      form.elements.lastName.value = draft.lastName || '';
      form.elements.birthDate.value = draft.birthDate || '';
      form.elements.phone.value = draft.phone || '';
      form.elements.acceptedTerms.checked = draft.acceptedTerms === true;
    }
    const savedDocumentType = savedDocument?.document_type;
    const savedDocumentDigits = savedDocument?.number_last_digits;
    if (savedDocumentType && savedDocumentDigits) {
      form.elements.documentType.value = savedDocumentType;
      form.elements.documentNumber.required = false;
      form.elements.documentNumber.disabled = true;
      form.elements.documentNumber.placeholder = `Documento já cadastrado ·••${String(savedDocumentDigits).slice(-2)}`;
      form.elements.documentNumber.closest('.account-field').insertAdjacentHTML('beforeend', '<small class="account-note">Deixaremos o documento cadastrado como está.</small>');
    }
  } catch {
    // The server remains the authority; the form can still be completed manually.
  }
}

async function renderMfa(message = '') {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) { navigate('/signin'); return; }
  const { data: aalData, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (!aalError && aalData && !await currentSessionRequiresMfa(aalData)) { await continueAfterAuth(); return; }
  const { data: factorData, error: factorError } = await supabase.auth.mfa.listFactors();
  if (factorError) {
    renderMfaForm('Não foi possível verificar a autenticação em duas etapas. Tente novamente.');
    return;
  }
  const verifiedFactors = (factorData.all || []).filter((factor) => factor.status === 'verified' && ['totp', 'phone'].includes(factor.factor_type));
  if (verifiedFactors.length) {
    renderMfaForm(message, verifiedFactors[0]);
    return;
  }
  const existingUnverified = (factorData.all || []).find((factor) => factor.status === 'unverified' && factor.factor_type === 'totp');
  if (existingUnverified) {
    await supabase.auth.mfa.unenroll({ factorId: existingUnverified.id }).catch(() => {});
  }
  renderMfaForm(message, null);
}

function renderMfaForm(message = '', factor = null) {
  const setup = !factor;
  const form = `<form id="mfa-form" novalidate>${setup ? `<p class="account-note">Para proteger sua compra, ative a verificação em duas etapas com um aplicativo autenticador.</p><button class="account-secondary" type="button" id="mfa-enroll">Gerar QR code de configuração</button><div id="mfa-setup"></div>` : `<p class="account-note">${factor.factor_type === 'phone' ? 'Digite o código enviado por SMS.' : 'Abra seu aplicativo autenticador e digite o código atual.'}</p>`}<div class="account-fields"><div class="account-field wide"><label for="mfa-code">Código de 6 dígitos</label><input id="mfa-code" class="account-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required${setup ? ' disabled' : ''}></div></div>${errorMarkup(message)}<button class="account-button" type="submit" data-submit${setup ? ' disabled' : ''}>Confirmar e continuar</button><div class="account-links"><a class="account-text-link" href="/signin" data-account-route>Trocar de conta</a></div></form>`;
  accountCard({ eyebrow: 'SEGURANÇA DA CONTA', title: 'Confirme que é você', subtitle: setup ? 'A autenticação em duas etapas é exigida para concluir compras.' : 'Este passo extra protege seus ingressos e sua conta.', form });
  const formNode = root.querySelector('#mfa-form');
  formNode.elements.code.addEventListener('input', () => { formNode.elements.code.value = formNode.elements.code.value.replace(/\D/g, '').slice(0, 6); });
  if (setup) {
    root.querySelector('#mfa-enroll').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = 'Preparando…';
      try {
        const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Matchie Web' });
        if (error) throw error;
        const setupRoot = root.querySelector('#mfa-setup');
        setupRoot.innerHTML = `<img class="account-qr" src="${esc(data.totp.qr_code)}" alt="QR code para configurar autenticação em duas etapas"><p class="account-note">Leia o QR code no seu aplicativo autenticador. Se preferir, digite esta chave:</p><code class="account-secret">${esc(data.totp.secret)}</code>`;
        formNode.elements.code.disabled = false;
        formNode.querySelector('[data-submit]').disabled = false;
        button.hidden = true;
        formNode.dataset.factorId = data.id;
      } catch (error) {
        renderMfaForm(signInError(error));
      }
    });
  }
  formNode.addEventListener('submit', async (event) => {
    event.preventDefault();
    const code = formNode.elements.code.value.trim();
    if (!/^\d{6}$/.test(code)) { renderMfaForm('Informe o código de 6 dígitos.', factor); return; }
    const button = formNode.querySelector('[data-submit]');
    button.disabled = true;
    button.textContent = 'Verificando…';
    try {
      if (setup) {
        if (!formNode.dataset.factorId) throw new Error('auth_service_unavailable');
        const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: formNode.dataset.factorId, code });
        if (error) throw error;
      } else if (factor.factor_type === 'totp') {
        const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
        if (error) throw error;
      } else {
        const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId: factor.id });
        if (challengeError) throw challengeError;
        const { error } = await supabase.auth.mfa.verify({ factorId: factor.id, challengeId: challenge.id, code });
        if (error) throw error;
      }
      await continueAfterAuth();
    } catch (error) {
      renderMfaForm(signInError(error), factor);
    }
  });
}

function renderPasswordReset(message = '', success = '') {
  const form = `<form id="password-reset-form" novalidate><div class="account-fields"><div class="account-field wide"><label for="reset-email">E-mail da conta</label><input id="reset-email" name="email" type="email" autocomplete="email" maxlength="254" required></div></div>${errorMarkup(message)}${successMarkup(success)}<button class="account-button" type="submit" data-submit>Enviar link seguro</button><div class="account-links"><a class="account-text-link" href="/signin" data-account-route>Voltar ao login</a></div></form>`;
  accountCard({ eyebrow: 'RECUPERE O ACESSO', title: 'Redefina sua senha', subtitle: 'Enviaremos um link seguro para o e-mail associado à conta.', form });
  root.querySelector('#password-reset-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = event.currentTarget.elements.email.value.trim();
    if (!email) { renderPasswordReset('Informe o e-mail da conta.'); return; }
    const button = event.currentTarget.querySelector('[data-submit]');
    button.disabled = true;
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/password-reset` });
      if (error && !/user not found|not found/i.test(error.message || '')) throw error;
      renderPasswordReset('', 'Se o endereço puder receber um link, enviaremos as instruções.');
    } catch (error) {
      renderPasswordReset(signInError(error));
    }
  });
}

function renderNewPassword(message = '') {
  const form = `<form id="new-password-form" novalidate><div class="account-fields"><div class="account-field wide"><label for="new-password">Nova senha</label><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="10" required></div><div class="account-field wide"><label for="new-password-confirm">Confirme a nova senha</label><input id="new-password-confirm" name="confirm" type="password" autocomplete="new-password" minlength="10" required></div></div>${errorMarkup(message)}<button class="account-button" type="submit" data-submit>Salvar nova senha</button></form>`;
  accountCard({ eyebrow: 'RECUPERE O ACESSO', title: 'Escolha uma nova senha', subtitle: 'Use pelo menos 10 caracteres, incluindo letras e números.', form });
  root.querySelector('#new-password-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = event.currentTarget.elements;
    const password = values.password.value;
    if (!isStrongPassword(password)) { renderNewPassword('Use pelo menos 10 caracteres, incluindo letras e números.'); return; }
    if (password !== values.confirm.value) { renderNewPassword('As senhas não conferem.'); return; }
    const button = event.currentTarget.querySelector('[data-submit]');
    button.disabled = true;
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      await continueAfterAuth();
    } catch (error) {
      renderNewPassword(signInError(error));
    }
  });
}

async function renderRoute() {
  root.innerHTML = '<div class="account-loading" role="status">Carregando…</div>';
  const path = location.pathname.replace(/\/+$/, '') || '/signin';
  if (path === '/password-reset') {
    const { data } = await supabase.auth.getSession();
    if (new URLSearchParams(location.search).has('code')) history.replaceState({}, '', '/password-reset');
    if (data.session?.user) renderNewPassword();
    else renderPasswordReset();
    return;
  }
  if (path === '/signup' || path === '/cadastro') { renderSignup(); return; }
  if (path === '/verify-email') { renderVerifyEmail(); return; }
  if (path === '/mfa') { await renderMfa(); return; }
  const { data } = await supabase.auth.getSession();
  activeAccountEmail = data.session?.user?.email || '';
  if (path === '/signin' && new URLSearchParams(location.search).get('flow') === 'profile') {
    if (!data.session?.user) {
      const next = new URL(location.href);
      next.searchParams.delete('flow');
      history.replaceState({}, '', `${next.pathname}${next.search}`);
      renderSignin();
      return;
    }
    const { data: assurance, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error || !assurance || await currentSessionRequiresMfa(assurance)) {
      try { localStorage.setItem(ACCOUNT_RETURN_KEY, '/checkout'); } catch { /* storage may be disabled */ }
      navigate('/mfa');
      return;
    }
    await recoverSavedProfileForCheckout();
    return;
  }
  if (data.session?.user && isEmbeddedAccountModal()) { await continueAfterAuth(); return; }
  if (data.session?.user) { await continueAfterAuth(); return; }
  renderSignin();
}

async function recoverSavedProfileForCheckout() {
  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    const accessToken = sessionData.session?.access_token;
    if (sessionError || !accessToken) {
      renderSignin('Entre na sua conta para continuar a compra.');
      return;
    }
    const response = await fetch('/api/complete-saved-profile', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        apikey: config.publishableKey,
      },
      body: '{}',
    });
    const result = await response.json().catch(() => null);
    if (response.ok && result?.status === 'completed') {
      await continueAfterAuth();
      return;
    }
    if (result?.error === 'profile_completion_required') {
      renderCompleteProfile();
      return;
    }
    throw new Error(result?.error || 'profile_service_unavailable');
  } catch {
    const form = '<button class="account-button" type="button" id="retry-saved-profile">Tentar novamente</button>';
    accountCard({
      eyebrow: 'DADOS DO TITULAR',
      title: 'Validando seus dados',
      subtitle: 'Vamos conferir as informações já salvas na sua conta para continuar a compra.',
      form,
    });
    root.querySelector('#retry-saved-profile')?.addEventListener('click', () => {
      void recoverSavedProfileForCheckout();
    });
  }
}

window.addEventListener('popstate', () => { void renderRoute(); });

try {
  config = await loadPublicConfig();
  supabase = createClient(config.supabaseUrl, config.publishableKey, {
    auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true, flowType: 'pkce' },
  });
  await supabase.auth.getSession();
  const currentPath = location.pathname.replace(/\/+$/, '') || '/';
  if (new URLSearchParams(location.search).has('code') && currentPath !== '/password-reset') {
    history.replaceState({}, '', currentPath);
  }
  await renderRoute();
} catch {
  root.innerHTML = '<section class="account-card"><div class="account-form"><p class="eyebrow">CONTA MATCHIE</p><h2>Não foi possível carregar o acesso</h2><p class="account-subtitle">Tente novamente em instantes.</p><a class="account-button" href="/events">Voltar aos eventos</a></div></section>';
}
