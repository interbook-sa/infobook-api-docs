// Token de la consola "Probar". Vive en sessionStorage: sobrevive a recargar
// la pestaña y se borra al cerrarla. Nunca se guarda la contraseña.
const KEY = 'interbook-api-docs-session';
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
const listeners = new Set();

let current = read();

function read() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    return saved?.token ? saved : null;
  } catch {
    return null;
  }
}

function write() {
  try {
    if (current) sessionStorage.setItem(KEY, JSON.stringify(current));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Sin sessionStorage (modo privado estricto): el token queda solo en memoria.
  }
  for (const listener of listeners) listener(current);
}

export function looksLikeJwt(value) {
  return typeof value === 'string' && JWT.test(value.trim());
}

/** Lee el payload sin verificar la firma: solo sirve para mostrar el vencimiento. */
export function decodeJwt(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = part + '='.repeat((4 - (part.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/** Limpia lo que suele pegarse junto al token: comillas del JSON o el prefijo Bearer. */
export function normalizeToken(value) {
  return String(value ?? '')
    .trim()
    .replace(/^bearer\s+/i, '')
    .replace(/^"(.*)"$/s, '$1')
    .trim();
}

export function getSession() {
  if (!current) return null;
  const claims = decodeJwt(current.token);
  const exp = typeof claims?.exp === 'number' ? claims.exp * 1000 : null;
  return {
    token: current.token,
    source: current.source,
    savedAt: current.savedAt,
    subject: claims?.unique_name ?? claims?.sub ?? null,
    expiresAt: exp,
    expired: exp !== null && Date.now() >= exp,
    isJwt: looksLikeJwt(current.token)
  };
}

export function getToken() {
  return current?.token || '';
}

export function setToken(token, source = 'manual') {
  const clean = normalizeToken(token);
  current = clean ? { token: clean, source, savedAt: Date.now() } : null;
  write();
}

export function clearSession() {
  current = null;
  write();
}

export function onSessionChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function maskToken(token) {
  if (!token) return '';
  if (token.length <= 16) return '•'.repeat(token.length);
  return `${token.slice(0, 10)}…${token.slice(-6)}`;
}
