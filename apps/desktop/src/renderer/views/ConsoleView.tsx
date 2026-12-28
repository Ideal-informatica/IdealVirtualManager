import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import type { ConsoleEvent } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog } from '../components';

/** Canal que o noVNC espera (parece um WebSocket), ligado ao processo principal por IPC. */
class IpcChannel {
  binaryType = 'arraybuffer'; protocol = 'binary'; readyState: number = 1;
  onopen: (() => void) | null = null; onclose: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  constructor(private readonly id: string) {}
  send(data: ArrayLike<number> | ArrayBuffer): void { window.ivm.sendConsole(this.id, data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data)); } // copia: o noVNC reutiliza o buffer
  close(): void { this.readyState = 3; window.ivm.closeConsole(this.id); }
  deliver(d: Uint8Array): void { this.onmessage?.({ data: d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer }); }
  remoteClosed(): void { this.readyState = 3; this.onclose?.({}); }
}

interface Props {
  connectionId: string; vmId: string; vmName: string; powered: boolean; clipboardEnabled: boolean; canEdit: boolean;
  onClipboardEnabled: () => void; onNotice: (m: string) => void; onError: (m: string | null) => void;
}
type Status = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';

export function ConsoleView({ connectionId, vmId, vmName, powered, clipboardEnabled, canEdit, onClipboardEnabled, onNotice, onError }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const rfb = useRef<RFB | null>(null);
  const chan = useRef<IpcChannel | null>(null);
  const sessionId = useRef<string | null>(null);
  const generation=useRef(0);
  const off = useRef<(() => void) | null>(null);
  const last = useRef<string>(''); // último texto sincronizado (evita eco PC ⇄ VM)
  const [status, setStatus] = useState<Status>('idle');
  const [info, setInfo] = useState('');
  const [fit, setFit] = useState(true);
  const [viewOnly, setViewOnly] = useState(false);
  const [askClip, setAskClip] = useState(false);

  const stop = useCallback(() => {
    generation.current++;
    off.current?.(); off.current = null;
    try { rfb.current?.disconnect(); } catch { /* já desconectado */ }
    rfb.current = null;
    if (sessionId.current) window.ivm.closeConsole(sessionId.current);
    sessionId.current = null; chan.current = null;
  }, []);

  const pasteToVm = useCallback(async (force = false) => {
    if (!rfb.current || !clipboardEnabled || rfb.current.viewOnly) return;
    const r = await window.ivm.readClipboard();
    if (!r.ok || !r.data || (!force && r.data === last.current)) return;
    last.current = r.data; rfb.current.clipboardPasteFrom(r.data);
    if (force) onNotice('Texto do PC enviado à área de transferência da VM.');
  }, [onNotice,clipboardEnabled]);

  const start = useCallback(async () => {
    stop(); const attempt=generation.current; setStatus('connecting'); setInfo('Pedindo o console ao ESXi…'); onError(null);
    try {
      // assina ANTES de abrir: o host manda a versão RFB logo ao conectar e esse evento não pode se perder
      const early: ConsoleEvent[] = []; let current: ((ev: ConsoleEvent) => void) | null = null;
      off.current = window.ivm.onConsoleEvent((ev) => { if (current) current(ev); else early.push(ev); });
      const s = await unwrap(window.ivm.openConsole({ connectionId, vmId }));
      if(attempt!==generation.current||!box.current){window.ivm.closeConsole(s.id);return;}
      sessionId.current = s.id; setViewOnly(s.viewOnly);
      const ch = new IpcChannel(s.id); chan.current = ch;
      const r = new RFB(box.current!, ch, { shared: true });
      r.scaleViewport = fit; r.viewOnly = s.viewOnly; r.focusOnClick = true; r.showDotCursor = true;
      r.addEventListener('connect', () => { setStatus('connected'); setInfo(s.viewOnly ? 'Somente visualização (conexão em modo somente leitura).' : 'Conectado.'); r.focus(); });
      r.addEventListener('disconnect', () => { setStatus((x) => (x === 'error' ? x : 'closed')); setInfo((x) => x || 'Console desconectado.'); });
      r.addEventListener('securityfailure', () => { setStatus('error'); setInfo('Falha de segurança ao abrir o console.'); });
      r.addEventListener('clipboard', (e) => {
        if(s.viewOnly||!clipboardEnabled)return;
        const text = (e as CustomEvent<{ text: string }>).detail.text;
        last.current = text; void window.ivm.writeClipboard(text); onNotice('Texto copiado da VM para a área de transferência do PC.');
      });
      rfb.current = r;
      current = (ev) => {
        if (ev.id !== s.id) return;
        if (ev.type === 'data') ch.deliver(ev.data); else { setInfo(ev.reason || 'Console encerrado.'); ch.remoteClosed(); }
      };
      early.filter((e) => e.id === s.id).forEach(current);
    } catch (e) { if(attempt===generation.current){setStatus('error'); setInfo(errorMessage(e)); stop();} }
  }, [connectionId, vmId, fit, stop, onError, onNotice,clipboardEnabled]);

  // reconecta só quando muda a VM/estado de energia (start/stop são estáveis o bastante)
  useEffect(() => { if (powered) void start(); return stop; }, [powered, connectionId, vmId]);
  useEffect(() => { if (rfb.current) rfb.current.scaleViewport = fit; }, [fit]);
  // PC → VM: ao focar o console (e ao voltar para a janela) envia o texto novo da área de transferência do PC
  useEffect(() => {
    const el = box.current; const onFocus = () => void pasteToVm();
    el?.addEventListener('focusin', onFocus); window.addEventListener('focus', onFocus);
    return () => { el?.removeEventListener('focusin', onFocus); window.removeEventListener('focus', onFocus); };
  }, [pasteToVm]);

  if (!powered) return <div className="console-empty" role="status"><p>A VM <strong>{vmName}</strong> está desligada. Ligue-a para abrir o console.</p></div>;

  return (
    <div className="console">
      <div className="console-bar" role="toolbar" aria-label="Barra do console">
        <span className={`badge badge-${status === 'connected' ? 'connected' : status === 'error' ? 'error' : 'connecting'}`}>{status === 'connected' ? 'Conectado' : status === 'connecting' ? 'Conectando' : status === 'error' ? 'Erro' : 'Desconectado'}</span>
        <button disabled={status === 'connecting'} onClick={() => void start()}>{status === 'connected' ? 'Reconectar' : 'Conectar'}</button>
        <button disabled={status !== 'connected' || viewOnly} onClick={() => rfb.current?.sendCtrlAltDel()}>Ctrl+Alt+Del</button>
        <button disabled={status !== 'connected' || viewOnly || !clipboardEnabled} onClick={() => void pasteToVm(true)} title="Envia o texto da área de transferência do PC para a VM">Colar do PC na VM</button>
        <label className="check"><input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} /> Ajustar à janela</label>
        <button onClick={() => void box.current?.requestFullscreen?.()}>Tela cheia</button>
        <button disabled={status !== 'connected'} onClick={stop}>Desconectar</button>
        <span className="muted">{info}</span>
      </div>
      {!clipboardEnabled && (
        <p className="warn" role="note">
          Copiar/colar entre o PC e esta VM está <strong>desabilitado</strong> (padrão do ESXi). Para usar, é preciso habilitar na VM, reiniciá-la e ter o VMware Tools/open-vm-tools no sistema convidado.{' '}
          {canEdit && <button onClick={() => setAskClip(true)}>Habilitar copiar/colar</button>}
        </p>
      )}
      {clipboardEnabled && <p className="muted">Copiar/colar habilitado: o que você copia na VM vai para o PC automaticamente; ao clicar no console, o texto copiado no PC é enviado à VM.</p>}
      <div className="console-screen" ref={box} tabIndex={-1} aria-label="Tela da máquina virtual" />
      {askClip && (
        <ConfirmDialog title="Habilitar copiar/colar nesta VM?" confirmLabel="Habilitar"
          summary={[['Máquina virtual', vmName], ['O que muda', 'isolation.tools.copy/paste.disable = FALSE no arquivo da VM'], ['Atenção', 'Vale após reiniciar (desligar e ligar) a VM. Reduz o isolamento entre a VM e o PC de quem acessa o console.']]}
          onCancel={() => setAskClip(false)} onConfirm={() => { setAskClip(false); onClipboardEnabled(); }} />
      )}
    </div>
  );
}

