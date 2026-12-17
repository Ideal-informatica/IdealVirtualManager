import { createHash } from 'node:crypto';
import { TlsTrustError } from '@ivm/core';

/** Normaliza para `AA:BB:...` (SHA-256 = 32 bytes). */
export function normalizeFingerprint(input: string): string {
  const hex = input.replace(/[:\s-]/g, '').toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) {
    throw new TlsTrustError('Impressão digital inválida: esperado SHA-256 com 64 dígitos hexadecimais.');
  }
  return hex.match(/.{2}/g)!.join(':');
}

export function sha256Fingerprint(certificateDer: Uint8Array): string {
  return normalizeFingerprint(createHash('sha256').update(certificateDer).digest('hex'));
}

export type TrustDecision =
  | { status: 'trusted' }
  | { status: 'pending'; presented: string }
  | { status: 'changed'; presented: string; expected: string };

/**
 * Decide a confiança POR CONEXÃO. Sem impressão aceita => pendente (exige aceite explícito do usuário).
 * Impressão diferente da aceita => alterada (nunca aceitar silenciosamente).
 */
export function evaluateTrust(presentedFingerprint: string, acceptedFingerprint: string | null): TrustDecision {
  const presented = normalizeFingerprint(presentedFingerprint);
  if (acceptedFingerprint === null) return { status: 'pending', presented };
  const expected = normalizeFingerprint(acceptedFingerprint);
  return presented === expected ? { status: 'trusted' } : { status: 'changed', presented, expected };
}
