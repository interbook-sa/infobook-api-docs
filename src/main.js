import './styles.css';
import { loadPublished } from './content/bundle.js';
import { readDraft } from './content/draft.js';
import { applyPlaceholders, buildCurl } from './curl.js';
import { bindConsole, consoleView, relative } from './console.js';
import { esc, highlight, pretty, requiredLabel, rich } from './format.js';
import { clearSession, getSession, onSessionChange, setToken } from './session.js';

const STORAGE = 'interbook-api-docs-env';
const state = {
  site: null,
  catalog: null,
  pages: new Map(),
  errorCodes: null,
  env: null,
  shell: 'bash',
  query: '',
  searchOpen: false,
  activeSearch: 0,
  navOpen: false,
  envOpen: false,
  authOpen: false,
  revealToken: false,
  panel: 'examples',
  tab: 'curl'
};

// Lo que la consola "Probar" necesita de la página, sin conocer su estado.
const consoleCtx = {
  get env() { return state.env; },
  get shell() { return state.shell; },
  openAuth() {
    state.authOpen = true;
    render();
  },
  bindCopy(root) {
    root.querySelectorAll('[data-copy]').forEach((node) => node.addEventListener('click', () => copy(node)));
  }
};

const app = document.querySelector('#app');

boot().catch((error) => {
  app.innerHTML = `<main class="error-page"><h1>No se pudo cargar la documentación</h1><p>${esc(error.message)}</p></main>`;
});

async function boot() {
  app.innerHTML = '<main class="loading">Cargando documentación…</main>';
  const preview = new URLSearchParams(location.search).get('preview') === 'draft';
  let bundle;
  if (preview) {
    const stored = readDraft();
    if (!stored?.bundle) throw new Error('No hay un borrador local en este navegador. Se crea desde Administrar documentación.');
    bundle = stored.bundle;
    state.preview = true;
  } else {
    bundle = await loadPublished();
  }
  state.site = bundle.site;
  state.catalog = bundle.catalog;
  state.errorCodes = bundle.errorCodes;
  state.env = loadEnv(bundle.site);
  state.panel = state.env.panel;
  for (const category of bundle.catalog.categories || []) {
    for (const item of category.items || []) {
      const page = bundle.pages[item.id];
      if (!page) throw new Error(`Falta la página ${item.id}`);
      const publicPage = { ...page };
      delete publicPage.source;
      state.pages.set(item.id, { ...publicPage, type: item.type, category: category.title });
    }
  }
  window.addEventListener('hashchange', () => {
    state.navOpen = false;
    state.searchOpen = false;
    render();
  });
  document.addEventListener('keydown', onKey);
  // Login guarda el token, o alguien lo borra: cambian el encabezado y las consolas.
  onSessionChange(() => render());
  if (!location.hash) location.replace('#/empezar');
  render();
}

function loadEnv(site) {
  const defaults = { baseUrl: site.baseUrl, ...site.placeholders };
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE) || '{}'); } catch { saved = {}; }
  return {
    defaults,
    values: { ...defaults, ...saved.values },
    shell: saved.shell || 'bash',
    panel: saved.panel === 'console' ? 'console' : 'examples'
  };
}

// Solo preferencias y datos ilustrativos. El token de la consola no pasa por acá.
function saveEnv() {
  localStorage.setItem(STORAGE, JSON.stringify({ values: state.env.values, shell: state.shell, panel: state.panel }));
}

