// Consola "Probar": ejecuta una operación desde el navegador con los mismos
// datos del JSON del endpoint (método, ruta, parámetros y `request`).
// No tiene configuración propia: todo sale de public/content/.
import { applyPlaceholders, buildCurl } from './curl.js';
import { esc, highlight, pretty, requiredLabel } from './format.js';
import { getSession, getToken, looksLikeJwt, maskToken, setToken } from './session.js';

// Lo que la persona escribe en cada consola. Solo en memoria: recargar la
// página lo descarta, así que una contraseña tipeada en Login no queda guardada.
const store = new Map();
const MAX_BODY_CHARS = 300_000;
const NUMBER_TYPES = /^(int|integer|entero|decimal|number|double|float|long)$/i;
const SECRET_KEYS = /pass|clave|secret/i;
const STATUS_TEXT = {
  200: 'OK',
  201: 'Creado',
  204: 'Sin contenido',
  400: 'Solicitud inválida',
  401: 'No autorizado',
  403: 'Prohibido',
  404: 'No encontrado',
  405: 'Método no permitido',
  415: 'Tipo de contenido no soportado',
  429: 'Demasiadas solicitudes',
  500: 'Error interno del servidor',
  502: 'Bad gateway',
  503: 'Servicio no disponible',
  504: 'Tiempo de espera agotado'
};

// ── Estado ─────────────────────────────────────────────────────────────────

function defaultBody(page, env) {
  return page.request === undefined ? '' : pretty(applyPlaceholders(page.request, env));
}

function entryFor(page, env) {
  let entry = store.get(page.id);
  if (!entry) {
    entry = {
      path: {},
      query: {},
      headers: (page.parameters || [])
        .filter((parameter) => parameter.in === 'header')
        .map((parameter) => ({ name: parameter.name, value: '' })),
      body: defaultBody(page, env),
      edited: false,
      bodyView: bodyFields(page) ? 'fields' : 'json',
      sendAuth: true,
      capture: true,
      reveal: {},
      loading: false,
      startedAt: 0,
      controller: null,
      result: null
    };
    store.set(page.id, entry);
  }
  // Mientras no se edite, el body sigue a los "Datos de ejemplo".
  if (!entry.edited) entry.body = defaultBody(page, env);
  return entry;
}

function paramsIn(page, location) {
  return (page.parameters || []).filter((parameter) => parameter.in === location);
}

/** Campos editables uno por uno: solo cuando el body de ejemplo es un objeto plano. */
function bodyFields(page) {
  const sample = page.request;
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return null;
  const entries = Object.entries(sample);
  if (!entries.length || entries.some(([, value]) => value !== null && typeof value === 'object')) return null;
  const docs = new Map((page.parameters || [])
    .filter((parameter) => !parameter.in || parameter.in === 'body')
    .map((parameter) => [parameter.name, parameter]));
  return entries.map(([key, example]) => {
    const doc = docs.get(key) || {};
    let kind = 'string';
    if (typeof example === 'boolean' || /^bool/i.test(doc.type || '')) kind = 'boolean';
    else if (typeof example === 'number' || NUMBER_TYPES.test(doc.type || '')) kind = 'number';
    return {
      key,
      kind,
      example,
      secret: SECRET_KEYS.test(key),
      type: doc.type || typeof example,
      required: doc.required,
      description: doc.description || ''
    };
  });
}

