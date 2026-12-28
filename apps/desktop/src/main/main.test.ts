import { describe, expect, it, vi } from 'vitest';
import { createLogger } from '@ivm/security';
import { IPC_CHANNELS } from '@ivm/shared';
import { buildCsp } from './csp';
import { registerIpcHandlers, type IpcEventLike } from './ipc';
import { isTrustedSender } from './trusted-sender';
import { buildWebPreferences } from './window-options';

describe('janela segura', () => {
  it('isola contexto, desliga Node no renderer e ativa sandbox', () => {
    const p = buildWebPreferences('/x/preload.js');
    expect(p).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false });
    expect(p.preload).toBe('/x/preload.js');
  });
  it('CSP de produção não permite scripts inline nem rede externa', () => {
    const csp = buildCsp(false);
    expect(csp).toContain("script-src 'self'");
    expect(csp.split('; ').find((d) => d.startsWith('script-src'))).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(buildCsp(true)).toContain("ws://localhost");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("object-src 'none'");
  });
  it('só confia em file:// e na origem do servidor de dev', () => {
    expect(isTrustedSender('file:///app/out/renderer/index.html')).toBe(true);
    expect(isTrustedSender('https://evil.example')).toBe(false);
    expect(isTrustedSender(undefined)).toBe(false);
    expect(isTrustedSender('http://localhost:5173/x', 'http://localhost:5173')).toBe(true);
    expect(isTrustedSender('http://localhost:9999/', 'http://localhost:5173')).toBe(false);
  });
});

function harness() {
  const handlers = new Map<string, (e: IpcEventLike, p?: unknown) => unknown>();
  const logs: string[] = [];
  const service = {
    listConnections: vi.fn(() => []), createConnection: vi.fn(async () => { throw new Error('senha=hunter2 no banco'); }),
    updateConnection: vi.fn(), deleteConnection: vi.fn(), testConnection: vi.fn(), getInventory: vi.fn(), getDashboard: vi.fn(),
  };
  registerIpcHandlers({ handle: (c, l) => void handlers.set(c, l) }, service as never,
    createLogger((l) => logs.push(l)), (url) => isTrustedSender(url));
  return { handlers, logs, service };
}
const ok: IpcEventLike = { senderFrame: { url: 'file:///app/index.html' } };

describe('IPC', () => {
  it('registra exatamente os canais declarados', () => {
    const { handlers } = harness();
    expect([...handlers.keys()].sort()).toEqual(Object.values(IPC_CHANNELS).sort());
  });
  it('recusa remetente não confiável sem chamar o serviço', async () => {
    const { handlers, service } = harness();
    const res = await handlers.get(IPC_CHANNELS.connectionsList)!({ senderFrame: { url: 'https://evil.example' } });
    expect(res).toMatchObject({ ok: false, error: { code: 'PERMISSION' } });
    expect(service.listConnections).not.toHaveBeenCalled();
  });
  it('devolve dados em { ok: true }', async () => {
    const { handlers } = harness();
    expect(await handlers.get(IPC_CHANNELS.connectionsList)!(ok)).toEqual({ ok: true, data: [] });
  });
  it('erro inesperado não vaza detalhes ao renderer e é logado sem segredo', async () => {
    const { handlers, logs } = harness();
    const res = await handlers.get(IPC_CHANNELS.connectionsCreate)!(ok, {}) as { ok: boolean; error: { code: string; message: string } };
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('INTERNAL');
    expect(JSON.stringify(res)).not.toContain('hunter2');
    expect(logs.join('')).not.toContain('hunter2');
  });
});

import { ConsoleHub, RfbInputFilter } from './console-hub';