function currentId() {
  const id = location.hash.replace(/^#\//, '').split('?')[0];
  return state.pages.has(id) ? id : 'empezar';
}

function onKey(event) {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (event.key === '/' && !typing) {
    event.preventDefault();
    document.querySelector('.search input')?.focus();
  }
  if (event.key === 'Escape') {
    state.searchOpen = false;
    state.navOpen = false;
    state.envOpen = false;
    state.authOpen = false;
    render();
  }
}

function render() {
  const id = currentId();
  const page = state.pages.get(id);
  if (!page) {
    app.innerHTML = `<main class="error-page"><h1>No se encontró la página</h1><p>No hay contenido para mostrar.</p></main>`;
    return;
  }
  state.shell = state.env.shell || state.shell;
  const sidebarScroll = document.querySelector('.sidebar')?.scrollTop || 0;
  // El panel de ejemplos también scrollea solo: se conserva si se vuelve a pintar la misma página.
  const examplesScroll = state.rendered === id ? document.querySelector('.examples')?.scrollTop || 0 : 0;
  app.innerHTML = `
    <div class="shell">
      ${header()}
      ${state.preview ? previewBanner() : ''}
      <div class="layout">
        <aside class="sidebar ${state.navOpen ? 'open' : ''}">${nav(id)}</aside>
        <div class="main-col">
          <main class="content">${page.type === 'guide' ? guide(page) : endpoint(page)}</main>
          ${footer()}
        </div>
      </div>
      ${state.navOpen ? '<div class="backdrop nav-backdrop" data-action="close-nav"></div>' : ''}
      ${state.envOpen ? envDrawer() : ''}
      ${state.authOpen ? authDrawer() : ''}
    </div>`;
  // El menú tiene scroll propio: se conserva su posición al volver a pintar.
  document.querySelector('.sidebar').scrollTop = sidebarScroll;
  const examples = document.querySelector('.examples');
  if (examples) examples.scrollTop = examplesScroll;
  state.rendered = id;
  bind();
  if (page.type !== 'guide' && state.panel === 'console') bindConsole(page, consoleCtx);
  if (state.authOpen) document.querySelector('[data-token]')?.focus();
}

function header() {
  return `
    <header class="top">
      <button class="menu-btn" data-action="nav" aria-label="${state.navOpen ? 'Cerrar' : 'Abrir'} navegación" aria-expanded="${state.navOpen}">
        ${icon(state.navOpen ? 'M18 6L6 18M6 6l12 12' : 'M4 7h16M4 12h16M4 17h16')}
      </button>
      <a class="brand" href="#/empezar" aria-label="${esc(state.site.title)}. Ir a Empezar">
        <img src="./images/interbook-logo-white.png" alt="" width="900" height="137" />
        <span class="brand-label">API para integraciones</span>
      </a>
      <div class="search">
        <input type="search" placeholder="Buscar endpoints, campos o rutas" value="${esc(state.query)}" aria-label="Buscar en la documentación" />
        ${state.searchOpen ? searchResults() : ''}
      </div>
      ${authButton()}
      <button class="env-btn" data-action="env" aria-label="Datos de ejemplo">
        <span class="env-text"><span>Datos de ejemplo</span> · ${esc(shortHost())}</span>
        ${icon('M4 6h10M18 6h2M4 12h2M10 12h10M4 18h12M20 18h0M16 4v4M8 10v4M18 16v4', 'env-icon')}
      </button>
    </header>`;
}

function authButton() {
  const session = getSession();
  const status = !session ? '' : session.expired ? 'expired' : 'active';
  const label = !session ? 'Autorizar' : session.expired ? 'Token vencido' : 'Autorizado';
  const lock = session
    ? 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z'
    : 'M7 11V8a5 5 0 0 1 9.9-1M5 11h14v10H5z';
  return `<button class="env-btn auth-btn ${status}" data-action="auth" aria-label="${esc(label)}. Token para probar la API" title="Token para probar la API">
    ${icon(lock, 'auth-icon')}
    <span class="env-text"><span>${esc(label)}</span></span>
  </button>`;
}

function icon(path, className = '') {
  return `<svg class="${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}" /></svg>`;
}

function previewBanner() {
  const back = import.meta.env.DEV ? ' <a href="./admin.html">Volver al panel</a>' : '';
  return `<div class="preview-banner" role="status">Vista previa del borrador de este navegador. Quien entra al sitio sigue viendo la documentación publicada.${back}</div>`;
}

function footer() {
  return `
    <footer class="footer">
      <p>Interbook · Soluciones logísticas, distribución y e&#8209;commerce.</p>
      <p>© ${new Date().getFullYear()} Interbook</p>
    </footer>`;
}

function shortHost() {
  try { return new URL(state.env.values.baseUrl).host; } catch { return state.env.values.baseUrl; }
}

function nav(active) {
  return state.catalog.categories.map((category) => `
    <h2>${esc(category.title)}</h2>
    ${category.items.map((item) => {
      const page = state.pages.get(item.id);
      if (!page) return '';
      const method = item.type === 'guide' ? 'guide' : String(page.method || '').toLowerCase();
      const label = item.type === 'guide' ? 'Guía' : page.method;
      return `<a class="nav-link ${item.id === active ? 'active' : ''}" href="#/${esc(item.id)}">
        <span class="method ${esc(method)}">${esc(label)}</span>
        <span>${esc(page.nav || page.title)}</span>
      </a>`;
    }).join('')}
  `).join('');
}

function searchResults() {
  const results = search(state.query).slice(0, 8);
  if (!state.query.trim()) return '';
  if (!results.length) return '<div class="search-pop"><div class="search-empty">Sin resultados</div></div>';
  return `<div class="search-pop">${results.map((item, index) => `
    <button class="search-item ${index === state.activeSearch ? 'active' : ''}" data-go="${esc(item.id)}">
      ${esc(item.title)}
      <small>${esc(item.meta)}</small>
    </button>`).join('')}</div>`;
}

function search(query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const results = [];
  for (const [id, page] of state.pages) {
    const haystack = JSON.stringify(page).toLowerCase();
    if (!haystack.includes(needle)) continue;
    results.push({
      id,
      title: page.title,
      meta: page.path || page.summary || ''
    });
  }
  return results;
}

function guide(page) {
  return `
    <article>
      <header class="page-head">
        <div class="kicker">${esc(page.category)}</div>
        <h1>${esc(page.title)}</h1>
        <p class="summary">${rich(page.summary)}</p>
      </header>
      <div class="prose">${blocks(page.blocks)}</div>
    </article>`;
}

function blocks(items = []) {
  return items.map((block) => {
    if (block.type === 'h2') return `<h2>${rich(block.text)}</h2>`;
    if (block.type === 'h3') return `<h3>${rich(block.text)}</h3>`;
    if (block.type === 'p') return `<p>${rich(fill(block.text))}</p>`;
    if (block.type === 'ul') return `<ul>${block.items.map((item) => `<li>${rich(fill(item))}</li>`).join('')}</ul>`;
    if (block.type === 'ol') return `<ol>${block.items.map((item) => `<li>${rich(fill(item))}</li>`).join('')}</ol>`;
    if (block.type === 'callout') return callout(block);
    if (block.type === 'table') return table(block.headers, block.rows);
    if (block.type === 'code') return codeBlock(block.title || block.lang || 'Ejemplo', fill(block.code), block.lang || 'bash');
    if (block.type === 'cards') return `<div class="cards">${block.items.map((item) => `
      <a class="card" href="#/${esc(item.id)}"><strong>${esc(item.title)}</strong><span>${esc(item.text)}</span></a>`).join('')}</div>`;
    if (block.type === 'errorCodes') return errorTable(block.group);
    return '';
  }).join('');
}

function endpoint(page) {
  const request = page.request === undefined ? undefined : applyPlaceholders(page.request, state.env);
  const samples = (page.responses || []).map((sample) => ({
    ...sample,
    body: applyPlaceholders(sample.body, state.env)
  }));
  const endpointUrl = `${state.env.values.baseUrl.replace(/\/$/, '')}${fill(page.path)}`;
  const curl = buildCurl({
    method: page.method,
    path: fill(page.path),
    auth: page.auth,
    body: request,
    env: state.env,
    shell: state.shell
  });
  return `
    <article>
      <header class="page-head">
        <div class="kicker">${esc(page.category)}</div>
        <h1>${esc(page.title)}</h1>
        <p class="summary">${rich(page.summary)}</p>
        <div class="route">
          <span class="method ${esc(page.method.toLowerCase())}">${esc(page.method)}</span>
          <code>${esc(endpointUrl)}</code>
          ${copyIcon(endpointUrl, 'Copiar URL del endpoint')}
          <span class="badge ${page.auth === 'optional' ? 'warn' : ''}">${esc(authLabel(page.auth))}</span>
          <button type="button" class="try-btn ${state.panel === 'console' ? 'active' : ''}" data-panel="console" data-focus="console">
            ${icon('M8 5v14l11-7z')}Probar
          </button>
        </div>
      </header>
      <div class="doc">
        <div class="prose">
          ${paragraphs(page.purpose)}
          ${(page.notes || []).map(callout).join('')}
          <h2>Headers</h2>
          ${table(['Header', 'Obligatorio', 'Descripción'], (page.headers || []).map((header) => [header.name, header.required ? 'Sí' : 'No', header.description]))}
          ${page.parameters?.length ? `<h2>Parámetros</h2>${paramTable(page.parameters)}` : ''}
          ${(page.groups || []).map((group) => `<h3>${esc(group.title)}</h3>${group.description ? `<p>${rich(group.description)}</p>` : ''}${paramTable(group.parameters)}`).join('')}
          ${page.errors?.length ? `<h2>Respuestas y errores</h2>${table(['Situación', 'HTTP', 'Cuerpo'], page.errors.map((error) => [error.situation, String(error.http), error.body]))}` : ''}
          ${page.considerations?.length ? `<h2>Consideraciones</h2><ul>${page.considerations.map((item) => `<li>${rich(item)}</li>`).join('')}</ul>` : ''}
          ${blocks(page.extraBlocks)}
        </div>
        <aside class="examples" aria-label="Ejemplos y consola">
          <div class="panel-switch" role="group" aria-label="Contenido del panel">
            <button type="button" class="tab ${state.panel === 'examples' ? 'active' : ''}" data-panel="examples" aria-pressed="${state.panel === 'examples'}">Ejemplos de código</button>
            <button type="button" class="tab ${state.panel === 'console' ? 'active' : ''}" data-panel="console" aria-pressed="${state.panel === 'console'}">Probar</button>
          </div>
          ${state.panel === 'console' ? consoleView(page, consoleCtx) : `
          <div class="shell-switch">
            <button class="tab ${state.shell === 'bash' ? 'active' : ''}" data-shell="bash">Bash</button>
            <button class="tab ${state.shell === 'powershell' ? 'active' : ''}" data-shell="powershell">PowerShell</button>
          </div>
          ${sample('cURL', curl, state.shell === 'powershell' ? 'powershell' : 'bash')}
          ${request !== undefined ? sample('Request', pretty(request), 'json') : ''}
          ${samples.map((sampleItem) => sample(sampleItem.title, pretty(sampleItem.body), 'json')).join('')}`}
        </aside>
      </div>
    </article>`;
}

function paragraphs(items = []) {
  return items.map((text) => `<p>${rich(text)}</p>`).join('');
}

function paramTable(parameters = []) {
  return table(
    ['Campo', 'Ubicación', 'Tipo', 'Obligatorio', 'Descripción'],
    parameters.map((parameter) => [
      parameter.name,
      parameter.in || 'body',
      parameter.type,
      requiredLabel(parameter.required),
      parameter.description
    ])
  );
}

function table(headers, rows) {
  return `<div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${esc(header)}</th>`).join('')}</tr></thead><tbody>
    ${rows.map((row) => `<tr>${row.map((cell, index) => tableCell(headers[index], cell)).join('')}</tr>`).join('')}
  </tbody></table></div>`;
}

function tableCell(header, value) {
  const text = fill(value);
  const pill = header === 'Obligatorio' ? ` pill ${text === 'Sí' ? 'yes' : ''}` : '';
  return `<td data-label="${esc(header)}"><span class="cell${pill}">${rich(text)}</span></td>`;
}

function callout(block) {
  return `<div class="callout ${esc(block.tone || 'note')}"><strong>${esc(block.title || 'Nota')}</strong><p>${rich(fill(block.text))}</p></div>`;
}

function codeBlock(title, code, lang) {
  return `<div class="inline-code">${sample(title, code, lang, true)}</div>`;
}

function sample(title, code, lang) {
  return `<section class="sample"><div class="sample-head"><span>${esc(title)}</span><button class="copy-btn" data-copy="${encodeURIComponent(code)}">Copiar</button></div><pre>${highlight(code, lang)}</pre></section>`;
}

function copyIcon(text, label) {
  return `<button type="button" class="copy-icon" data-copy="${encodeURIComponent(text)}" aria-label="${esc(label)}" title="${esc(label)}">
    <svg class="icon-copy" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
    <svg class="icon-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"></path></svg>
  </button>`;
}

function errorTable(groupId) {
  const group = state.errorCodes.groups.find((item) => item.id === groupId);
  if (!group) return '';
  return `${group.note ? `<p>${rich(group.note)}</p>` : ''}${table(['Código', 'Nombre', 'Causa'], group.items.map((item) => [String(item.code), item.name, item.cause]))}`;
}

function authLabel(auth) {
  if (auth === 'required') return 'Bearer obligatorio';
  if (auth === 'optional') return 'Bearer opcional';
  return 'Sin autenticación';
}

function fill(text) {
  return applyPlaceholders(String(text ?? ''), state.env);
}

function envFields() {
  const labels = {
    baseUrl: 'URL base',
    username: 'Usuario ilustrativo',
    password: 'Contraseña ilustrativa',
    token: 'Token ilustrativo',
    serviceCode: 'serviceCode ilustrativo',
    deliveryNumber: 'deliveryNumber ilustrativo',
    trackingCode: 'trackingCode ilustrativo'
  };
  const keys = ['baseUrl', ...Object.keys(state.site.placeholders || {}).filter((key) => key !== 'baseUrl')];
  return keys.map((key) => [key, labels[key] || key]);
}

function envDrawer() {
  const fields = envFields();
  return `
    <div class="backdrop" data-action="close-env"></div>
    <aside class="drawer" role="dialog" aria-label="Datos de ejemplo">
      <h2>Datos de ejemplo</h2>
      <p>Estos valores arman los ejemplos y los comandos cURL. La consola <strong>Probar</strong> envía las solicitudes a la URL base. El token real para probar se carga en <strong>Autorizar</strong>, no acá.</p>
      ${fields.map(([key, label]) => `<label class="field">${esc(label)}<input data-env="${esc(key)}" value="${esc(state.env.values[key] || '')}" /></label>`).join('')}
      <div class="drawer-actions">
        <button class="primary" data-action="save-env">Guardar</button>
        <button class="ghost" data-action="reset-env">Restablecer</button>
      </div>
    </aside>`;
}

function loginPageId() {
  for (const [id, page] of state.pages) {
    const sample = page.request;
    if (page.auth === 'none' && sample && typeof sample === 'object' && 'username' in sample && 'password' in sample) return id;
  }
  return null;
}

function authDrawer() {
  const session = getSession();
  const loginId = loginPageId();
  const rows = [];
  if (session) {
    rows.push(['Estado', session.expired ? 'Vencido' : 'Activo']);
    if (session.subject) rows.push(['Usuario (id)', String(session.subject)]);
    if (session.expiresAt) rows.push(['Vence', `${new Date(session.expiresAt).toLocaleString()} · ${relative(session.expiresAt)}`]);
    rows.push(['Origen', session.source === 'login' ? 'Respuesta de Login' : 'Cargado a mano']);
  }
  return `
    <div class="backdrop" data-action="close-auth"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="Autorización">
      <h2>Autorización</h2>
      <p>El token se usa solo en la consola <strong>Probar</strong>. Queda en esta pestaña del navegador y se borra al cerrarla. La contraseña no se guarda.</p>
      <div class="auth-status ${!session ? 'none' : session.expired ? 'expired' : 'active'}">
        ${session ? `<dl>${rows.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join('')}</dl>
          ${session.isJwt ? '' : '<p>El valor no parece un JWT. Se va a enviar igual.</p>'}`
          : `<p><strong>Sin token.</strong> Las operaciones con Bearer obligatorio van a responder HTTP 401.</p>`}
      </div>
      <label class="field">Token (Bearer)
        <span class="token-input">
          <input data-token type="${state.revealToken ? 'text' : 'password'}" value="${esc(session?.token || '')}" placeholder="eyJhbGciOi…" autocomplete="off" spellcheck="false" />
          <button type="button" class="ghost small" data-action="reveal-token">${state.revealToken ? 'Ocultar' : 'Mostrar'}</button>
        </span>
      </label>
      <p class="field-help">Podés pegarlo con o sin el prefijo <code>Bearer</code>.</p>
      ${loginId ? `<p class="field-help">¿No tenés uno? <a href="#/${esc(loginId)}" data-action="go-login">Pedilo con Login</a> desde la consola.</p>` : ''}
      <div class="drawer-actions">
        <button class="primary" data-action="save-token">Guardar token</button>
        <button class="ghost danger" data-action="clear-token" ${session ? '' : 'disabled'}>Cerrar sesión</button>
      </div>
      <p class="field-help">Cerrar sesión borra el token de esta documentación. No lo revoca en la API: un JWT sigue siendo válido hasta su vencimiento.</p>
    </aside>`;
}

function bind() {
  const input = document.querySelector('.search input');
  input?.addEventListener('input', () => {
    state.query = input.value;
    state.searchOpen = true;
    state.activeSearch = 0;
    const pop = document.querySelector('.search-pop');
    const fresh = document.createElement('div');
    fresh.innerHTML = searchResults();
    pop?.remove();
    if (fresh.firstChild) input.after(fresh.firstChild);
    bindSearchClicks();
  });
  input?.addEventListener('keydown', (event) => {
    const results = search(state.query);
    if (event.key === 'ArrowDown') {
      state.activeSearch = Math.min(state.activeSearch + 1, Math.max(results.length - 1, 0));
      event.preventDefault();
      refreshSearch();
    } else if (event.key === 'ArrowUp') {
      state.activeSearch = Math.max(state.activeSearch - 1, 0);
      event.preventDefault();
      refreshSearch();
    } else if (event.key === 'Enter' && results[state.activeSearch]) {
      location.hash = `#/${results[state.activeSearch].id}`;
      state.searchOpen = false;
      state.query = '';
    }
  });
  document.querySelectorAll('[data-action]').forEach((node) => node.addEventListener('click', onAction));
  document.querySelectorAll('[data-shell]').forEach((node) => node.addEventListener('click', () => {
    state.shell = node.dataset.shell;
    state.env.shell = state.shell;
    saveEnv();
    render();
  }));
  document.querySelectorAll('[data-panel]').forEach((node) => node.addEventListener('click', () => {
    state.panel = node.dataset.panel;
    saveEnv();
    render();
    if (node.dataset.focus) {
      const target = document.querySelector('.examples');
      // En pantallas angostas el panel queda arriba del contenido: se lleva a la vista.
      if (target && target.getBoundingClientRect().top < 0) target.scrollIntoView({ block: 'start', behavior: 'smooth' });
      document.querySelector('.cx-send')?.focus({ preventScroll: true });
    }
  }));
  document.querySelector('[data-token]')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') document.querySelector('[data-action="save-token"]')?.click();
  });
  // Los botones de copiar de la consola los conecta la consola misma.
  document.querySelectorAll('[data-copy]').forEach((node) => {
    if (!node.closest('.console')) node.addEventListener('click', () => copy(node));
  });
  bindSearchClicks();
}