function parseBody(text) {
  if (!text.trim()) return { ok: true, empty: true };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

function coerce(raw, field) {
  if (field.kind === 'boolean') return raw === '' ? null : raw === 'true';
  if (field.kind === 'number') {
    if (raw.trim() === '') return null;
    const number = Number(raw.replace(',', '.'));
    return Number.isFinite(number) ? number : raw;
  }
  if (raw === '') return field.example === null ? null : '';
  return raw;
}

// ── Armado de la solicitud ─────────────────────────────────────────────────

/**
 * Traduce la página y lo que la persona completó en una solicitud HTTP.
 * Los parámetros `path` reemplazan `{nombre}` si la ruta lo tiene; si no,
 * se agregan como segmentos finales en el orden del JSON (así están
 * documentados `Getlabel/{q}/{t}` y `GetStock/{k}`).
 */
export function buildRequest(page, entry, env, token) {
  const errors = [];
  let path = applyPlaceholders(String(page.path || ''), env);
  const trailing = [];
  let gap = '';
  for (const parameter of paramsIn(page, 'path')) {
    const value = String(entry.path[parameter.name] ?? '').trim();
    if (path.includes(`{${parameter.name}}`)) {
      if (!value) errors.push(`Completá el parámetro de ruta \`${parameter.name}\`.`);
      path = path.replace(`{${parameter.name}}`, encodeURIComponent(value));
      continue;
    }
    if (!value) {
      gap = gap || parameter.name;
      continue;
    }
    if (gap) {
      // Sin el segmento anterior, este valor ocuparía su lugar en la ruta.
      errors.push(`Para enviar \`${parameter.name}\` completá antes \`${gap}\`: son segmentos de ruta en orden.`);
      continue;
    }
    trailing.push(encodeURIComponent(value));
  }
  if (trailing.length) path = `${path.replace(/\/$/, '')}/${trailing.join('/')}`;

  const query = new URLSearchParams();
  for (const parameter of paramsIn(page, 'query')) {
    const value = String(entry.query[parameter.name] ?? '').trim();
    if (value) query.append(parameter.name, value);
  }
  const search = query.toString();
  if (search) path += `${path.includes('?') ? '&' : '?'}${search}`;

  const base = String(env.values.baseUrl || '').trim().replace(/\/$/, '');
  if (!/^https?:\/\//i.test(base)) errors.push('La URL base de "Datos de ejemplo" tiene que empezar con http:// o https://.');

  let bodyText;
  if (page.request !== undefined) {
    const parsed = parseBody(entry.body);
    if (!parsed.ok) errors.push(`El body no es JSON válido: ${parsed.message}`);
    else if (!parsed.empty) bodyText = JSON.stringify(parsed.value);
  }

  const headers = [];
  if (bodyText !== undefined || page.method !== 'GET') headers.push(['Content-Type', 'application/json']);
  const usesAuth = page.auth === 'required' || page.auth === 'optional';
  const sendsToken = usesAuth && entry.sendAuth && Boolean(token);
  if (sendsToken) headers.push(['Authorization', `Bearer ${token}`]);
  const extra = [];
  for (const header of entry.headers) {
    const name = header.name.trim();
    if (!name) continue;
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
      errors.push(`El header \`${name}\` tiene caracteres no permitidos.`);
      continue;
    }
    if (/^(content-type|authorization)$/i.test(name)) {
      errors.push(`\`${name}\` lo maneja la consola. Quitalo de los headers adicionales.`);
      continue;
    }
    extra.push([name, header.value]);
  }
  headers.push(...extra);

  return {
    method: page.method,
    path,
    url: `${base}${path}`,
    headers,
    extra,
    bodyText,
    sendsToken,
    errors
  };
}

/** Copia del body con las claves secretas tapadas, para mostrar en pantalla. */
function maskSecrets(value) {
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    SECRET_KEYS.test(key) && typeof item === 'string' && item ? '••••••' : maskSecrets(item)
  ]));
}

function curlFor(page, request, env, shell, token, masked = false) {
  const values = { ...env.values, token };
  const body = request.bodyText === undefined ? undefined : JSON.parse(request.bodyText);
  return buildCurl({
    method: request.method,
    path: request.path,
    auth: request.sendsToken ? page.auth : 'none',
    body: masked ? maskSecrets(body) : body,
    env: { ...env, values },
    shell,
    headers: request.extra
  });
}

