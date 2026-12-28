import { setTimeout as delay } from 'node:timers/promises';
import { ValidationError } from '@ivm/core';
import type { VimClient } from './vim-client';
import { asArray, esc, get, isMoRef, str, text } from './xml';

export interface GuestClipboardCredentials { username:string; password:string }
export type GuestClipboardAction = 'probe'|'read'|'write';
type GuestOs = 'windows'|'linux';
type GuestClient=Pick<VimClient,'serviceContent'|'getObject'|'call'|'readGuestClipboardFile'|'writeGuestClipboardFile'>;

/** Contents travel only in a temporary file via pinned TLS, never in commands,
 * process environment, SOAP arguments, logs or the renderer. */
export const MAX_GUEST_CLIPBOARD_BYTES=1024*1024;
function quoteShell(value:string){return "'"+value.replace(/'/g,"'\\''")+"'";}
function quotePowerShell(value:string){return "'"+value.replace(/'/g,"''")+"'";}
export function clipboardProgram(os:GuestOs,action:'read'|'write',path:string,systemRoot='C:\\Windows'):{programPath:string;arguments:string}{
  // Path is returned by the authenticated guest file manager; reject control characters.
  // eslint-disable-next-line no-control-regex
  if(!path||path.length>4096||/[\x00-\x1f\x7f]/.test(path))throw new ValidationError('Caminho temporário inválido.');
  if(os==='windows'){
    if(!/^[A-Za-z]:\\[^"\r\n]*$/.test(systemRoot)||! /^[A-Za-z]:\\/.test(path))throw new ValidationError('Diretório do Windows inválido.');
    const file=quotePowerShell(path);
    const script="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; $enc=New-Object System.Text.UTF8Encoding($false); "+
      (action==='read'
        ? "$t=[System.Windows.Forms.Clipboard]::GetText(); if($enc.GetByteCount($t) -gt 1048576){exit 3}; [IO.File]::WriteAllText("+file+",$t,$enc);"
        : "$t=[IO.File]::ReadAllText("+file+",$enc); if($t.Length -gt 0){[System.Windows.Forms.Clipboard]::SetText($t)};");
    return {programPath:systemRoot.replace(/\\+$/,'')+'\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',arguments:'-NoLogo -NoProfile -NonInteractive -STA -WindowStyle Hidden -EncodedCommand '+Buffer.from(script,'utf16le').toString('base64')};
  }
  if(!path.startsWith('/'))throw new ValidationError('Caminho temporário Linux inválido.');
  const file=quoteShell(path);
  const read=action==='read';
  // Use only the actual interactive desktop environment. Never guess DISPLAY,
  // XAUTHORITY or another user's session; terminal-only guests use IVM SSH.
  const script='set -e; ulimit -f 2048; '+
    (read
      ? 'if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null; then wl-paste -n --type text > '+file+'; '+
        'elif [ -n "$DISPLAY" ] && command -v xclip >/dev/null; then xclip -selection clipboard -out > '+file+'; '+
        'elif [ -n "$DISPLAY" ] && command -v xsel >/dev/null; then xsel --clipboard --output > '+file+'; else exit 4; fi'
      : 'if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-copy >/dev/null; then wl-copy --type text/plain < '+file+'; '+
        'elif [ -n "$DISPLAY" ] && command -v xclip >/dev/null; then xclip -selection clipboard -in < '+file+'; '+
        'elif [ -n "$DISPLAY" ] && command -v xsel >/dev/null; then xsel --clipboard --input < '+file+'; else exit 4; fi');
  return {programPath:'/bin/sh',arguments:'-c '+quoteShell(script)};
}

/** Authenticated GuestOperations over the already trusted SOAP connection.
 * Does not install an agent or open network ports in the guest. */
export async function guestClipboard(client:GuestClient,moid:string,credentials:GuestClipboardCredentials,action:GuestClipboardAction,contents?:string,signal?:AbortSignal):Promise<string>{
  const data=action==='write'?Buffer.from(contents??'','utf8'):undefined;
  if(data&&data.length>MAX_GUEST_CLIPBOARD_BYTES)throw new ValidationError('Clipboard excede o limite de 1 MiB.');
  const manager=(await client.serviceContent()).guestOperationsManager;
  if(!isMoRef(manager))throw new ValidationError('Guest Operations não está disponível neste ESXi.');
  const props=(await client.getObject('VirtualMachine',moid,['runtime.powerState','guest.interactiveGuestOperationsReady','guest.guestFamily','config.guestId','config.extraConfig'],signal))?.props;
  if(!props||text(props['runtime.powerState'])!=='poweredOn')throw new ValidationError('A VM precisa estar ligada.');
  const opts=new Map(asArray(get(props['config.extraConfig'],'OptionValue')).map(o=>[(str(o,'key')??'').toLowerCase(),(text(get(o,'value'))??'').toLowerCase()]));
  if(opts.get('isolation.tools.copy.disable')!=='false'||opts.get('isolation.tools.paste.disable')!=='false')
    throw new ValidationError('Habilite copiar/colar na configuração da VM antes de usar o clipboard.');
  if(text(props['guest.interactiveGuestOperationsReady'])!=='true')
    throw new ValidationError('VMware Tools não informou uma sessão gráfica interativa pronta. Entre no desktop com o usuário da VM; em servidor sem interface gráfica, use o terminal SSH do IVM.');
  const family=(text(props['guest.guestFamily'])??text(props['config.guestId'])??'').toLowerCase();
  const os:GuestOs=/windows|winnt/i.test(family)?'windows':/linux|ubuntu|debian|rhel|centos|suse|other.*linux|asianux|fedora/i.test(family)?'linux':(()=>{throw new ValidationError('Sistema convidado não identificado como Windows ou Linux.');})();
  const managers=(await client.getObject('GuestOperationsManager',manager,['authManager','fileManager','processManager'],signal))?.props;
  const file=text(managers?.['fileManager'])??'',process=text(managers?.['processManager'])??'',auth=text(managers?.['authManager'])??'';
  if(!isMoRef(file)||!isMoRef(process)||!isMoRef(auth))throw new ValidationError('O ESXi não disponibilizou todos os gerenciadores de Guest Operations.');
  const args='<vm type="VirtualMachine">'+esc(moid)+'</vm><auth xsi:type="NamePasswordAuthentication"><interactiveSession>true</interactiveSession><username>'+esc(credentials.username)+'</username><password>'+esc(credentials.password)+'</password></auth>';
  // SOAP faults can contain credential/path details. Do not return or log raw faults.
  const call=async(method:string,type:string,id:string,extra='',s=signal)=>{
    try{return await client.call(method,type,id,args+extra,s);}
    catch{throw new ValidationError(method==='ValidateCredentialsInGuest'?'VMware Tools recusou as credenciais da sessão gráfica. Confira usuário, senha e sessão aberta.':'VMware Tools não concluiu '+method+'. Confira a sessão gráfica e as permissões de Guest Operations.');}
  };
  await call('ValidateCredentialsInGuest','GuestAuthManager',auth);
  let systemRoot='C:\\Windows';
  if(os==='windows'){
    const r=await call('ReadEnvironmentVariableInGuest','GuestProcessManager',process,'<names>SystemRoot</names>');
    const root=asArray(get(r,'returnval')).map(text).find(v=>v?.toLowerCase().startsWith('systemroot='));
    if(!root)throw new ValidationError('VMware Tools não informou o diretório SystemRoot do convidado.');
    systemRoot=root.slice('SystemRoot='.length);
  }
  const tmp=str(await call('CreateTemporaryFileInGuest','GuestFileManager',file,'<prefix>ivm-clipboard-</prefix><suffix>.tmp</suffix><directoryPath></directoryPath>'),'returnval');
  if(!tmp)throw new ValidationError('Não foi possível criar o arquivo temporário de clipboard.');
  const filepath='<guestFilePath>'+esc(tmp)+'</guestFilePath>';
  let pid:string|undefined,completed=false;
  try{
    if(data){
      if(data.length===0)return '';
      const url=str(await call('InitiateFileTransferToGuest','GuestFileManager',file,filepath+'<fileAttributes xsi:type="GuestFileAttributes"/><fileSize>'+data.length+'</fileSize><overwrite>true</overwrite>'),'returnval');
      if(!url)throw new ValidationError('O ESXi não forneceu o ticket de envio.');
      try{await client.writeGuestClipboardFile(url,data,signal);}catch{throw new ValidationError('Não foi possível enviar o clipboard à VM pelo ESXi.');}
    }
    const spec=clipboardProgram(os,action==='write'?'write':'read',tmp,systemRoot);
    pid=str(await call('StartProgramInGuest','GuestProcessManager',process,'<spec><programPath>'+esc(spec.programPath)+'</programPath><arguments>'+esc(spec.arguments)+'</arguments></spec>'),'returnval');
    if(!pid||!/^\d{1,20}$/.test(pid))throw new ValidationError('VMware Tools não confirmou o processo de clipboard.');
    const until=Date.now()+15000;
    while(Date.now()<until){
      signal?.throwIfAborted();
      const r=await call('ListProcessesInGuest','GuestProcessManager',process,'<pids>'+pid+'</pids>');
      const info=asArray(get(r,'returnval')).find(p=>str(p,'pid')===pid);
      const code=str(info,'exitCode');
      if(code!==undefined){completed=true;if(code!=='0')throw new ValidationError(code==='3'?'Clipboard excede o limite de 1 MiB.':os==='linux'?'Não foi possível acessar o clipboard gráfico. Verifique a sessão X11/Wayland e xclip, xsel ou wl-clipboard.':'O Windows não disponibilizou o clipboard da sessão gráfica. Confira o usuário conectado.');break;}
      await delay(250,undefined,{signal});
    }
    if(!completed)throw new ValidationError('O acesso ao clipboard da VM demorou demais.');
    if(action==='write'||action==='probe')return '';
    const result=get(await call('InitiateFileTransferFromGuest','GuestFileManager',file,filepath),'returnval');
    const size=Number(str(result,'size')),url=str(result,'url');
    if(!url||!Number.isSafeInteger(size)||size<0||size>MAX_GUEST_CLIPBOARD_BYTES)throw new ValidationError('O ESXi não informou um clipboard válido (limite 1 MiB).');
    try{return (await client.readGuestClipboardFile(url,size,signal)).toString('utf8');}
    catch{throw new ValidationError('Não foi possível receber o clipboard da VM pelo ESXi.');}
  }finally{
    const cleanup=AbortSignal.timeout(5000);
    if(pid&&/^\d{1,20}$/.test(pid)&&!completed)await call('TerminateProcessInGuest','GuestProcessManager',process,'<pid>'+pid+'</pid>',cleanup).catch(()=>undefined);
    await call('DeleteFileInGuest','GuestFileManager',file,'<filePath>'+esc(tmp)+'</filePath>',cleanup).catch(()=>{throw new ValidationError('Não foi possível remover o arquivo temporário de clipboard da VM. Confira a sessão antes de tentar novamente.');});
  }
}
