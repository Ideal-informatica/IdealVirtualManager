import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import type { ConsoleEvent } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog } from '../components';
import { VmIcon, VmIconButton } from '../vm-icons';
import { ConsoleRfbCompatibility, consoleTextKeys } from './console-rfb';

/** Canal que o noVNC espera (parece um WebSocket), ligado ao processo principal por IPC. */
class IpcChannel {
  binaryType = 'arraybuffer'; protocol = 'binary'; readyState: number = 1;
  onopen: (() => void) | null = null; onclose: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  private readonly compatibility=new ConsoleRfbCompatibility();
  constructor(private readonly id: string) {}
  send(data: ArrayLike<number> | ArrayBuffer): void { window.ivm.sendConsole(this.id, this.compatibility.outgoing(new Uint8Array(data instanceof ArrayBuffer ? new Uint8Array(data) : data))); } // copia: o noVNC reutiliza o buffer
  close(): void { this.readyState = 3; window.ivm.closeConsole(this.id); }
  deliver(d: Uint8Array): void { this.onmessage?.({ data: d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer }); }
  remoteClosed(): void { this.readyState = 3; this.onclose?.({}); }
}

interface Props {
  connectionId: string; vmId: string; vmName: string; powered: boolean; clipboardEnabled: boolean; canEdit: boolean;
  active?: boolean; onClipboardEnabled: () => void; onNotice: (m: string) => void; onError: (m: string | null) => void;
}
// noVNC 1.7 exposes these documented members, missing in its bundled TS declaration.
type ConsoleRfb = RFB & {sendKey(keysym:number,code:string,down?:boolean):void;qualityLevel:number};
type Status = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';