// ── Ejecución ──────────────────────────────────────────────────────────────

async function send(page, ctx) {
  const entry = entryFor(page, ctx.env);
  if (entry.loading) return;
  const token = getToken();
  const request = buildRequest(page, entry, ctx.env, token);
  if (request.errors.length) {
    entry.result = { kind: 'invalid', errors: request.errors };
    refresh(page, ctx);
    return;
  }
  const sent = {
    method: request.method,
    url: request.url,
    headers: request.headers.map(([name, value]) => [name, name === 'Authorization' ? `Bearer ${maskToken(token)}` : value]),
    body: request.bodyText === undefined ? undefined : maskSecrets(JSON.parse(request.bodyText)),
    hidden: request.sendsToken || /••••••/.test(JSON.stringify(maskSecrets(JSON.parse(request.bodyText ?? 'null')))),
    curl: {
      bash: curlFor(page, request, ctx.env, 'bash', token),
      powershell: curlFor(page, request, ctx.env, 'powershell', token)
    },
    curlShown: {
      bash: curlFor(page, request, ctx.env, 'bash', maskToken(token), true),
      powershell: curlFor(page, request, ctx.env, 'powershell', maskToken(token), true)
    }
  };
  if (entry.result?.blobUrl) URL.revokeObjectURL(entry.result.blobUrl);
  entry.result = null;
  entry.loading = true;
  entry.controller = new AbortController();
  entry.startedAt = performance.now();
  refresh(page, ctx);

  let result;
  try {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.bodyText,
      signal: entry.controller.signal,
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store'
    });
    const buffer = await response.arrayBuffer();
    const elapsed = performance.now() - entry.startedAt;
    const contentType = response.headers.get('content-type') || '';
    result = {
      kind: 'response',
      status: response.status,
      statusText: response.statusText || STATUS_TEXT[response.status] || '',
      ok: response.ok,
      elapsed,
      size: buffer.byteLength,
      contentType,
      headers: [...response.headers.entries()],
      at: new Date(),
      sent
    };
    if (!buffer.byteLength) {
      result.empty = true;
    } else if (!contentType || /json|text|xml|javascript|html/i.test(contentType)) {
      result.text = new TextDecoder().decode(buffer);
      try {
        result.json = JSON.parse(result.text);
        result.isJson = true;
      } catch {
        result.isJson = false;
      }
    } else {
      result.blobUrl = URL.createObjectURL(new Blob([buffer], { type: contentType }));
    }
    if (page.auth === 'none' && result.isJson && typeof result.json === 'string') {
      if (response.ok && looksLikeJwt(result.json)) {
        result.tokenReturned = true;
        result.captured = entry.capture;
      } else {
        result.noToken = true;
      }
    }
  } catch (error) {
    const elapsed = performance.now() - entry.startedAt;
    result = error.name === 'AbortError'
      ? { kind: 'aborted', elapsed, sent }
      : { kind: 'network', elapsed, message: error.message, sent };
  }
  entry.loading = false;
  entry.controller = null;
  entry.result = result;
  // Guardar el token vuelve a pintar toda la página: la respuesta ya tiene que estar en `entry`.
  if (result.captured) setToken(result.json, 'login');
  refresh(page, ctx);
}

// ── Vista ──────────────────────────────────────────────────────────────────

