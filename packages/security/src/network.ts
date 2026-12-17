import { isIPv4, isIPv6 } from 'node:net';
import { ValidationError } from '@ivm/core';

const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

export interface Destination { host: string; port: number }

function blockedIPv4(ip: string): string | null {
  const [a = 0, b = 0] = ip.split('.').map(Number);
  if (ip === '0.0.0.0') return 'endereço não especificado';
  if (ip === '255.255.255.255') return 'endereço de broadcast';
  if (a === 169 && b === 254) return 'faixa link-local/metadados de nuvem (169.254.0.0/16)';
  if (a >= 224 && a <= 239) return 'faixa multicast';
  return null;
}

/**
 * Valida o destino de uma conexão (mitigação de SSRF): apenas hostname ou IP literal,
 * sem esquema, caminho, credenciais ou espaços; porta inteira 1–65535.
 * Loopback e redes privadas são permitidos (laboratório e Workstation local).
 */
export function validateDestination(rawHost: unknown, rawPort: unknown): Destination {
  if (typeof rawHost !== 'string') throw new ValidationError('Endereço do host é obrigatório.');
  let host = rawHost.trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host.length === 0) throw new ValidationError('Endereço do host é obrigatório.');
  if (/[\s/\\@?#]/.test(host)) {
    throw new ValidationError('Informe apenas o nome ou IP do host, sem protocolo, caminho ou credenciais.');
  }

  if (isIPv4(host)) {
    const reason = blockedIPv4(host);
    if (reason) throw new ValidationError(`Destino bloqueado: ${reason}.`);
  } else if (isIPv6(host)) {
    const lower = host.toLowerCase();
    if (lower === '::' || lower.startsWith('fe80:') || lower.startsWith('ff')) {
      throw new ValidationError('Destino bloqueado: endereço IPv6 não especificado, link-local ou multicast.');
    }
  } else {
    if (/^[0-9.]+$/.test(host)) throw new ValidationError('Endereço IPv4 inválido.');
    if (!HOSTNAME.test(host)) throw new ValidationError('Nome de host inválido.');
  }

  const port = typeof rawPort === 'string' && /^\d+$/.test(rawPort) ? Number(rawPort) : rawPort;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ValidationError('Porta inválida: use um inteiro entre 1 e 65535.');
  }
  return { host: host.toLowerCase(), port };
}