export function ConsoleView({ connectionId, vmId, vmName, powered, clipboardEnabled, canEdit, active=true, onClipboardEnabled, onNotice, onError }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const surface=useRef<HTMLDivElement>(null);
  const activeRef=useRef(active);
  const ready=useRef(false);
  const pasteEpoch=useRef(0);
  const fullRef=useRef(false);
  const fullPending=useRef(false);
  const [fullscreen,setFullscreen]=useState(false);
  const [typing,setTyping]=useState(false);
  const [askPaste,setAskPaste]=useState<{keys:number[];session:ConsoleRfb;epoch:number}|null>(null);
  const rfb = useRef<ConsoleRfb | null>(null);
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
    generation.current++; pasteEpoch.current++; ready.current=false; last.current='';
    off.current?.(); off.current = null;
    try { rfb.current?.disconnect(); } catch { /* já desconectado */ }
    rfb.current = null;
    if (sessionId.current) window.ivm.closeConsole(sessionId.current);
    sessionId.current = null; chan.current = null;
  }, []);

  const currentInput = useCallback((r: ConsoleRfb, epoch: number) =>
    activeRef.current && ready.current && rfb.current===r && !r.viewOnly && pasteEpoch.current===epoch, []);
  const syncClipboard = useCallback(async (force=false) => {
    const r=rfb.current,epoch=pasteEpoch.current;
    if(!r||!clipboardEnabled||!currentInput(r,epoch))return;
    const result=await window.ivm.readClipboard();
    if(!result.ok||!result.data||(!force&&result.data===last.current)||!currentInput(r,epoch))return;
    last.current=result.data;r.clipboardPasteFrom(result.data);
  },[clipboardEnabled,currentInput]);

  const typeText = useCallback(async (request:{keys:number[];session:ConsoleRfb;epoch:number})=>{
    const {keys,session,epoch}=request;
    if(!currentInput(session,epoch))return;
    setTyping(true);
    try{
      session.focus();
      for(let i=0;i<keys.length;i++){
        if(!currentInput(session,epoch))break;
        session.sendKey(keys[i]!, '');
        if((i+1)%16===0)await new Promise<void>(resolve=>setTimeout(resolve,25));
      }
    }finally{setTyping(false);}
  },[currentInput]);

  const pasteToVm = useCallback(async ()=>{
    const session=rfb.current,epoch=pasteEpoch.current;
    if(!session||!clipboardEnabled||!currentInput(session,epoch)||typing)return;
    try{
      const result=await unwrap(window.ivm.readClipboard());
      if(!result||!currentInput(session,epoch))return;
      const keys=consoleTextKeys(result);
      // Mantém o clipboard nativo para Ctrl+V, mas o botão também funciona sem agente no convidado.
      last.current=result;session.clipboardPasteFrom(result);
      const request={keys,session,epoch};
      if(/[\r\n\t]/.test(result))setAskPaste(request);
      else await typeText(request);
    }catch(e){onError(errorMessage(e));}
  },[clipboardEnabled,currentInput,onError,typeText,typing]);

  const toggleFullscreen=useCallback(async()=>{
    if(fullPending.current)return;
    fullPending.current=true;const enabled=!fullRef.current;
    try{
      if(window.ivm.setConsoleFullscreen)await unwrap(window.ivm.setConsoleFullscreen(enabled));
      else if(enabled){if(!surface.current?.requestFullscreen)throw new Error('Tela cheia indisponível.');await surface.current.requestFullscreen();}
      else if(document.fullscreenElement)await document.exitFullscreen();
      if(!surface.current&&enabled){if(window.ivm.setConsoleFullscreen)void window.ivm.setConsoleFullscreen(false);return;}
      fullRef.current=enabled;setFullscreen(enabled);
    }catch(e){onError(errorMessage(e));}finally{fullPending.current=false;}
  },[onError]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(fullRef.current&&e.key==='Escape'){e.preventDefault();e.stopPropagation();void toggleFullscreen();}};
    const changed=()=>{if(!window.ivm.setConsoleFullscreen&&!document.fullscreenElement){fullRef.current=false;setFullscreen(false);}};
    window.addEventListener('keydown',key,true);document.addEventListener('fullscreenchange',changed);
    return()=>{window.removeEventListener('keydown',key,true);document.removeEventListener('fullscreenchange',changed);};
  },[toggleFullscreen]);
  useEffect(()=>()=>{if(fullRef.current){fullRef.current=false;if(window.ivm.setConsoleFullscreen)void window.ivm.setConsoleFullscreen(false);else if(document.fullscreenElement===surface.current)void document.exitFullscreen();}},[]);
  useEffect(()=>{
    activeRef.current=active;
    if(!active){pasteEpoch.current++;setAskPaste(null);rfb.current?.blur();if(fullRef.current)void toggleFullscreen();}
    else if(ready.current){rfb.current?.focus();void syncClipboard();}
  },[active,syncClipboard,toggleFullscreen]);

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
      const r = new RFB(box.current!, ch, { shared: true }) as ConsoleRfb;
      r.scaleViewport = fit; r.viewOnly = s.viewOnly; r.focusOnClick = true; r.showDotCursor = true; r.qualityLevel=9;
      r.addEventListener('connect', () => { if(attempt!==generation.current)return; ready.current=true; setStatus('connected'); setInfo(s.viewOnly ? 'Somente visualização (conexão em modo somente leitura).' : 'Conectado.'); if(activeRef.current)r.focus(); });
      r.addEventListener('disconnect', () => { if (attempt !== generation.current) return; ready.current=false; pasteEpoch.current++; setStatus((x) => (x === 'error' ? x : 'closed')); setInfo((x) => !x || x === 'Conectado.' || x.startsWith('Somente visualização') ? 'Console desconectado.' : x); });
      r.addEventListener('securityfailure', () => { setStatus('error'); setInfo('Falha de segurança ao abrir o console.'); });
      r.addEventListener('clipboard', (e) => {
        if(s.viewOnly||!clipboardEnabled||!activeRef.current||attempt!==generation.current)return;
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
    const el = box.current; const onFocus = () => void syncClipboard();
    el?.addEventListener('focusin', onFocus);el?.addEventListener('pointerdown',onFocus);window.addEventListener('focus', onFocus);
    return () => { el?.removeEventListener('focusin', onFocus);el?.removeEventListener('pointerdown',onFocus);window.removeEventListener('focus', onFocus); };
  }, [syncClipboard]);

  if (!powered) return <div className="console-empty" role="status"><p>A VM <strong>{vmName}</strong> está desligada. Ligue-a para abrir o console.</p></div>;

  const statusLabel = status === 'connected' ? (viewOnly ? 'Conectado (somente visualização)' : 'Conectado')
    : status === 'connecting' ? 'Conectando' : status === 'error' ? 'Erro de conexão' : 'Desconectado';
  const statusIcon = status === 'connected' ? (viewOnly ? 'lock' : 'checkCircle')
    : status === 'connecting' ? 'clock' : status === 'error' ? 'warning' : 'disconnect';

  return (
    <div className={'console'+(fullscreen?' console-fullscreen':'')} ref={surface}>
      <div className="console-bar" role="toolbar" aria-label="Barra do console">
        <span className={`console-status console-status-${status}`} role="status" aria-label={statusLabel} title={info && status !== 'connected' ? `${statusLabel}: ${info}` : statusLabel}>
          <VmIcon icon={statusIcon} size={19} />
        </span>
        <VmIconButton icon={status === 'connected' ? 'restart' : 'connect'} label={status === 'connected' ? 'Reconectar' : 'Conectar'} disabled={status === 'connecting'} onClick={() => void start()} />
        <VmIconButton icon="keyboard" label="Ctrl+Alt+Del" disabled={status !== 'connected' || viewOnly} onClick={() => rfb.current?.sendCtrlAltDel()} />
        <VmIconButton icon="clipboard" label="Colar do PC na VM" disabled={status !== 'connected' || viewOnly || !clipboardEnabled || typing} onClick={() => void pasteToVm()} />
        <VmIconButton icon="clipboardSync" label="Sincronizar área de transferência" disabled={status !== 'connected' || viewOnly || !clipboardEnabled} onClick={() => void syncClipboard(true)} />
        <VmIconButton icon="fit" label="Ajustar à janela" pressed={fit} onClick={() => setFit((value) => !value)} />
        <VmIconButton icon={fullscreen?'exitFullscreen':'fullscreen'} label={fullscreen?'Sair da tela cheia':'Tela cheia'} pressed={fullscreen} onClick={() => void toggleFullscreen()} />
        <VmIconButton icon="disconnect" label="Desconectar" disabled={status !== 'connected'} danger onClick={() => { stop(); setStatus('closed'); setInfo('Console desconectado.'); }} />
        {status === 'error' && info && <span className="console-error error-text" role="alert">{info}</span>}
        {status === 'closed' && info && info !== 'Console desconectado.' && <span className="console-error muted">{info}</span>}
      </div>
      {!clipboardEnabled && (
        <p className="warn" role="note">
          Copiar/colar entre o PC e esta VM está <strong>desabilitado</strong> (padrão do ESXi). Para usar, é preciso habilitar na VM, reiniciá-la e ter o VMware Tools/open-vm-tools no sistema convidado.{' '}
          {canEdit && <button onClick={() => setAskClip(true)}>Habilitar copiar/colar</button>}
        </p>
      )}
      <div className="console-screen" ref={box} tabIndex={-1} aria-label="Tela da máquina virtual" />
      {askPaste && <ConfirmDialog title="Colar texto com quebras de linha ou tabulações?"
        confirmLabel="Colar texto" summary={[['Atenção','O console enviará teclas Enter e Tab à VM. Em um terminal, isso pode executar comandos. Confira o destino antes de continuar.']]}
        onCancel={()=>setAskPaste(null)} onConfirm={()=>{const request=askPaste;setAskPaste(null);void typeText(request);}} />}
      {askClip && (
        <ConfirmDialog title="Habilitar copiar/colar nesta VM?" confirmLabel="Habilitar"
          summary={[['Máquina virtual', vmName], ['O que muda', 'isolation.tools.copy/paste.disable = FALSE no arquivo da VM'], ['Atenção', 'Vale após reiniciar (desligar e ligar) a VM. Reduz o isolamento entre a VM e o PC de quem acessa o console.']]}
          onCancel={() => setAskClip(false)} onConfirm={() => { setAskClip(false); onClipboardEnabled(); }} />
      )}
    </div>
  );
}