export function consoleView(page, ctx) {
  const entry = entryFor(page, ctx.env);
  const request = buildRequest(page, entry, ctx.env, getToken());
  return `
    <div class="console" data-console="${esc(page.id)}">
      <div class="cx-url">
        <span class="method ${esc(page.method.toLowerCase())}">${esc(page.method)}</span>
        <code class="cx-url-text">${esc(request.url)}</code>
      </div>
      ${authRow(page, entry)}
      ${paramSection('Parámetros de ruta', 'path', paramsIn(page, 'path'), entry)}
      ${paramSection('Parámetros de query', 'query', paramsIn(page, 'query'), entry)}
      ${headerSection(page, entry)}
      ${bodySection(page, entry)}
      <div class="cx-actions">
        ${entry.loading
          ? `<button type="button" class="cx-send cx-cancel" data-cx="cancel">Cancelar</button>`
          : `<button type="button" class="cx-send" data-cx="send">Enviar solicitud</button>`}
        <span class="cx-hint">Ctrl + Enter</span>
      </div>
      <div class="cx-result" aria-live="polite">${resultView(page, entry, ctx)}</div>
    </div>`;
}

function authRow(page, entry) {
  const session = getSession();
  if (page.auth === 'none') {
    // Solo el login devuelve un token que valga la pena guardar.
    if (!page.request || !('password' in page.request)) {
      return '<div class="cx-auth"><p>Esta operación no lleva token.</p></div>';
    }
    return `<div class="cx-auth">
      <p>Esta operación no lleva token.</p>
      <label class="cx-check"><input type="checkbox" data-cx="capture" ${entry.capture ? 'checked' : ''} />
        Guardar el token que devuelva para probar las demás operaciones</label>
    </div>`;
  }
  const optional = page.auth === 'optional';
  if (!session) {
    return `<div class="cx-auth ${optional ? '' : 'warn'}">
      <p>${optional
        ? 'Sin token. La operación acepta llamadas sin Bearer, pero el resultado cambia: revisá la documentación.'
        : 'Sin token. La API va a responder HTTP 401.'}</p>
      <button type="button" class="cx-link" data-cx="auth">Autorizar</button>
    </div>`;
  }
  const state = session.expired ? 'warn' : 'ok';
  const label = session.expired ? 'Token vencido' : 'Bearer';
  return `<div class="cx-auth ${state}">
    <p><strong>Authorization:</strong> ${esc(label)} <code>${esc(maskToken(session.token))}</code>${session.expiresAt ? ` <span class="cx-muted">· ${esc(relative(session.expiresAt))}</span>` : ''}</p>
    <div class="cx-auth-actions">
      ${optional ? `<label class="cx-check"><input type="checkbox" data-cx="send-auth" ${entry.sendAuth ? 'checked' : ''} /> Enviar</label>` : ''}
      <button type="button" class="cx-link" data-cx="auth">Cambiar</button>
    </div>
  </div>`;
}

function paramSection(title, location, parameters, entry) {
  if (!parameters.length) return '';
  return `<section class="cx-section">
    <h3>${esc(title)}</h3>
    ${parameters.map((parameter) => `
      <label class="cx-field" title="${esc(stripMarks(parameter.description))}">
        <span class="cx-label"><code>${esc(parameter.name)}</code> <em>${esc(parameter.type || 'string')} · ${esc(requiredLabel(parameter.required).toLowerCase())}</em></span>
        <input data-cx-param="${esc(location)}" data-name="${esc(parameter.name)}" value="${esc(entry[location][parameter.name] ?? '')}" placeholder="${location === 'path' ? 'Vacío: no se agrega a la ruta' : 'Vacío: no se envía'}" autocomplete="off" spellcheck="false" />
      </label>`).join('')}
  </section>`;
}

function headerSection(page, entry) {
  const usesAuth = page.auth !== 'none';
  return `<section class="cx-section">
    <h3>Headers</h3>
    <div class="cx-fixed"><code>Content-Type</code><span>application/json</span></div>
    ${usesAuth ? `<div class="cx-fixed"><code>Authorization</code><span>${!getToken() ? 'Sin token' : entry.sendAuth ? 'Bearer del token activo' : 'No se envía'}</span></div>` : ''}
    ${entry.headers.map((header, index) => `
      <div class="cx-header-row">
        <input aria-label="Nombre del header" placeholder="Nombre" data-cx-header="name" data-index="${index}" value="${esc(header.name)}" autocomplete="off" spellcheck="false" />
        <input aria-label="Valor del header" placeholder="Valor" data-cx-header="value" data-index="${index}" value="${esc(header.value)}" autocomplete="off" spellcheck="false" />
        <button type="button" class="cx-icon-btn" data-cx="remove-header" data-index="${index}" aria-label="Quitar header">✕</button>
      </div>`).join('')}
    <button type="button" class="cx-link" data-cx="add-header">+ Agregar header</button>
  </section>`;
}

