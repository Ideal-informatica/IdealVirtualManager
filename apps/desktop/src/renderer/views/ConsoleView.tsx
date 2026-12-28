import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import RFB from '@novnc/novnc';
import type { ConsoleEvent, GuestClipboardRequest } from '@ivm/shared';
import { errorMessage, unwrap } from '../api';
import { ConfirmDialog } from '../components';
import { VmIcon, VmIconButton } from '../vm-icons';
import { CONSOLE_BGR_MATRIX, ConsoleRfbCompatibility, sendConsoleClipboardShortcut, type ConsoleColorOrder } from './console-rfb';

/** Canal que o noVNC espera (parece um WebSocket), ligado ao processo principal por IPC. */
class IpcChannel {
  binaryType = 'arraybuffer'; protocol = 'binary'; readyState: number = 1;
  onopen: (() => void) | null = null; onclose: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  private readonly compatibility:ConsoleRfbCompatibility;
  constructor(private readonly id: string, color:ConsoleColorOrder, onBgr:(enabled:boolean)=>void) {this.compatibility=new ConsoleRfbCompatibility(color,onBgr);}
  send(data: ArrayLike<number> | ArrayBuffer): void { window.ivm.sendConsole(this.id, this.compatibility.outgoing(new Uint8Array(data instanceof ArrayBuffer ? new Uint8Array(data) : data))); } // copia: o noVNC reutiliza o buffer
  close(): void { this.readyState = 3; window.ivm.closeConsole(this.id); }
  deliver(d: Uint8Array): void { this.onmessage?.({ data: d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer }); }
  remoteClosed(): void { this.readyState = 3; this.onclose?.({}); }
}

interface Props {
  connectionId: string; vmId: string; vmName: string; powered: boolean; clipboardEnabled: boolean; canEdit: boolean;
  active?: boolean; onClipboardEnabled: () => void; onError: (m: string | null) => void;
}
// noVNC 1.7 exposes these documented members, missing in its bundled TS declaration.
type ConsoleRfb = RFB & {sendKey(keysym:number,code:string,down?:boolean):void;qualityLevel:number};
type Status = 'idle' | 'connecting' | 'connected' | 'closed' | 'error';
const colorKey=(connectionId:string)=>'ivm.console.color.'+connectionId;
function savedColor(connectionId:string):ConsoleColorOrder{
  try{return localStorage.getItem(colorKey(connectionId))==='rgb'?'rgb':'bgr';}catch{return 'bgr';}
}
const isLocalInput=(el:Element)=>!!el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"], [role="alertdialog"]');


