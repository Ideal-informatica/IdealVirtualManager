import { XMLParser } from 'fast-xml-parser';

export type Xml = Record<string, unknown>;

/** Referências SOAP são identificadores opacos; tarefas HostAgent incluem o objeto, o método e a sequência. */
export const isMoRef = (value: unknown): boolean => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,512}$/.test(value);

/** HostAgent returns a session-scoped HttpNfcLease, e.g. session[UUID]UUID (81 chars).
 * Keep the value opaque and round-trip it unchanged. Only this server-issued lease
 * accepts the bracketed form; other datastore/VM/task identifiers stay restricted. */
export const isNfcLeaseRef = (value: unknown): boolean =>
  isMoRef(value) || (typeof value === 'string' && value.length <= 512 &&
    /^session\[[A-Za-z0-9._:-]+\][A-Za-z0-9._:-]+$/.test(value));


export const esc = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true,
  parseTagValue: false, parseAttributeValue: false, trimValues: true,
});
export const parseXml = (xml: string): Xml => parser.parse(xml) as Xml;

export const isObj = (v: unknown): v is Xml => typeof v === 'object' && v !== null && !Array.isArray(v);
export const asArray = <T>(x: T | T[] | undefined | null): T[] => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);

export function text(n: unknown): string | undefined {
  if (n === undefined || n === null) return undefined;
  if (typeof n === 'string') return n;
  if (isObj(n) && n['#text'] !== undefined) return String(n['#text']);
  return undefined;
}

export function get(n: unknown, ...path: string[]): unknown {
  let cur: unknown = n;
  for (const key of path) {
    if (!isObj(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}
export const str = (n: unknown, ...path: string[]): string | undefined => text(get(n, ...path));

/** Primeira ocorrência de uma chave em qualquer profundidade. */
export function deepFind(n: unknown, key: string): unknown {
  if (Array.isArray(n)) { for (const i of n) { const r = deepFind(i, key); if (r !== undefined) return r; } return undefined; }
  if (!isObj(n)) return undefined;
  if (key in n) return n[key];
  for (const v of Object.values(n)) { const r = deepFind(v, key); if (r !== undefined) return r; }
  return undefined;
}