function bodySection(page, entry) {
  if (page.request === undefined) {
    return `<section class="cx-section"><h3>Body</h3><p class="cx-muted">Esta operación no lleva body.</p></section>`;
  }
  const fields = bodyFields(page);
  const parsed = parseBody(entry.body);
  const view = fields ? entry.bodyView : 'json';
  return `<section class="cx-section">
    <div class="cx-section-head">
      <h3>Body</h3>
      <div class="cx-tools">
        ${fields ? `<div class="shell-switch cx-mini-switch">
          <button type="button" class="tab ${view === 'fields' ? 'active' : ''}" data-cx="view-fields" aria-pressed="${view === 'fields'}">Campos</button>
          <button type="button" class="tab ${view === 'json' ? 'active' : ''}" data-cx="view-json" aria-pressed="${view === 'json'}">JSON</button>
        </div>` : ''}
        <button type="button" class="cx-link" data-cx="reset-body" ${entry.edited ? '' : 'disabled'}>Restablecer</button>
      </div>
    </div>
    ${view === 'fields' ? fieldsView(fields, parsed, entry) : jsonView(entry, parsed)}
  </section>`;
}

function jsonView(entry, parsed) {
  const rows = Math.min(Math.max(entry.body.split('\n').length + 1, 4), 18);
  return `
    <textarea class="cx-body" data-cx-body rows="${rows}" spellcheck="false" autocomplete="off" aria-label="Body JSON">${esc(entry.body)}</textarea>
    <div class="cx-body-foot">
      <span class="cx-json-state ${parsed.ok ? 'ok' : 'err'}">${esc(jsonState(parsed))}</span>
      <button type="button" class="cx-link" data-cx="format">Formatear</button>
    </div>`;
}

function jsonState(parsed) {
  if (!parsed.ok) return `JSON inválido: ${parsed.message}`;
  if (parsed.empty) return 'Sin body: se envía vacío.';
  return 'JSON válido';
}

function fieldsView(fields, parsed, entry) {
  if (!parsed.ok || parsed.empty || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return `<p class="cx-muted">El body actual no es un objeto JSON plano. Corregilo en la pestaña JSON.</p>`;
  }
  const value = parsed.value;
  return `<div class="cx-fields">${fields.map((field) => {
    const current = value[field.key];
    const required = field.required === 'yes' ? ' <span class="cx-req" title="Obligatorio">*</span>' : '';
    const label = `<span class="cx-label"><code>${esc(field.key)}</code>${required} <em>${esc(field.type)}</em></span>`;
    let control;
    if (field.kind === 'boolean') {
      const selected = current === true ? 'true' : current === false ? 'false' : '';
      control = `<select data-cx-field="${esc(field.key)}">
        <option value="" ${selected === '' ? 'selected' : ''}>null</option>
        <option value="true" ${selected === 'true' ? 'selected' : ''}>true</option>
        <option value="false" ${selected === 'false' ? 'selected' : ''}>false</option>
      </select>`;
    } else {
      const text = current === null || current === undefined ? '' : String(current);
      const hidden = field.secret && !entry.reveal[field.key];
      control = `<div class="cx-input-wrap">
        <input data-cx-field="${esc(field.key)}" type="${hidden ? 'password' : 'text'}" value="${esc(text)}"
          ${field.kind === 'number' ? 'inputmode="decimal"' : ''} placeholder="${current === null ? 'null' : ''}"
          autocomplete="${field.secret ? 'current-password' : 'off'}" spellcheck="false" />
        ${field.secret ? `<button type="button" class="cx-icon-btn" data-cx="reveal" data-key="${esc(field.key)}" aria-label="${hidden ? 'Mostrar' : 'Ocultar'} ${esc(field.key)}">${hidden ? 'Ver' : 'Ocultar'}</button>` : ''}
      </div>`;
    }
    return `<label class="cx-field" title="${esc(stripMarks(field.description))}">${label}${control}</label>`;
  }).join('')}</div>`;
}

