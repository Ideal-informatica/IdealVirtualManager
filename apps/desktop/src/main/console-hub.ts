import { randomUUID } from 'node:crypto';
import { PermissionError, ValidationError } from '@ivm/core';
import { openWebmksChannel, type WebmksChannel, type WebmksOptions } from '@ivm/provider-esxi';
import type { Logger } from '@ivm/security';
import type { ConsoleTicket } from '@ivm/service';
import { IPC_EVENTS, type ConsoleOpenDTO, type VmRef } from '@ivm/shared';

export interface SenderLike {
  send(channel: string, ...args: unknown[]): void;
  isDestroyed?(): boolean;
  startDrag?(item: { files: string[]; icon: string }): void;
}
export interface ConsoleService {
  acquireConsole(input: unknown): Promise<ConsoleTicket>;
  guestClipboard?(ref:VmRef,credentials:{username:string;password:string},action:'probe'|'read'|'write',contents?:string,signal?:AbortSignal):Promise<string>;
}

/**
 * Filtro do que o cliente envia ao host numa sessão SOMENTE LEITURA (RFB): deixa passar o handshake e os pedidos de tela,
 * descarta teclado (4), mouse (5) e área de transferência (6). Mensagem desconhecida => fecha a sessão (falha segura).
 */
export class RfbInputFilter {
  private buf = Buffer.alloc(0);
  private phase: 'version' | 'security' | 'vncauth' | 'init' | 'run' = 'version';
  /** devolve os bytes permitidos; `null` indica que a sessão deve ser encerrada. */
  push(data: Uint8Array): Uint8Array | null {
    this.buf = Buffer.concat([this.buf, data]);
    const out: Buffer[] = [];
    for (;;) {
      const b = this.buf;
      if (this.phase === 'version') { if (b.length < 12) break; out.push(b.subarray(0, 12)); this.buf = b.subarray(12); this.phase = 'security'; continue; }
      if (this.phase === 'security') { if (b.length < 1) break; out.push(b.subarray(0, 1)); this.phase = b[0] === 2 ? 'vncauth' : 'init'; this.buf = b.subarray(1); continue; }
      if (this.phase === 'vncauth') { if (b.length < 16) break; out.push(b.subarray(0, 16)); this.buf = b.subarray(16); this.phase = 'init'; continue; }
      if (this.phase === 'init') { if (b.length < 1) break; out.push(b.subarray(0, 1)); this.buf = b.subarray(1); this.phase = 'run'; continue; }
      if (b.length < 1) break;
      const t = b[0]!;
      let need: number;
      if (t === 0) need = 20; else if (t === 2) { if (b.length < 4) break; need = 4 + 4 * b.readUInt16BE(2); }
      else if (t === 3) need = 10; else if (t === 4) need = 8; else if (t === 5) need = 6;
      else if (t === 6) { if (b.length < 8) break; need = 8 + b.readUInt32BE(4); }
      else return null;
      if (b.length < need) break;
      if (t !== 4 && t !== 5 && t !== 6) out.push(b.subarray(0, need));
      this.buf = b.subarray(need);
    }
    return Buffer.concat(out);
  }
}

interface Session { chan: WebmksChannel; owner: SenderLike; filter: RfbInputFilter | null; ref: Partial<VmRef>; abort:AbortController; guest?:{username:string;password:string}; guestBusy?:boolean }

/** Sessões de console abertas pelo processo principal; o ticket nunca sai daqui nem vai para o log. */
export class ConsoleHub {
  private readonly sessions = new Map<string, Session>();
  constructor(
    private readonly service: ConsoleService, private readonly logger: Logger,
    private readonly open: (o: WebmksOptions) => Promise<WebmksChannel> = openWebmksChannel,
  ) {}

  async openSession(owner: SenderLike, input: unknown, authorized=()=>true): Promise<ConsoleOpenDTO> {
    const t = await this.service.acquireConsole(input);
    const id = randomUUID();
    const alive = () => !(owner.isDestroyed?.() ?? false) && authorized();
    const chan = await this.open({
      host: t.host, port: t.port, pin: t.pin, ticket: t.ticket,
      onData: (d) => { if (alive()) owner.send(IPC_EVENTS.consoleData, id, d); },
      onClose: (reason) => { this.sessions.get(id)?.abort.abort();this.sessions.delete(id); if (alive()) owner.send(IPC_EVENTS.consoleState, id, { closed: true, reason }); },
    });
    if (!alive()) { chan.close(); throw new Error('Janela do console encerrada.'); }
    const ref=(input??{}) as Partial<VmRef>;
    this.sessions.set(id, { chan, owner, ref:{connectionId:ref.connectionId,vmId:ref.vmId},abort:new AbortController(), filter: t.viewOnly ? new RfbInputFilter() : null });
    this.logger.info('console aberto', { sessionId: id, viewOnly: t.viewOnly });
    return { id, viewOnly: t.viewOnly, title: t.title };
  }