describe('filtro RFB (conexão somente leitura)', () => {
  const ver = Buffer.from('RFB 003.008\n');
  const handshake = Buffer.concat([ver, Buffer.from([1]), Buffer.from([1])]);
  it('deixa passar handshake e pedidos de tela; descarta teclado, mouse e área de transferência', () => {
    const f = new RfbInputFilter();
    const up = Buffer.from([3, 0, 0, 0, 0, 0, 1, 64, 0, 200]);
    const key = Buffer.from([4, 1, 0, 0, 0, 0, 0xff, 0x0d]);
    const ptr = Buffer.from([5, 1, 0, 10, 0, 20]);
    const cut = Buffer.concat([Buffer.from([6, 0, 0, 0, 0, 0, 0, 2]), Buffer.from('ab')]);
    const enc = Buffer.from([2, 0, 0, 1, 0, 0, 0, 0]);
    const out = Buffer.from(f.push(Buffer.concat([handshake, up, key, ptr, cut, enc]))!);
    expect(out.equals(Buffer.concat([handshake, up, enc]))).toBe(true);
  });
  it('remonta mensagens divididas em pedaços', () => {
    const f = new RfbInputFilter();
    f.push(handshake);
    const key = Buffer.from([4, 1, 0, 0, 0, 0, 0xff, 0x0d]);
    expect(f.push(key.subarray(0, 3))!.byteLength).toBe(0);
    expect(f.push(key.subarray(3))!.byteLength).toBe(0);
    const up = Buffer.from([3, 0, 0, 0, 0, 0, 1, 64, 0, 200]);
    expect(f.push(up.subarray(0, 4))!.byteLength).toBe(0);
    expect(f.push(up.subarray(4))!.byteLength).toBe(10);
  });
  it('tipo desconhecido: pede o encerramento (falha segura)', () => {
    const f = new RfbInputFilter(); f.push(handshake);
    expect(f.push(Buffer.from([127, 1, 2, 3]))).toBeNull();
  });
  it('autenticação VNC (tipo 2) consome os 16 bytes da resposta', () => {
    const f = new RfbInputFilter();
    const out = f.push(Buffer.concat([ver, Buffer.from([2]), Buffer.alloc(16, 7), Buffer.from([1]), Buffer.from([4, 1, 0, 0, 0, 0, 0, 65])]))!;
    expect(out.byteLength).toBe(12 + 1 + 16 + 1);
  });
});