function resultView(page, entry, ctx) {
  if (entry.loading) {
    return `<div class="cx-status pending"><span class="cx-spinner" aria-hidden="true"></span><strong>Enviando…</strong><span class="cx-elapsed">0 ms</span></div>`;
  }
  const result = entry.result;
  if (!result) {
    return `<p class="cx-muted cx-empty">La respuesta aparece acá. La solicitud sale desde tu navegador hacia <code>${esc(host(ctx.env.values.baseUrl))}</code>.</p>`;
  }
  if (result.kind === 'invalid') {
    return notice('err', 'No se envió', result.errors.map(markText).join('<br />'));
  }
  if (result.kind === 'aborted') {
    return `${notice('warn', 'Cancelada', markText(`La solicitud se canceló a los ${ms(result.elapsed)}. Si la API ya la había recibido, puede haberla procesado.`))}${sentView(result.sent, ctx)}`;
  }
  if (result.kind === 'network') {
    return `${notice('err', 'Sin respuesta legible', markText(`El navegador no pudo leer la respuesta (${result.message}). Puede ser la red, la URL base, un certificado o una restricción de CORS. Probá el mismo pedido con el cURL de **Ejemplos de código**.`))}${sentView(result.sent, ctx)}`;
  }

  const tone = result.status >= 500 ? 'err' : result.status >= 400 ? 'warn' : 'ok';
  const hints = [];
  if (result.captured) hints.push(notice('ok', 'Token guardado', markText('Se va a enviar como `Authorization: Bearer` en las operaciones que lo usan. Lo podés ver o borrar en **Autorizar**.')));
  else if (result.tokenReturned) hints.push(notice('ok', 'Token recibido', markText('No se guardó porque desmarcaste la opción. Copialo desde la respuesta o cargalo en **Autorizar**.')));
  if (result.noToken) hints.push(notice('warn', 'Sin token', markText('La respuesta no es un JWT, así que el token guardado no cambió. Con credenciales incorrectas la API responde HTTP 200 con ese texto.')));
  if (result.status === 401) {
    hints.push(notice('warn', 'No autorizado', markText(getToken()
      ? 'La API rechazó el token: es inválido o venció. Volvé a pedir uno con Login.'
      : 'Falta el token. Pedilo con Login o pegalo en **Autorizar**.')));
  }
  if (result.ok && result.isJson && result.json && typeof result.json === 'object' && !Array.isArray(result.json) && result.json.success === false) {
    hints.push(notice('warn', 'Error de negocio', markText('HTTP 2xx con `success: false`. El detalle suele estar en `messages`.')));
  }
  if (result.status >= 500) hints.push(notice('err', 'Error del servidor', markText('Revisá el body enviado: un JSON ausente o con tipos incorrectos puede terminar en HTTP 500.')));

  return `
    <div class="cx-status ${tone}">
      <strong>${result.status} ${esc(result.statusText)}</strong>
      <span title="Tiempo total hasta leer el cuerpo">${ms(result.elapsed)}</span>
      <span>${bytes(result.size)}</span>
      <span class="cx-muted">${esc(result.at.toLocaleTimeString())}</span>
    </div>
    ${hints.join('')}
    ${bodyResult(result)}
    <details class="cx-details">
      <summary>Headers de respuesta (${result.headers.length})</summary>
      ${pairs(result.headers)}
      <p class="cx-muted">El navegador solo deja leer los headers que la API expone por CORS. El cURL muestra todos.</p>
    </details>
    ${sentView(result.sent, ctx)}`;
}

