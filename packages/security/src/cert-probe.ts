import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import tls from 'node:tls';
import { ProviderUnavailableError, TimeoutError } from '@ivm/core';
import { sha256Fingerprint } from './tls';

export interface CertificateInfo {
  fingerprintSha256: string;
  /** SHA-1 é exibido apenas para conferência com o "thumbprint" mostrado por clientes VMware. */
  fingerprintSha1: string;
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  selfSigned: boolean;
}

const colon = (hex: string) => hex.toUpperCase().match(/.{2}/g)!.join(':');
const dn = (o: Record<string, string | string[] | undefined>) =>
  Object.entries(o).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('+') : v}`).join(', ');

/**
 * Somente LÊ o certificado apresentado pelo host para que o usuário o confirme.
 * Esta é a única exceção a `rejectUnauthorized` (junto de pinned-connect.ts) e NUNCA envia dados na conexão.
 */
export function probeCertificate(host: string, port: number, timeoutMs = 8000): Promise<CertificateInfo> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host, port, rejectUnauthorized: false, ...(isIP(host) ? {} : { servername: host }),
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new TimeoutError(`Tempo esgotado ao ler o certificado de ${host}:${port}.`));
    }, timeoutMs);
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate(false);
      socket.destroy();
      if (!cert?.raw) { reject(new ProviderUnavailableError('O host não apresentou certificado.')); return; }
      resolve({
        fingerprintSha256: sha256Fingerprint(cert.raw),
        fingerprintSha1: colon(createHash('sha1').update(cert.raw).digest('hex')),
        subject: dn(cert.subject as never), issuer: dn(cert.issuer as never),
        validFrom: cert.valid_from, validTo: cert.valid_to,
        selfSigned: dn(cert.subject as never) === dn(cert.issuer as never),
      });
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(new ProviderUnavailableError(`Não foi possível conectar a ${host}:${port}: ${err.message}`, { cause: err }));
    });
  });
}
