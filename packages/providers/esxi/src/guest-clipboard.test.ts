import { describe, expect, it, vi } from 'vitest';
import { clipboardProgram, guestClipboard } from './guest-clipboard';
import { VimClient } from './vim-client';

const creds={username:'user&name',password:'private<password>'};
const value='Olá — linha 1\r\nlinha 2\t✓\n';
function fixture(os='windowsGuest',ready=true,exitCode='0'){
  const call=vi.fn(async(method:string,_type:string,_id:string,_args?:string)=>{
    switch(method){
      case 'ReadEnvironmentVariableInGuest':return {returnval:'SystemRoot=C:\\Windows'};
      case 'CreateTemporaryFileInGuest':return {returnval:os==='windowsGuest'?'C:\\Temp\\ivm Clipboard.tmp':'/tmp/ivm clipboard.tmp'};
      case 'StartProgramInGuest':return {returnval:'42'};
      case 'ListProcessesInGuest':return {returnval:{pid:'42',exitCode}};
      case 'InitiateFileTransferFromGuest': return {returnval:{url:'https://*/guestFile?id=876',size:String(Buffer.byteLength(value))}};
      case 'InitiateFileTransferToGuest':return {returnval:'https://*/guestFile?id=987'};
      default:return {};
    }
  });
  const client={
    serviceContent:vi.fn(async()=>({guestOperationsManager:'guestOperationsManager'})),
    getObject:vi.fn(async(type:string)=>({props:type==='VirtualMachine'?{
      'runtime.powerState':'poweredOn','guest.interactiveGuestOperationsReady':String(ready),'guest.guestFamily':os,
      'config.extraConfig':{OptionValue:[{key:'isolation.tools.copy.disable',value:'false'},{key:'isolation.tools.paste.disable',value:'false'}]}
    }:{authManager:'auth',fileManager:'file',processManager:'process'}})),
    call,
    readGuestClipboardFile:vi.fn(async()=>Buffer.from(value)),
    writeGuestClipboardFile:vi.fn(async()=>undefined),
  };
  return {client,call,api:client as unknown as VimClient};
}
describe('Clipboard Guest Operations',()=>{
  it('transfere UTF-8 sem colocar o texto nos comandos SOAP e remove o temporário',async()=>{
    const {client,call,api}=fixture();
    await guestClipboard(api,'12',creds,'write',value);
    expect(client.writeGuestClipboardFile).toHaveBeenCalledWith('https://*/guestFile?id=987',Buffer.from(value),undefined);
    expect(call.mock.calls.find(c=>c[0]==='ValidateCredentialsInGuest')?.[3]).toContain('<interactiveSession>true</interactiveSession><username>user&amp;name</username><password>private&lt;password&gt;</password>');
    expect(call.mock.calls.map(c=>c[3]).join('')).not.toContain(value);
    expect(call.mock.calls.at(-1)?.[0]).toBe('DeleteFileInGuest');
    expect(call.mock.calls.at(-1)?.[3]).toContain('<filePath>C:\\Temp\\ivm Clipboard.tmp</filePath>');
  });
  it('recebe texto intacto da sessão gráfica e limpa o arquivo',async()=>{
    const {client,call,api}=fixture('linuxGuest');
    expect(await guestClipboard(api,'12',creds,'read')).toBe(value);
    expect(client.readGuestClipboardFile).toHaveBeenCalledWith('https://*/guestFile?id=876',Buffer.byteLength(value),undefined);
    expect(call.mock.calls.at(-1)?.[0]).toBe('DeleteFileInGuest');
  });
  it('recusa servidor sem sessão interativa antes de enviar credenciais ou criar arquivo',async()=>{
    const {call,api}=fixture('linuxGuest',false);
    await expect(guestClipboard(api,'12',creds,'probe')).rejects.toThrow(/sessão gráfica/);
    expect(call).not.toHaveBeenCalled();
  });
  it('limpa o arquivo mesmo quando o acesso ao clipboard falha',async()=>{
    const {client,call,api}=fixture('linuxGuest',true,'4');
    await expect(guestClipboard(api,'12',creds,'read')).rejects.toThrow(/clipboard gráfico/);
    expect(client.readGuestClipboardFile).not.toHaveBeenCalled();
    expect(call.mock.calls.at(-1)?.[0]).toBe('DeleteFileInGuest');
  });
  it('usa clipboard nativo, não simula digitação, e não inventa uma sessão gráfica',()=>{
    const w=clipboardProgram('windows','write','C:\\Temp\\ivm.tmp');
    const script=Buffer.from(w.arguments.split(' ').at(-1)!,'base64').toString('utf16le');
    expect(script).toContain('[System.Windows.Forms.Clipboard]::SetText');
    expect(script).not.toContain('SendKeys');
    const l=clipboardProgram('linux','write','/tmp/ivm clipboard');
    expect(l.arguments).toContain('WAYLAND_DISPLAY');
    expect(l.arguments).toContain('xclip -selection clipboard -in');
    expect(l.arguments).not.toContain('xdotool');
  });
  it('recusa tickets para outros hosts, HTTP sem TLS e caminhos arbitrários',async()=>{
    const c=new VimClient({host:'192.168.1.50',port:443,pin:null});
    for(const url of ['https://evil.example/guestFile?id=1','http://192.168.1.50/guestFile?id=1','https://192.168.1.50/sdk?id=1']){
      await expect(c.readGuestClipboardFile(url,1)).rejects.toThrow(/endereço inválido/);
    }
  });
});
