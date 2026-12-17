export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /password|passwd|passphrase|senha|secret|token|cookie|ticket|authorization|api[-_]?key|private[-_]?key|credential|sessionid/i;
const EXACT_SENSITIVE_KEYS = new Set(['pass', 'pwd', 'auth']);

const STRING_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, `$1 ${REDACTED}`],
  [/\b(PVEAPIToken)=\S+/gi, `$1=${REDACTED}`],
  [/\b(PVEAuthCookie|vmware_soap_session|vmware_client)=[^;\s]+/gi, `$1=${REDACTED}`],
  [
    /(password|passwd|pwd|senha|token|ticket|secret|api[_-]?key|sessionid|cookie|authorization)=([^&\s;"']+)/gi,
    `$1=${REDACTED}`,
  ],
];

export function redactString(input: string): string {
  let out = input;
  for (const [pattern, replacement] of STRING_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || EXACT_SENSITIVE_KEYS.has(key.toLowerCase());
}

/** Cópia profunda com segredos removidos. Seguro contra ciclos e profundidade excessiva. */
export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth > 8) return '[TRUNCATED]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) };
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1, seen));
  if (value instanceof Date) return value.toISOString();

  const result: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    result[key] = isSensitiveKey(key) ? REDACTED : redact(inner, depth + 1, seen);
  }
  return result;
}