  /** No arbitrary guest commands or clipboard contents are accepted from the renderer.
   * The OS clipboard and the guest credentials stay in the main process. */
  async guestClipboard(owner:SenderLike,input:unknown,clipboard:{read():string|Promise<string>;write(text:string):void|Promise<void>},authorized:()=>boolean):Promise<null>{
    const p=input as Record<string,unknown>|null;
    const id=p?.['sessionId'];
    const s=typeof id==='string'?this.sessions.get(id):undefined;
    if(!s||s.owner!==owner||s.filter||!authorized()||s.ref.connectionId!==p?.['connectionId']||s.ref.vmId!==p?.['vmId']||
       typeof s.ref.connectionId!=='string'||typeof s.ref.vmId!=='string')
      throw new PermissionError('Clipboard do convidado: sessão não autorizada.');
    const still=()=>this.sessions.get(id as string)===s&&!s.abort.signal.aborted&&!(owner.isDestroyed?.()??false)&&authorized();
    const ref:VmRef={connectionId:s.ref.connectionId,vmId:s.ref.vmId};
    const action=p?.['action'];
    if(s.guestBusy)throw new ValidationError('Aguarde a operação de clipboard em andamento.');
    if(action==='disable'){s.guest=undefined;return null;}
    if(!this.service.guestClipboard)throw new ValidationError('Guest Operations indisponível.');
    if(action!=='enable'&&action!=='copy'&&action!=='paste')throw new ValidationError('Ação de clipboard inválida.');
    let creds=s.guest;
    if(action==='enable'){
      const username=p?.['username'],password=p?.['password'];
      // eslint-disable-next-line no-control-regex
      if(typeof username!=='string'||!username.trim()||username.length>256||typeof password!=='string'||!password||password.length>4096||/[\x00-\x1f\x7f]/.test(username+password))
        throw new ValidationError('Informe as credenciais válidas do usuário da VM.');
      creds={username,password};
    }
    if(!creds)throw new ValidationError('Conecte o clipboard pelo VMware Tools primeiro.');
    s.guestBusy=true;
    const signal=AbortSignal.any([s.abort.signal,AbortSignal.timeout(45000)]);
    try{
      if(action==='enable'){
        await this.service.guestClipboard(ref,creds,'probe',undefined,signal);
        if(!still())throw new PermissionError('O console não está mais ativo.');
        s.guest=creds;
      }else if(action==='copy'){
        const text=await this.service.guestClipboard(ref,creds,'read',undefined,signal);
        if(!still()||s.guest!==creds)throw new PermissionError('O console não está mais ativo.');
        if(text)await clipboard.write(text);
      }else{
        const text=await clipboard.read();
        if(!still()||s.guest!==creds)throw new PermissionError('O console não está mais ativo.');
        if(!text)throw new ValidationError('A área de transferência do PC está sem texto.');
        await this.service.guestClipboard(ref,creds,'write',text,signal);
        if(!still()||s.guest!==creds)throw new PermissionError('O console não está mais ativo.');
      }
      return null;
    }finally{s.guestBusy=false;}
  }

  send(owner: SenderLike, id: unknown, data: unknown): void {
    const s = typeof id === 'string' ? this.sessions.get(id) : undefined;
    if (!s || s.owner !== owner || !(data instanceof Uint8Array) || data.byteLength > 1024 * 1024) return;
    if (!s.filter) { s.chan.send(data); return; }
    const allowed = s.filter.push(data);
    if (allowed === null) { this.logger.warn('mensagem RFB desconhecida em sessão somente leitura; encerrando', { sessionId: id }); this.close(owner, id); return; }
    if (allowed.byteLength > 0) s.chan.send(allowed);
  }

  close(owner: SenderLike, id: unknown): void {
    const s = typeof id === 'string' ? this.sessions.get(id) : undefined;
    if (!s || s.owner !== owner) return;
    this.sessions.delete(id as string);
    s.abort.abort();s.guest=undefined;
    s.chan.close();
  }

  closeVm(owner:SenderLike,ref:VmRef):void { for(const [id,s] of this.sessions)if(s.owner===owner&&s.ref.connectionId===ref.connectionId&&s.ref.vmId===ref.vmId)this.close(owner,id); }

  closeOwner(owner: SenderLike): void { for (const [id,s] of this.sessions) if(s.owner===owner)this.close(owner,id); }

  closeAll(): void { for (const [id, s] of this.sessions) { this.sessions.delete(id); s.abort.abort();s.guest=undefined;s.chan.close(); } }
}