export function ConsoleView({ connectionId, vmId, vmName, powered, clipboardEnabled, canEdit, active=true, onClipboardEnabled, onError }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const surface=useRef<HTMLDivElement>(null);
  const activeRef=useRef(active);
  const ready=useRef(false);
  const pasteEpoch=useRef(0);
  const fullRef=useRef(false);
  const fullPending=useRef(false);
  const [fullscreen,setFullscreen]=useState(false);
  const [pasting,setPasting]=useState(false);
  const pastePending=useRef(false);
  const clipboardRevision=useRef(0);
  const pendingWrite=useRef<Promise<void>>(Promise.resolve());
  const [preferences,setPreferences]=useState(()=>({connectionId,order:savedColor(connectionId)}));
  const color=preferences.connectionId===connectionId?preferences.order:savedColor(connectionId);
  const [wireBgr,setWireBgr]=useState(false);
  const filterId='ivm-console-bgr-'+useId().replace(/[^a-zA-Z0-9_-]/g,'');
  const clipboardRef=useRef(clipboardEnabled);
  useEffect(()=>{clipboardRef.current=clipboardEnabled;},[clipboardEnabled]);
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
  const [guestDialog,setGuestDialog]=useState(false);
  const [guestEnabled,setGuestEnabled]=useState(false);
  const guestEnabledRef=useRef(false);
  const guestBusyRef=useRef(false);
  const [guestBusy,setGuestBusy]=useState(false);

  const stop = useCallback(() => {
    generation.current++; pasteEpoch.current++; clipboardRevision.current++; ready.current=false; last.current='';
    guestEnabledRef.current=false;setGuestEnabled(false);setGuestDialog(false);
    off.current?.(); off.current = null;
    try { rfb.current?.disconnect(); } catch { /* já desconectado */ }
    rfb.current = null;
    if (sessionId.current) window.ivm.closeConsole(sessionId.current);
    sessionId.current = null; chan.current = null;
  }, []);

  const currentInput = useCallback((r: ConsoleRfb, epoch: number) =>
    activeRef.current && ready.current && clipboardRef.current && rfb.current===r && !r.viewOnly && pasteEpoch.current===epoch, []);
  // Only an explicit session opt-in enables Guest Operations. Credentials are
  // passed once from this form and retained only by the process principal.
  const guestRequest=useCallback(async(action:'enable'|'disable'|'copy'|'paste',credentials?:{username:string;password:string}):Promise<boolean>=>{
    const r=rfb.current,id=sessionId.current,api=window.ivm.guestClipboard;
    if(!r||!id||!api||!currentInput(r,pasteEpoch.current)||guestBusyRef.current)return false;
    if(action==='enable'&&!credentials)return false;
    guestBusyRef.current=true;setGuestBusy(true);
    try{
      const base={connectionId,vmId,sessionId:id};
      const req:GuestClipboardRequest=action==='enable'?{...base,action,username:credentials!.username,password:credentials!.password}:{...base,action};
      await unwrap(api(req));
      if(rfb.current!==r||sessionId.current!==id||!ready.current)return false;
      if(action==='enable'||action==='disable'){guestEnabledRef.current=action==='enable';setGuestEnabled(action==='enable');}
      return true;
    }catch(e){if(rfb.current===r)onError(errorMessage(e));return false;}
    finally{guestBusyRef.current=false;setGuestBusy(false);}
  },[connectionId,vmId,currentInput,onError]);

  const submitGuest=(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    const form=e.currentTarget,values=new FormData(form);
    const username=String(values.get('guestUser')??''),password=String(values.get('guestPassword')??'');
    form.reset();setGuestDialog(false);
    void guestRequest('enable',{username,password});
  };
  const syncClipboard = useCallback(async (force=false):Promise<boolean> => {
    if(guestEnabledRef.current)return force?guestRequest('paste'):false;
    const r=rfb.current,epoch=pasteEpoch.current;
    if(!r||!currentInput(r,epoch)||(!force&&pastePending.current))return false;
    const revision=++clipboardRevision.current;
    try{
      // A leitura não pode ultrapassar uma cópia da VM ainda pendente no IPC.
      await pendingWrite.current;
      const text=await unwrap(window.ivm.readClipboard());
      if(!currentInput(r,epoch)||revision!==clipboardRevision.current||(!force&&pastePending.current))return false;
      // Clipboard vazio/sem texto: não apaga o conteúdo local do convidado.
      if(text&&(force||text!==last.current)){
        r.clipboardPasteFrom(text);
        last.current=text;
      }
      return true;
    }catch(e){
      if(force&&currentInput(r,epoch))onError(errorMessage(e));
      return false;
    }
  },[currentInput,onError,guestRequest]);

  const pasteToVm = useCallback(async (shift=false)=>{
    const session=rfb.current,epoch=pasteEpoch.current;
    if(!session||!currentInput(session,epoch)||pastePending.current)return;
    pastePending.current=true;setPasting(true);
    clipboardRevision.current++; // invalida sincronizações automáticas anteriores
    try{
      // Primeiro transfere o texto pelo clipboard (Guest Operations ou RFB), nunca como digitação.
      // Depois envia SOMENTE Ctrl+V (ou Ctrl+Shift+V, atalho de terminal).
      if(await syncClipboard(true)&&currentInput(session,epoch)){
        sendConsoleClipboardShortcut(session,'v',shift);
      }
    }catch(e){if(currentInput(session,epoch))onError(errorMessage(e));}
    finally{pastePending.current=false;setPasting(false);}
  },[currentInput,syncClipboard,onError]);

  const copyFromVm=useCallback((shift:boolean)=>{
    const r=rfb.current;
    if(!r||!currentInput(r,pasteEpoch.current)||guestBusyRef.current)return;
    sendConsoleClipboardShortcut(r,'c',shift);
    if(guestEnabledRef.current){
      // Give the focused guest application time to process the native Copy.
      // Do not poll or read clipboard contents in the background.
      void (async()=>{
        await new Promise(resolve=>setTimeout(resolve,180));
        if(rfb.current===r&&guestEnabledRef.current&&currentInput(r,pasteEpoch.current))await guestRequest('copy');
      })();
    }
  },[currentInput,guestRequest]);

  // Dentro do canvas, o noVNC continua responsável pelo teclado. Só a colagem
  // espera o clipboard do PC chegar antes de repassar o mesmo atalho à VM.
  // Fora do canvas, Ctrl+C/V são encaminhados apenas à sessão ativa.
  useEffect(()=>{
    const screen=box.current,scope=surface.current?.closest<HTMLElement>('[data-console-shortcuts]')??surface.current;
    if(!screen||!scope)return;
    const inGuest=(target:Element)=>{const canvas=screen.querySelector('canvas');return canvas?canvas.contains(target):screen.contains(target);};
    const pointer=(e:PointerEvent)=>{
      const target=e.target;
      if(!activeRef.current||!(target instanceof Element)||inGuest(target)||isLocalInput(target))return;
      rfb.current?.blur();
      if(!target.closest('button, a[href]'))scope.focus({preventScroll:true});
    };
    const key=(e:KeyboardEvent)=>{
      if(!activeRef.current||!ready.current||!clipboardRef.current||rfb.current?.viewOnly||e.defaultPrevented||e.isComposing||e.altKey||!(e.ctrlKey||e.metaKey))return;
      const target=e.target instanceof Element?e.target:document.activeElement;
      if(!target||!scope.contains(target)||isLocalInput(target))return;
      const tab=target.closest('.console-tab')?.querySelector('[role=tab]')??target.closest('[role=tab]');
      if(tab?.getAttribute('aria-selected')==='false')return;
      const name=e.key.toLowerCase();
      if(name!=='c'&&name!=='v')return;
      if(inGuest(target)&&name==='c'&&!guestEnabledRef.current)return; // cópia normal quando o servidor fornece clipboard RFB
      // Preserve a seleção de texto do próprio aplicativo.
      if(name==='c'&&window.getSelection()?.toString())return;
      e.preventDefault();e.stopPropagation();
      if(e.repeat)return; // não duplica o atalho enquanto a tecla está pressionada
      if(name==='v')void pasteToVm(e.shiftKey);
      else copyFromVm(e.shiftKey);
    };
    scope.addEventListener('pointerdown',pointer,true);
    window.addEventListener('keydown',key,true);
    return()=>{scope.removeEventListener('pointerdown',pointer,true);window.removeEventListener('keydown',key,true);};
  },[powered,pasteToVm,copyFromVm]);

  const toggleColor=()=>{
    const order:ConsoleColorOrder=color==='bgr'?'rgb':'bgr';
    try{localStorage.setItem(colorKey(connectionId),order);}catch{/* preferência vale durante a sessão */}
    setPreferences({connectionId,order});
  };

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
    if(!active){pasteEpoch.current++;rfb.current?.blur();if(fullRef.current)void toggleFullscreen();}
    else if(ready.current){void syncClipboard();}
  },[active,syncClipboard,toggleFullscreen]);

  const start = useCallback(async () => {
    stop(); setWireBgr(false); const attempt=generation.current; setStatus('connecting'); setInfo('Pedindo o console ao ESXi…'); onError(null);
    try {
      // assina ANTES de abrir: o host manda a versão RFB logo ao conectar e esse evento não pode se perder
      const early: ConsoleEvent[] = []; let current: ((ev: ConsoleEvent) => void) | null = null;
      off.current = window.ivm.onConsoleEvent((ev) => { if (current) current(ev); else early.push(ev); });
      const s = await unwrap(window.ivm.openConsole({ connectionId, vmId }));
      if(attempt!==generation.current||!box.current){window.ivm.closeConsole(s.id);return;}
      sessionId.current = s.id; setViewOnly(s.viewOnly);
      const ch = new IpcChannel(s.id,color,enabled=>{if(attempt===generation.current)setWireBgr(enabled);}); chan.current = ch;
      const r = new RFB(box.current!, ch, { shared: true }) as ConsoleRfb;
      r.scaleViewport = fit; r.viewOnly = s.viewOnly; r.focusOnClick = true; r.showDotCursor = true; r.qualityLevel=9;
      r.addEventListener('connect', () => { if(attempt!==generation.current)return; ready.current=true; setStatus('connected'); setInfo(s.viewOnly ? 'Somente visualização (conexão em modo somente leitura).' : 'Conectado.');  });
      r.addEventListener('disconnect', () => { if (attempt !== generation.current) return; ready.current=false; guestEnabledRef.current=false;setGuestEnabled(false);pasteEpoch.current++; setStatus((x) => (x === 'error' ? x : 'closed')); setInfo((x) => !x || x === 'Conectado.' || x.startsWith('Somente visualização') ? 'Console desconectado.' : x); });
      r.addEventListener('securityfailure', () => { setStatus('error'); setInfo('Falha de segurança ao abrir o console.'); });
      r.addEventListener('clipboard', (e) => {
        if(s.viewOnly||!clipboardRef.current||!activeRef.current||attempt!==generation.current||guestEnabledRef.current)return;
        const text = (e as CustomEvent<{ text: string }>).detail.text;
        if(typeof text!=='string')return;
        clipboardRevision.current++; // descarta leitura do PC iniciada antes desta cópia
        last.current=text;
        // Cópias sucessivas preservam a ordem e não geram avisos de sucesso.
        const epoch=pasteEpoch.current;
        pendingWrite.current=pendingWrite.current.then(async()=>{
          if(!currentInput(r,epoch))return;
          await unwrap(window.ivm.writeClipboard(text));
        }).catch(e=>{if(currentInput(r,epoch))onError(errorMessage(e));});
      });
      rfb.current = r;
      current = (ev) => {
        if (ev.id !== s.id) return;
        if (ev.type === 'data') ch.deliver(ev.data); else { setInfo(ev.reason || 'Console encerrado.'); ch.remoteClosed(); }
      };
      early.filter((e) => e.id === s.id).forEach(current);
    } catch (e) { if(attempt===generation.current){setStatus('error'); setInfo(errorMessage(e)); stop();} }
  }, [connectionId, vmId, color, fit, stop, onError,currentInput]);

  // reconecta só quando muda a VM/estado de energia (start/stop são estáveis o bastante)
  useEffect(() => { if (powered) void start(); return stop; }, [powered, connectionId, vmId,color]);
  useEffect(() => { if (rfb.current) rfb.current.scaleViewport = fit; }, [fit]);
  // PC → VM: ao focar o console (e ao voltar para a janela) envia o texto novo da área de transferência do PC
  useEffect(() => {
    const el = box.current; const onFocus = () => void syncClipboard();
    const onBlur=()=>{pasteEpoch.current++;};
    el?.addEventListener('focusin', onFocus);el?.addEventListener('pointerdown',onFocus);window.addEventListener('focus', onFocus);window.addEventListener('blur',onBlur);
    return () => { el?.removeEventListener('focusin', onFocus);el?.removeEventListener('pointerdown',onFocus);window.removeEventListener('focus', onFocus);window.removeEventListener('blur',onBlur); };
  }, [powered,syncClipboard]);

  if (!powered) return <div className="console-empty" role="status"><p>A VM <strong>{vmName}</strong> está desligada. Ligue-a para abrir o console.</p></div>;

  const statusLabel = status === 'connected' ? (viewOnly ? 'Conectado (somente visualização)' : 'Conectado')
    : status === 'connecting' ? 'Conectando' : status === 'error' ? 'Erro de conexão' : 'Desconectado';
  const statusIcon = status === 'connected' ? (viewOnly ? 'lock' : 'checkCircle')
    : status === 'connecting' ? 'clock' : status === 'error' ? 'warning' : 'disconnect';

  return (
    <div className={'console'+(fullscreen?' console-fullscreen':'')} ref={surface} tabIndex={-1}>
      <div className="console-bar" role="toolbar" aria-label="Barra do console">
        <span className={`console-status console-status-${status}`} role="status" aria-label={statusLabel} title={info && status !== 'connected' ? `${statusLabel}: ${info}` : statusLabel}>
          <VmIcon icon={statusIcon} size={19} />
        </span>
        <VmIconButton icon={status === 'connected' ? 'restart' : 'connect'} label={status === 'connected' ? 'Reconectar' : 'Conectar'} disabled={status === 'connecting'} onClick={() => void start()} />
        <VmIconButton icon="keyboard" label="Ctrl+Alt+Del" disabled={status !== 'connected' || viewOnly} onClick={() => rfb.current?.sendCtrlAltDel()} />
        <VmIconButton icon="clipboard" label="Colar do PC na VM" disabled={status !== 'connected' || viewOnly || !clipboardEnabled || pasting || guestBusy} onClick={() => void pasteToVm()} />
        <VmIconButton icon="clipboardSync" label="Sincronizar área de transferência" disabled={status !== 'connected' || viewOnly || !clipboardEnabled || pasting || guestBusy} onClick={() => void syncClipboard(true)} />
        {window.ivm.guestClipboard&&<VmIconButton icon="clipboardLink" label={guestEnabled?'Desconectar clipboard VMware Tools':'Conectar clipboard bidirecional (VMware Tools)'} pressed={guestEnabled} disabled={status!=='connected'||viewOnly||!clipboardEnabled||guestBusy||pasting} onClick={()=>guestEnabled?void guestRequest('disable'):setGuestDialog(true)}/>}
        {guestEnabled&&<VmIconButton icon="clipboardCopy" label="Copiar da VM para o PC" disabled={status!=='connected'||viewOnly||guestBusy||pasting} onClick={()=>void guestRequest('copy')}/>}
        <VmIconButton icon="palette" label={color==='bgr'?'Cores ESXi (BGR) — alternar para RGB':'Cores padrão (RGB) — alternar para BGR'} pressed={color==='bgr'} onClick={toggleColor}/>
        <VmIconButton icon="fit" label="Ajustar à janela"  pressed={fit} onClick={() => setFit((value) => !value)} />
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
      <svg className="console-color-defs" width="0" height="0" aria-hidden="true" focusable="false">
        <defs><filter id={filterId} colorInterpolationFilters="sRGB"><feColorMatrix type="matrix" values={CONSOLE_BGR_MATRIX}/></filter></defs>
      </svg>
      <div className="console-screen" ref={box} tabIndex={-1} aria-label="Tela da máquina virtual"
        style={{'--console-frame-filter':wireBgr?'url("#'+filterId+'")':'none'} as CSSProperties} />
      {guestDialog&&(
        <div className="overlay">
          <form className="dialog" role="dialog" aria-label="Clipboard bidirecional VMware Tools" onSubmit={submitGuest}>
            <h3>Clipboard bidirecional</h3>
            <p>Entre com a conta que está conectada ao desktop da VM <strong>{vmName}</strong>. A senha será mantida somente durante esta sessão de console.</p>
            <label>Usuário da VM<input name="guestUser" autoComplete="off" required maxLength={256}/></label>
            <label>Senha da VM<input name="guestPassword" type="password" autoComplete="off" required maxLength={4096}/></label>
            <p className="muted">Exige VMware Tools e uma sessão gráfica ativa. Para servidores Linux sem desktop, use o SSH integrado.</p>
            <div className="actions"><button type="button" onClick={()=>setGuestDialog(false)}>Cancelar</button><button type="submit">Conectar</button></div>
          </form>
        </div>
      )}
      {askClip && (
        <ConfirmDialog title="Habilitar copiar/colar nesta VM?" confirmLabel="Habilitar"
          summary={[['Máquina virtual', vmName], ['O que muda', 'isolation.tools.copy/paste.disable = FALSE no arquivo da VM'], ['Atenção', 'Vale após reiniciar (desligar e ligar) a VM. Reduz o isolamento entre a VM e o PC de quem acessa o console.']]}
          onCancel={() => setAskClip(false)} onConfirm={() => { setAskClip(false); onClipboardEnabled(); }} />
      )}
    </div>
  );
}