function bodyResult(result) {
  if (result.empty) return `<p class="cx-muted">Respuesta sin cuerpo.</p>`;
  if (result.blobUrl) {
    return `<p class="cx-muted">Respuesta binaria (${esc(result.contentType)}, ${bytes(result.size)}). <a href="${result.blobUrl}" download>Descargar</a></p>`;
  }
  const text = result.isJson ? pretty(result.json) : result.text;
  const shown = text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}\n…` : text;
  return `<section class="sample">
    <div class="sample-head"><span>Respuesta${result.isJson ? ' · JSON' : ''}</span><button type="button" class="copy-btn" data-copy="${encodeURIComponent(text)}">Copiar</button></div>
    <pre class="cx-pre">${result.isJson ? highlight(shown, 'json') : esc(shown)}</pre>
    ${text.length > MAX_BODY_CHARS ? `<p class="cx-muted">Se muestran los primeros ${MAX_BODY_CHARS.toLocaleString()} caracteres. Copiar copia todo.</p>` : ''}
  </section>`;
}

function sentView(sent, ctx) {
  if (!sent) return '';
  const shell = ctx.shell === 'powershell' ? 'powershell' : 'bash';
  return `<details class="cx-details">
    <summary>Solicitud enviada</summary>
    ${pairs([['Método', sent.method], ['URL', sent.url], ...sent.headers])}
    ${sent.body !== undefined ? `<pre class="cx-pre">${highlight(pretty(sent.body), 'json')}</pre>` : ''}
    <section class="sample">
      <div class="sample-head"><span>cURL · ${shell === 'powershell' ? 'PowerShell' : 'Bash'}</span><button type="button" class="copy-btn" data-copy="${encodeURIComponent(sent.curl[shell])}">Copiar</button></div>
      <pre>${highlight(sent.curlShown[shell], shell)}</pre>
    </section>
    ${sent.hidden ? '<p class="cx-muted">En pantalla el token y las contraseñas se ven tapados. El comando copiado los incluye completos.</p>' : ''}
  </details>`;
}

function pairs(list) {
  if (!list.length) return '<p class="cx-muted">Ninguno.</p>';
  return `<dl class="cx-pairs">${list.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join('')}</dl>`;
}

function notice(tone, title, html) {
  return `<div class="cx-notice ${tone}"><strong>${esc(title)}</strong><p>${html}</p></div>`;
}

/** `código` y **negrita** dentro de los avisos. */
function markText(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function stripMarks(text) {
  return String(text || '').replace(/`/g, '');
}

function ms(value) {
  return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
}

function bytes(value) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function host(url) {
  try { return new URL(url).host; } catch { return url; }
}

export function relative(timestamp) {
  const diff = timestamp - Date.now();
  const abs = Math.abs(diff);
  const minutes = Math.round(abs / 60000);
  let span;
  if (minutes < 60) span = `${minutes} min`;
  else if (minutes < 48 * 60) span = `${Math.round(minutes / 60)} h`;
  else span = `${Math.round(minutes / 1440)} días`;
  return diff >= 0 ? `vence en ${span}` : `venció hace ${span}`;
}

// ── Eventos ────────────────────────────────────────────────────────────────

const timers = new Map();

function refresh(page, ctx) {
  const node = document.querySelector(`.console[data-console="${CSS.escape(page.id)}"]`);
  if (!node) return;
  const scroller = node.closest('.examples');
  const top = scroller?.scrollTop;
  node.outerHTML = consoleView(page, ctx);
  if (scroller) scroller.scrollTop = top;
  bindConsole(page, ctx);
}

