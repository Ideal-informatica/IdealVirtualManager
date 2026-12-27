import { isIP } from 'node:net';
import tls from 'node:tls';
import { ProviderUnavailableError, TimeoutError, TlsTrustError } from '@ivm/core';
import { evaluateTrust, sha256Fingerprint } from './tls';

/**
 * Abre TLS com PIN por conexão: a impressão digital SHA-256 do certificado é comparada com a aceita
 * explicitamente pelo usuário ANTES de o chamador enviar qualquer byte (credenciais inclusive).
 * Não desativa a validação globalmente: sem fingerprint aceita a conexão é recusada.
 */
export function connectPinned(
  host: string, port: number, acceptedFingerprint: string | null, timeoutMs = 10000, highWaterMark?:number,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    if (!acceptedFingerprint) {
      reject(new TlsTrustError('Certificado ainda não confirmado. Verifique e confirme o certificado antes de conectar.'));
      return;
    }
    // Node accepts the stream highWaterMark option for TLS sockets, although
    // some @types/node versions do not declare it on ConnectionOptions.
    const options:tls.ConnectionOptions & {highWaterMark?:number} = {
      host, port, highWaterMark, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'],
      ...(isIP(host) ? {} : { servername: host }),
    };
    const socket = tls.connect(options);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new TimeoutError(`Tempo esgotado ao conectar a ${host}:${port}.`));
    }, timeoutMs);
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate(false);
      const decision = cert?.raw ? evaluateTrust(sha256Fingerprint(cert.raw), acceptedFingerprint) : null;
      if (decision?.status !== 'trusted') {
        socket.destroy();
        reject(new TlsTrustError('O certificado do host mudou desde a confirmação. Verifique e confirme novamente antes de continuar.'));
        return;
      }
      resolve(socket);
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(new ProviderUnavailableError(`Falha de conexão com ${host}:${port}: ${err.message}`, { cause: err }));
    });
  });
}
