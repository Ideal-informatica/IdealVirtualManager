import http from 'node:http';
import WebSocket from 'ws';
import { ProviderUnavailableError } from '@ivm/core';
import { connectPinned } from '@ivm/security';

export interface WebmksChannel { send(data: Uint8Array): void; close(): void }
export interface WebmksOptions {
  host: string; port: number; pin: string; ticket: string;
  onData: (data: Uint8Array) => void; onClose: (reason: string) => void; timeoutMs?: number;
}

async function attempt(o: WebmksOptions, protocols: string[] | undefined): Promise<WebmksChannel> {
  const socket = await connectPinned(o.host, o.port, o.pin, 10000); // pin conferido ANTES de enviar o ticket
  class OneShot extends http.Agent { override createConnection() { return socket; } }
  const agent = new OneShot({ keepAlive: true, maxSockets: 1 });
  const host = o.host.includes(':') ? `[${o.host}]` : o.host;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${host}:${o.port}/ticket/${encodeURIComponent(o.ticket)}`, protocols, {
      agent, perMessageDeflate: false, handshakeTimeout: o.timeoutMs ?? 10000, maxPayload: 64 * 1024 * 1024,
    });
    let opened = false;
    const cleanup = () => { agent.destroy(); socket.destroy(); };
    ws.on('open', () => {
      opened = true;
      resolve({
        send: (d) => { if (ws.readyState === WebSocket.OPEN) ws.send(d); },
        close: () => { try { ws.close(); } catch { /* já fechado */ } setTimeout(cleanup, 200); },
      });
    });
    ws.on('message', (data: WebSocket.RawData) => {
      const b = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      o.onData(new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
    });
    ws.on('close', (code, reason) => {
      cleanup();
      if (opened) o.onClose(`Console encerrado (${code}${reason.length ? `: ${reason.toString()}` : ''}).`);
      else reject(new ProviderUnavailableError('O ESXi fechou a conexão do console antes de abrir.'));
    });
    ws.on('error', (err) => {
      if (opened) { o.onClose(`Erro no console: ${err.message}`); return; }
      cleanup();
      reject(new ProviderUnavailableError(`Falha ao abrir o console: ${err.message}`, { cause: err }));
    });
  });
}

/** Abre o WebSocket do console WebMKS pelo túnel TLS com pin; tenta sem subprotocolo se o host não ecoar "binary". */
export async function openWebmksChannel(o: WebmksOptions): Promise<WebmksChannel> {
  try {
    return await attempt(o, ['binary']);
  } catch (e) {
    if (e instanceof Error && /subprotocol/i.test(e.message)) return attempt(o, undefined);
    throw e;
  }
}