function bindSearchClicks() {
  document.querySelectorAll('[data-go]').forEach((node) => node.addEventListener('click', () => {
    location.hash = `#/${node.dataset.go}`;
    state.searchOpen = false;
    state.query = '';
    state.navOpen = false;
    if (location.hash === `#/${node.dataset.go}`) render();
  }));
}

function refreshSearch() {
  document.querySelector('.search-pop')?.remove();
  const fresh = document.createElement('div');
  fresh.innerHTML = searchResults();
  document.querySelector('.search input')?.after(fresh.firstChild);
  bindSearchClicks();
}

function onAction(event) {
  const action = event.currentTarget.dataset.action;
  if (action === 'nav') state.navOpen = !state.navOpen;
  if (action === 'close-nav') state.navOpen = false;
  if (action === 'env') state.envOpen = true;
  if (action === 'close-env') state.envOpen = false;
  if (action === 'auth') {
    state.authOpen = true;
    state.envOpen = false;
  }
  if (action === 'close-auth') {
    state.authOpen = false;
    state.revealToken = false;
  }
  if (action === 'reveal-token') {
    // Conserva lo que se tipeó y todavía no se guardó.
    state.revealToken = !state.revealToken;
    const input = document.querySelector('[data-token]');
    if (input) {
      input.type = state.revealToken ? 'text' : 'password';
      event.currentTarget.textContent = state.revealToken ? 'Ocultar' : 'Mostrar';
    }
    return;
  }
  if (action === 'save-token') {
    const value = document.querySelector('[data-token]')?.value || '';
    state.authOpen = false;
    state.revealToken = false;
    if (value.trim()) setToken(value, 'manual');
    else clearSession();
    return;
  }
  if (action === 'clear-token') {
    state.authOpen = false;
    state.revealToken = false;
    clearSession();
    return;
  }
  if (action === 'go-login') {
    state.authOpen = false;
    state.panel = 'console';
    saveEnv();
    // El hashchange vuelve a pintar. Si ya estaba en Login, se pinta acá.
    if (location.hash === event.currentTarget.getAttribute('href')) render();
    return;
  }
  if (action === 'save-env') {
    document.querySelectorAll('[data-env]').forEach((input) => { state.env.values[input.dataset.env] = input.value.trim(); });
    saveEnv();
    state.envOpen = false;
  }
  if (action === 'reset-env') {
    state.env.values = { ...state.env.defaults };
    saveEnv();
    state.envOpen = false;
  }
  render();
}

async function copy(button) {
  const text = decodeURIComponent(button.dataset.copy);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  if (button.classList.contains('copy-icon')) {
    const label = button.dataset.label || button.getAttribute('aria-label') || 'Copiar';
    button.dataset.label = label;
    button.classList.add('copied');
    button.setAttribute('aria-label', 'Copiado');
    setTimeout(() => {
      button.classList.remove('copied');
      button.setAttribute('aria-label', label);
    }, 1400);
    return;
  }
  button.textContent = 'Copiado';
  button.classList.add('copied');
  setTimeout(() => {
    button.textContent = 'Copiar';
    button.classList.remove('copied');
  }, 1400);
}
