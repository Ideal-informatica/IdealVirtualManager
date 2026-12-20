import { Socket } from 'node:net';
import type { SshAvailability, SshProfileDTO } from '@ivm/shared';

// Só lê a identificação enviada pelo SSH. Nunca envia login, chave ou comando.
function checkEndpoint(host: string, port: number): Promise<SshAvailability> {
  return new Promise(resolve => {
    const socket = new Socket();
    let connected = false, banner = '';
    const finish = (status: SshAvailability) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(status);
    };
    const timer = setTimeout(() => finish(connected ? 'unknown' : 'offline'), 3000);
    socket.once('connect', () => { connected = true; });
    socket.once('error', (err: NodeJS.ErrnoException) => {
      const unreachable = ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'];
      finish(!connected && unreachable.includes(err.code ?? '') ? 'offline' : 'unknown');
    });
    socket.once('end', () => finish('unknown'));
    socket.on('data', (chunk: Buffer) => {
      banner += chunk.toString('ascii', 0, 4096 - banner.length);
      if (/(?:^|\n)SSH-(?:2\.0|1\.99)-[^\r\n]+\r?\n/.test(banner)) finish('online');
      else if (banner.length >= 4096) finish('unknown');
    });
    try { socket.connect(port, host); } catch { finish('unknown'); }
  });
}

export function createAvailabilityCheck() {
  const pending = new Map<string, Promise<SshAvailability>>();
  return (profiles: readonly SshProfileDTO[], id: unknown): Promise<SshAvailability> => {
    const profile = profiles.find(item => item.id === id);
    if (!profile) return Promise.resolve('unknown');
    const { host, port } = profile;
    const key = JSON.stringify([host, port]);
    const existing = pending.get(key);
    if (existing) return existing;
    const task = checkEndpoint(host, port);
    pending.set(key, task);
    void task.finally(() => setTimeout(() => pending.delete(key), 2000).unref());
    return task;
  };
}
