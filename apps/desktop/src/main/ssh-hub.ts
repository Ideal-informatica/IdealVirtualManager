import { randomUUID } from 'node:crypto';
import { openShell, readSystemInfo, type ShellChannel, type ShellOptions } from '@ivm/ssh';
import type { Logger } from '@ivm/security';
import type { SshOpenPlan, SshSftpPlan } from '@ivm/service';
import { IPC_EVENTS, type SshOpenDTO, type SshMonitorDTO, type SshSystemInfoDTO } from '@ivm/shared';
import type { SenderLike } from './console-hub';

export interface SshPlanner {
  prepareOpen(input: unknown): Promise<SshOpenPlan>;
  prepareSystemInfo(input: unknown): Promise<SshSftpPlan>;
}
interface Session { chan: ShellChannel; owner: SenderLike }
const MAX_SESSIONS = 20;

/** Sessões de terminal SSH. Os segredos ficam só aqui no processo principal; o renderer recebe apenas bytes da tela. */
export class SshHub {
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly svc: SshPlanner, private readonly logger: Logger, private readonly open: (o: ShellOptions) => Promise<ShellChannel> = openShell) {}

  async openSession(owner: SenderLike, input: unknown): Promise<SshOpenDTO> {
    if (this.sessions.size >= MAX_SESSIONS) throw new Error('Limite de sessões SSH abertas atingido.');
    const plan = await this.svc.prepareOpen(input);
    const id = randomUUID();
    const alive = () => !(owner.isDestroyed?.() ?? false);
    const { title, ...conn } = plan;
    const chan = await this.open({
      ...conn,
      onData: (d) => { if (alive()) owner.send(IPC_EVENTS.sshData, id, d); },
      onClose: (reason) => { this.sessions.delete(id); if (alive()) owner.send(IPC_EVENTS.sshState, id, { closed: true, reason }); },
    });
    this.sessions.set(id, { chan, owner });
    this.logger.info('terminal SSH aberto', { sessionId: id, host: plan.host, user: plan.username });
    return { id, title };
  }
  async monitor(owner: SenderLike, id: unknown): Promise<SshMonitorDTO | null> {
    const session = this.own(owner, id);
    if (!session?.chan.monitor) return null;
    const sample = await session.chan.monitor();
    return this.own(owner, id) === session ? sample : null;
  }
  async getSystemInfo(input: unknown): Promise<SshSystemInfoDTO> {
    const plan = await this.svc.prepareSystemInfo(input);
    return readSystemInfo(plan);
  }

  private own(owner: SenderLike, id: unknown): Session | undefined { const s = typeof id === 'string' ? this.sessions.get(id) : undefined; return s && s.owner === owner ? s : undefined; }
  write(owner: SenderLike, id: unknown, data: unknown): void {
    const s = this.own(owner, id);
    if (!s || !(typeof data === 'string' || data instanceof Uint8Array) || (typeof data === 'string' ? data.length : data.byteLength) > 1024 * 1024) return;
    s.chan.write(data);
  }
  resize(owner: SenderLike, id: unknown, cols: unknown, rows: unknown): void {
    const s = this.own(owner, id);
    if (s && Number.isInteger(cols) && Number.isInteger(rows) && (cols as number) >= 10 && (cols as number) <= 500 && (rows as number) >= 3 && (rows as number) <= 300) s.chan.resize(cols as number, rows as number);
  }
  close(owner: SenderLike, id: unknown): void { const s = this.own(owner, id); if (!s) return; this.sessions.delete(id as string); s.chan.close(); }
  closeAll(): void { for (const [id, s] of this.sessions) { this.sessions.delete(id); s.chan.close(); } }
}