describe('ConsoleHub', () => {
  const owner = () => { const sent: unknown[][] = []; return { sent, o: { send: (...a: unknown[]) => { sent.push(a); }, isDestroyed: () => false } }; };
  const mk = (viewOnly: boolean) => {
    const sentToHost: Uint8Array[] = []; let onClose: (r: string) => void = () => undefined; let closed = 0;
    const service = { guestClipboard:vi.fn(async()=> 'texto da VM\n'), acquireConsole: vi.fn(async () => ({ ticket: 'TICKET-SECRETO', host: 'h', port: 443, pin: 'AA', viewOnly, title: 'Lab' })) };
    const logs: string[] = [];
    const hub = new ConsoleHub(service, createLogger((l) => logs.push(l)), async (o) => { onClose = o.onClose; o.onData(new Uint8Array([1, 2, 3])); return { send: (d) => { sentToHost.push(d); }, close: () => { closed += 1; } }; });
    return { hub, service, sentToHost, logs, closeFromHost: (r: string) => onClose(r), closed: () => closed };
  };
  it('abre a sessão, repassa dados ao dono e NUNCA registra o ticket no log', async () => {
    const { hub, logs } = mk(false); const a = owner();
    const s = await hub.openSession(a.o, { connectionId: 'c', vmId: 'c:1' });
    expect(s).toMatchObject({ viewOnly: false, title: 'Lab' });
    expect(a.sent[0]).toEqual(['ivm:console:data', s.id, new Uint8Array([1, 2, 3])]);
    expect(logs.join('')).not.toContain('TICKET-SECRETO');
  });
  it('só o dono envia/fecha; entrada inválida ou gigante é ignorada', async () => {
    const { hub, sentToHost, closed } = mk(false); const a = owner(); const b = owner();
    const s = await hub.openSession(a.o, {});
    hub.send(b.o, s.id, new Uint8Array([9])); hub.send(a.o, s.id, 'texto'); hub.send(a.o, s.id, new Uint8Array(2 * 1024 * 1024)); hub.send(a.o, 'nao-existe', new Uint8Array([1]));
    expect(sentToHost).toHaveLength(0);
    hub.send(a.o, s.id, new Uint8Array([7])); expect(sentToHost).toHaveLength(1);
    hub.close(b.o, s.id); expect(closed()).toBe(0);
    hub.close(a.o, s.id); expect(closed()).toBe(1);
  });
  it('conexão somente leitura: teclado/mouse/clipboard não chegam ao host', async () => {
    const { hub, sentToHost } = mk(true); const a = owner();
    const s = await hub.openSession(a.o, {});
    hub.send(a.o, s.id, Buffer.concat([Buffer.from('RFB 003.008\n'), Buffer.from([1]), Buffer.from([1])]));
    hub.send(a.o, s.id, new Uint8Array([4, 1, 0, 0, 0, 0, 0, 65]));
    expect(Buffer.concat(sentToHost).length).toBe(14);
  });
  it('fecha somente consoles da VM retirada da janela e impede abrir após revogação', async()=>{
    const {hub,closed,sentToHost}=mk(false);const a=owner();
    const vm1={connectionId:'c',vmId:'c:1'},vm2={connectionId:'c',vmId:'c:2'};
    const s1=await hub.openSession(a.o,vm1),s2=await hub.openSession(a.o,vm2);
    hub.closeVm(a.o,vm1);expect(closed()).toBe(1);
    hub.send(a.o,s1.id,new Uint8Array([9]));hub.send(a.o,s2.id,new Uint8Array([8]));
    expect(sentToHost).toEqual([new Uint8Array([8])]);
    await expect(hub.openSession(a.o,vm1,()=>false)).rejects.toThrow(/encerrada/);
    expect(closed()).toBe(2);
  });
  it('clipboard Guest Tools exige proprietário, VM ativa e autenticação; texto só passa pelo processo principal',async()=>{
    const {hub,service,logs}=mk(false),a=owner(),b=owner();
    const ref={connectionId:'c',vmId:'c:1'},session=await hub.openSession(a.o,ref);
    const req={...ref,sessionId:session.id};const clip={read:vi.fn(()=> 'texto PC\r\n\t'),write:vi.fn()};
    const credentials={username:'guest',password:'SENHA-DA-VM'};
    await expect(hub.guestClipboard(a.o,{...req,action:'paste'},clip,()=>true)).rejects.toThrow(/primeiro/);
    await expect(hub.guestClipboard(b.o,{...req,action:'enable',...credentials},clip,()=>true)).rejects.toThrow(/autorizada/);
    await expect(hub.guestClipboard(a.o,{...req,action:'enable',...credentials},clip,()=>false)).rejects.toThrow(/autorizada/);
    expect(service.guestClipboard).not.toHaveBeenCalled();
    await hub.guestClipboard(a.o,{...req,action:'enable',...credentials},clip,()=>true);
    await hub.guestClipboard(a.o,{...req,action:'paste'},clip,()=>true);
    expect(service.guestClipboard).toHaveBeenLastCalledWith(ref,credentials,'write','texto PC\r\n\t',expect.any(AbortSignal));
    await hub.guestClipboard(a.o,{...req,action:'copy'},clip,()=>true);
    expect(clip.write).toHaveBeenCalledWith('texto da VM\n');
    expect(logs.join('')).not.toContain(credentials.password);
    await hub.guestClipboard(a.o,{...req,action:'disable'},clip,()=>true);
    await expect(hub.guestClipboard(a.o,{...req,action:'copy'},clip,()=>true)).rejects.toThrow(/primeiro/);
    hub.close(a.o,session.id);
    await expect(hub.guestClipboard(a.o,{...req,action:'copy'},clip,()=>true)).rejects.toThrow(/autorizada/);
  });
  it('Guest Tools não altera uma VM em modo somente leitura',async()=>{
    const {hub,service}=mk(true),a=owner(),ref={connectionId:'c',vmId:'c:1'};
    const session=await hub.openSession(a.o,ref);
    await expect(hub.guestClipboard(a.o,{...ref,sessionId:session.id,action:'enable',username:'guest',password:'test'}, {read:()=>'',write:vi.fn()},()=>true)).rejects.toThrow(/autorizada/);
    expect(service.guestClipboard).not.toHaveBeenCalled();
  });
  it('quando o host encerra, avisa o dono e esquece a sessão', async () => {
    const { hub, closeFromHost, sentToHost } = mk(false); const a = owner();
    const s = await hub.openSession(a.o, {});
    closeFromHost('Console encerrado (1000).');
    expect(a.sent.at(-1)).toEqual(['ivm:console:state', s.id, { closed: true, reason: 'Console encerrado (1000).' }]);
    hub.send(a.o, s.id, new Uint8Array([1])); expect(sentToHost).toHaveLength(0);
  });
});