function updateUrl(page, entry, ctx) {
  const node = document.querySelector(`.console[data-console="${CSS.escape(page.id)}"] .cx-url-text`);
  if (node) node.textContent = buildRequest(page, entry, ctx.env, getToken()).url;
}

export function bindConsole(page, ctx) {
  const root = document.querySelector(`.console[data-console="${CSS.escape(page.id)}"]`);
  if (!root) return;
  const entry = entryFor(page, ctx.env);

  clearInterval(timers.get(page.id));
  if (entry.loading) {
    timers.set(page.id, setInterval(() => {
      const label = document.querySelector(`.console[data-console="${CSS.escape(page.id)}"] .cx-elapsed`);
      if (!label || !entry.loading) return clearInterval(timers.get(page.id));
      label.textContent = ms(performance.now() - entry.startedAt);
    }, 100));
  }

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send(page, ctx);
    }
  });

  root.querySelectorAll('[data-cx-param]').forEach((input) => input.addEventListener('input', () => {
    entry[input.dataset.cxParam][input.dataset.name] = input.value;
    updateUrl(page, entry, ctx);
  }));

  root.querySelectorAll('[data-cx-header]').forEach((input) => input.addEventListener('input', () => {
    entry.headers[Number(input.dataset.index)][input.dataset.cxHeader] = input.value;
  }));

  const body = root.querySelector('[data-cx-body]');
  body?.addEventListener('input', () => {
    entry.body = body.value;
    entry.edited = true;
    const parsed = parseBody(entry.body);
    const state = root.querySelector('.cx-json-state');
    if (state) {
      state.textContent = jsonState(parsed);
      state.className = `cx-json-state ${parsed.ok ? 'ok' : 'err'}`;
    }
    root.querySelector('[data-cx="reset-body"]')?.removeAttribute('disabled');
  });

  const fields = bodyFields(page) || [];
  root.querySelectorAll('[data-cx-field]').forEach((input) => {
    const field = fields.find((item) => item.key === input.dataset.cxField);
    const event = input.tagName === 'SELECT' ? 'change' : 'input';
    input.addEventListener(event, () => {
      const parsed = parseBody(entry.body);
      if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object') return;
      parsed.value[field.key] = coerce(input.value, field);
      entry.body = pretty(parsed.value);
      entry.edited = true;
      root.querySelector('[data-cx="reset-body"]')?.removeAttribute('disabled');
    });
  });

  root.querySelectorAll('[data-cx]').forEach((node) => {
    const action = node.dataset.cx;
    const event = node.type === 'checkbox' ? 'change' : 'click';
    node.addEventListener(event, () => {
      if (action === 'send') return send(page, ctx);
      if (action === 'cancel') return entry.controller?.abort();
      if (action === 'auth') return ctx.openAuth();
      if (action === 'capture') { entry.capture = node.checked; return undefined; }
      if (action === 'send-auth') entry.sendAuth = node.checked;
      if (action === 'add-header') entry.headers.push({ name: '', value: '' });
      if (action === 'remove-header') entry.headers.splice(Number(node.dataset.index), 1);
      if (action === 'view-fields') entry.bodyView = 'fields';
      if (action === 'view-json') entry.bodyView = 'json';
      if (action === 'reveal') entry.reveal[node.dataset.key] = !entry.reveal[node.dataset.key];
      if (action === 'reset-body') {
        entry.edited = false;
        entry.body = defaultBody(page, ctx.env);
      }
      if (action === 'format') {
        const parsed = parseBody(entry.body);
        if (parsed.ok && !parsed.empty) entry.body = pretty(parsed.value);
      }
      refresh(page, ctx);
      if (action === 'add-header') {
        const inputs = document.querySelectorAll(`.console[data-console="${CSS.escape(page.id)}"] [data-cx-header="name"]`);
        inputs[inputs.length - 1]?.focus();
      }
      return undefined;
    });
  });

  ctx.bindCopy(root);
}
