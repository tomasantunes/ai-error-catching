'use strict';

const SENSITIVE_KEY =
  /pass(word|wd|phrase)?|senha|secret|token|api[-_]?key|authorization|cookie|session|credential|private[-_]?key|card|cvv|cvc|iban|^pin$/i;
const MASK = '[REMOVIDO]';

function redactText(value) {
  return String(value ?? '')
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, `$1 ${MASK}`)
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, MASK)
    .replace(/\bsk-[\w-]{8,}/g, MASK)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]*:[^\s/@]+@/gi, `$1${MASK}@`)
    .replace(
      /(["']?\b[\w-]*(?:password|passwd|senha|secret|token|api[-_]?key)["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&}]+)/gi,
      `$1${MASK}`
    );
}

// Copia o valor sem dados sensíveis; limita a profundidade e o nº de elementos.
function redactObject(value, depth = 0) {
  if (typeof value === 'string') return truncate(redactText(value), 2000);
  if (typeof value === 'bigint') return String(value);
  if (value === null || typeof value !== 'object') return value;
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  if (value instanceof Date) return String(value);
  if (depth >= 5) return '[...]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactObject(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 50)
      .map(([k, v]) => [k, SENSITIVE_KEY.test(k) ? MASK : redactObject(v, depth + 1)])
  );
}

function redactUrl(originalUrl) {
  const [path, query] = splitOnce(String(originalUrl || '/'), '?');
  if (query === undefined) return path;
  const params = new URLSearchParams(query);
  for (const key of new Set(params.keys())) {
    if (SENSITIVE_KEY.test(key)) params.set(key, MASK);
  }
  return `${path}?${params}`;
}

function splitOnce(text, sep) {
  const i = text.indexOf(sep);
  return i < 0 ? [text, undefined] : [text.slice(0, i), text.slice(i + sep.length)];
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max)}\n[... truncado]` : text;
}

module.exports = { redactText, redactObject, redactUrl, splitOnce, truncate };
