import http from 'node:http';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AuthenticationError, IvmError, PermissionError, ProviderUnavailableError, TimeoutError,
  UnsupportedOperationError, ValidationError, VersionMismatchError,
} from '@ivm/core';
import { connectPinned, redactString, type Logger } from '@ivm/security';
import { TRANSFER_BUFFER } from './vm-package';
import { asArray, deepFind, esc, get, isObj, parseXml, str, text, type Xml } from './xml';

const MAX_RESPONSE = 32 * 1024 * 1024;

export interface ServiceContent {
  rootFolder: string; propertyCollector: string; sessionManager: string; viewManager: string;
  fileManager: string; ovfManager: string; taskManager: string;
  fullName: string; version: string; build: string; apiVersion: string; apiType: string;
}
export interface MoProps { type: string; id: string; props: Record<string, unknown> }
export interface VimClientOptions {
  host: string; port: number; pin: string | null; timeoutMs?: number; logger?: Logger;
}

class SessionExpired extends Error {}

const ENVELOPE_OPEN =
  '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenc="http://schemas.xmlsoap.org/soap/encoding/" ' +
  'xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" ' +
  'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body>';
const ENVELOPE_CLOSE = '</soapenv:Body></soapenv:Envelope>';

/** Conflicts explicitly reported by the native SOAP fault or LocalizedMethodFault.
 * Do not infer a conflict from a timeout, a folder name or an HTTP status. */
export function nativeDestinationConflict(detail:unknown,message:string):ValidationError|undefined {
  const kind=(value:unknown):'DuplicateName'|'FileAlreadyExists'|undefined=>{
    if(Array.isArray(value)){
      for(const item of value){const result=kind(item);if(result)return result;}
    }else if(isObj(value)){
      for(const [key,entry] of Object.entries(value)){
        const match=(key==='@_type'||key==='@_xsi:type'?String(entry):key).match(/^(?:[\w.-]+:)?(DuplicateName|FileAlreadyExists)(?:Fault)?$/);
        if(match)return match[1] as 'DuplicateName'|'FileAlreadyExists';
        const nested=kind(entry);if(nested)return nested;
      }
    }
    return undefined;
  };
  const conflict=kind(detail);
  if(!conflict)return undefined;
  const description=conflict==='DuplicateName'?'já existe uma máquina com o mesmo nome.':'já existe um arquivo no destino.';
  return new ValidationError('Conflito confirmado pelo ESXi: '+description+' Revise o inventário/datastore ou selecione outro nome. '+redactString(message));
}

export function mapFault(faultstring: string, detail: unknown): Error {
  const kind = JSON.stringify(detail ?? {});
  const msg = redactString(faultstring || 'Falha desconhecida');
  if (/InvalidLogin/.test(kind)) return new AuthenticationError('Usuário ou senha inválidos no ESXi.');
  if (/NotAuthenticated/.test(kind)) return new SessionExpired(msg);
  if (/NoPermission/.test(kind)) return new PermissionError(`Permissão insuficiente no ESXi: ${msg}`);
  const conflict=nativeDestinationConflict(detail,msg);
  if(conflict)return conflict;
  if (/InvalidPowerState|InvalidState|InvalidArgument|TaskInProgress|InvalidName|AlreadyExists/.test(kind)) {
    return new ValidationError(`O ESXi recusou a operação: ${msg}`);
  }
  if (/NotSupported|MethodNotFound|InvalidRequest/.test(kind)) {
    return new UnsupportedOperationError(`Operação não suportada por este ESXi: ${msg}`);
  }
  return new ProviderUnavailableError(`O ESXi respondeu com erro: ${msg}`);
}

/** Cliente da API vSphere Web Services (VIM/SOAP em /sdk), o mesmo protocolo do vSphere Client nativo. */
export class VimClient {
  private cookie: string | null = null;
  private apiVersion = '5.5';
  private content: ServiceContent | null = null;
  private creds: { user: string; pass: string } | null = null;
  private relogin:Promise<void>|undefined;
  private legacyNfcProperties=false;

  constructor(private readonly o: VimClientOptions) {}

  private async post(body: string, action: string, signal?:AbortSignal): Promise<{ status: number; text: string; cookies: string[] }> {
    signal?.throwIfAborted();
    const timeout = Math.min(this.o.timeoutMs ?? 30000,30000);
    const socket = await connectPinned(this.o.host, this.o.port, this.o.pin, Math.min(timeout, 10000));
    if(signal?.aborted){socket.destroy();signal.throwIfAborted();}
    // Agent de uso único: entrega o socket JÁ verificado (pin) ao cliente HTTP. Keep-alive evita o meio-fechamento do TLS.
    class OneShotAgent extends http.Agent { override createConnection() { return socket; } }
    const agent = new OneShotAgent({ keepAlive: true, maxSockets: 1 });
    const done = () => { agent.destroy(); socket.destroy(); };
    return new Promise((resolve, reject) => {
      const req = http.request({
        method: 'POST', host: this.o.host, port: this.o.port, path: '/sdk', agent, signal,
        headers: {
          'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': Buffer.byteLength(body),
          SOAPAction: `"${action}"`, ...(this.cookie ? { Cookie: this.cookie } : {}),
        },
      }, (res) => {
        const chunks: Buffer[] = []; let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_RESPONSE) { req.destroy(new ProviderUnavailableError('Resposta do ESXi grande demais.')); return; }
          chunks.push(c);
        });
        res.on('end', () => {
          done();
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), cookies: asArray(res.headers['set-cookie']) });
        });
        res.on('error', (e) => { done(); reject(e); });
      });
      req.setTimeout(timeout, () => req.destroy(new TimeoutError(`O ESXi não respondeu em ${Math.round(timeout / 1000)} s.`)));
      req.on('error', (err) => { done(); reject(signal?.aborted?signal.reason:err instanceof IvmError ? err : new ProviderUnavailableError(`Falha de comunicação com o ESXi: ${err.message}`, { cause: err })); });
      req.end(body);
    });
  }

  private async rawCall(method: string, thisType: string, thisId: string, args: string, signal?:AbortSignal): Promise<{ result: Xml; cookies: string[]; text: string }> {
    const body = `${ENVELOPE_OPEN}<${method} xmlns="urn:vim25"><_this type="${thisType}">${esc(thisId)}</_this>${args}</${method}>${ENVELOPE_CLOSE}`;
    const t0 = Date.now();
    const res = await this.post(body, `urn:vim25/${this.apiVersion}`,signal);
    this.o.logger?.debug('vim call', { method, status: res.status, ms: Date.now() - t0 });
    let doc: Xml;
    try { doc = parseXml(res.text); } catch (e) {
      throw new ProviderUnavailableError(`Resposta inválida do ESXi (HTTP ${res.status}).`, { cause: e });
    }
    const fault = get(doc, 'Envelope', 'Body', 'Fault');
    if (fault) throw mapFault(str(fault, 'faultstring') ?? '', get(fault, 'detail'));
    if (res.status === 401 || res.status === 403) throw new AuthenticationError('O ESXi recusou o acesso (HTTP ' + res.status + ').');
    if (res.status !== 200) throw new ProviderUnavailableError(`O ESXi respondeu HTTP ${res.status}. Verifique se o endereço/porta são do serviço /sdk.`);
    const out = get(doc, 'Envelope', 'Body', `${method}Response`);
    return { result: isObj(out) ? out : {}, cookies: res.cookies, text: res.text };
  }

  /** Chamada autenticada; sessão expirada => novo login e UMA repetição (a operação não chegou a ser executada). */
  async callFull(method: string, thisType: string, thisId: string, args = '', signal?:AbortSignal): Promise<{ result: Xml; text: string }> {
    signal?.throwIfAborted();
    if(this.relogin)await this.relogin;
    signal?.throwIfAborted();
    const cookie=this.cookie;
    try {
      const r = await this.rawCall(method, thisType, thisId, args,signal);
      return { result: r.result, text: r.text };
    } catch (err) {
      if (!(err instanceof SessionExpired)) throw err;
      if (!this.creds) throw new AuthenticationError('Sessão expirada no ESXi. Conecte novamente.');
      this.o.logger?.info('sessão ESXi expirada; refazendo login');
      // Simultaneous read-only metrics and deployment requests must not replace
      // each other's renewed session or issue a second Login while NFC is active.
      if(this.relogin)await this.relogin;
      else if(this.cookie===cookie||!this.cookie){
        this.relogin=this.login(this.creds.user,this.creds.pass).finally(()=>{this.relogin=undefined;});
        await this.relogin;
      }
      try {
        const r = await this.rawCall(method, thisType, thisId, args,signal);
        return { result: r.result, text: r.text };
      } catch (e2) {
        if (e2 instanceof SessionExpired) throw new AuthenticationError('Sessão expirada no ESXi. Conecte novamente.');
        throw e2;
      }
    }
  }
  async call(method: string, thisType: string, thisId: string, args = '', signal?:AbortSignal): Promise<Xml> {
    return (await this.callFull(method, thisType, thisId, args,signal)).result;
  }

  async serviceContent(): Promise<ServiceContent> {
    if (this.content) return this.content;
    const { result } = await this.rawCall('RetrieveServiceContent', 'ServiceInstance', 'ServiceInstance', '');
    const rv = get(result, 'returnval');
    const apiVersion = str(rv, 'about', 'apiVersion') ?? '';
    if (!/^\d+\.\d+/.test(apiVersion)) throw new VersionMismatchError('O endpoint não parece ser um ESXi/vSphere (apiVersion ausente).');
    this.content = {
      rootFolder: str(rv, 'rootFolder') ?? '', propertyCollector: str(rv, 'propertyCollector') ?? '',
      sessionManager: str(rv, 'sessionManager') ?? '', viewManager: str(rv, 'viewManager') ?? '',
      fileManager: str(rv, 'fileManager') ?? '', ovfManager: str(rv, 'ovfManager') ?? '', taskManager: str(rv, 'taskManager') ?? '',
      fullName: str(rv, 'about', 'fullName') ?? 'VMware ESXi', version: str(rv, 'about', 'version') ?? '',
      build: str(rv, 'about', 'build') ?? '', apiVersion, apiType: str(rv, 'about', 'apiType') ?? '',
    };
    this.apiVersion = apiVersion.match(/^\d+\.\d+/)![0];
    return this.content;
  }

  async login(user: string, pass: string): Promise<void> {
    const c = await this.serviceContent();
    this.cookie = null;
    const { cookies } = await this.rawCall('Login', 'SessionManager', c.sessionManager,
      `<userName>${esc(user)}</userName><password>${esc(pass)}</password>`);
    const raw = cookies.map((x) => x.split(';')[0] ?? '').find((x) => x.startsWith('vmware_soap_session='));
    if (!raw) throw new ProviderUnavailableError('O ESXi não devolveu cookie de sessão após o login.');
    this.cookie = raw;
    this.creds = { user, pass };
  }

  async logout(): Promise<void> {
    if (!this.cookie || !this.content) return;
    try { await this.rawCall('Logout', 'SessionManager', this.content.sessionManager, ''); } catch { /* sessão expira sozinha */ }
    this.cookie = null; this.creds = null;
  }

  /** Streaming HTTP on the very same pinned host, with no redirects or untrusted destinations. */
  private async fileRequest(method: 'GET' | 'PUT' | 'POST', path: string,
    body?: { stream: Readable; size: number; type: string; progress: (bytes:number)=>void; headers?: Record<string,string> }, signal?: AbortSignal): Promise<http.IncomingMessage> {
    signal?.throwIfAborted();
    if (!this.cookie) throw new AuthenticationError('Sessão ESXi não autenticada.');
    const socket = await connectPinned(this.o.host, this.o.port, this.o.pin, 10000, TRANSFER_BUFFER);
    class OneShotAgent extends http.Agent { override createConnection() { return socket; } }
    const agent = new OneShotAgent({ keepAlive: true, maxSockets: 1 });
    const finish = () => { agent.destroy(); socket.destroy(); };
    try {
      signal?.throwIfAborted();
      socket.setNoDelay(true);
      let req!: http.ClientRequest;
      const response = new Promise<http.IncomingMessage>((resolve, reject) => {
        // Node supports a writable highWaterMark for outgoing requests; the
        // pinned TLS socket also uses the same bounded buffer.
        const options:http.RequestOptions & {highWaterMark:number}={ method, host: this.o.host, port: this.o.port, path, agent, highWaterMark:TRANSFER_BUFFER, signal,
          headers: { Cookie: this.cookie!, ...(body ? { 'Content-Length': body.size, 'Content-Type': body.type, ...body.headers } : {}) },
        };
        req = http.request(options, res => {
          if (res.statusCode === undefined || res.statusCode < 200 || res.statusCode >= 300) {
            const code = res.statusCode ?? 0;
            res.destroy(); req.destroy();
            reject(code === 401 || code === 403 ? new PermissionError('O ESXi recusou o acesso ao arquivo (HTTP '+code+').') :
              new ProviderUnavailableError('Transferência recusada pelo ESXi (HTTP '+code+').'));
            return;
          }
          res.once('close', finish);
          resolve(res);
        });
        req.setTimeout(60000,()=>req.destroy(new TimeoutError('A transferência ficou sem resposta por 60 segundos.')));
        req.on('error', reject);
      });
      if (!body) { req.end(); return await response; }
      let sent=0;
      const counter = new Transform({ highWaterMark:TRANSFER_BUFFER, transform(chunk:Buffer,_encoding,callback) {
        sent+=chunk.length;
        if(sent>body.size){callback(new ValidationError('O tamanho do arquivo mudou durante a transferência.'));return;}
        body.progress(sent);callback(null,chunk);
      } });
      const [res] = await Promise.all([response,pipeline(body.stream,counter,req,{signal})]);
      // Consume the response before accepting the transfer as successful.
      for await (const _ of res) { /* no response contents exposed */ }
      if(sent!==body.size)throw new ValidationError('Transferência incompleta.');
      return res;
    } catch (e) {
      finish();body?.stream.destroy();
      signal?.throwIfAborted();
      if(e instanceof IvmError)throw e;
      throw new ProviderUnavailableError('Falha de transferência com o ESXi.',{cause:e});
    }
  }
  private folderUrl(datastore:string,path:string) {
    const encoded=path.split('/').map(encodeURIComponent).join('/');
    return '/folder/'+encoded+'?dcPath=ha-datacenter&dsName='+encodeURIComponent(datastore);
  }
  async readDatastoreFile(datastore:string,path:string,signal?:AbortSignal) {
    return this.fileRequest('GET',this.folderUrl(datastore,path),undefined,signal);
  }
  async writeDatastoreFile(datastore:string,path:string,stream:Readable,size:number,progress:(bytes:number)=>void,signal?:AbortSignal) {
    await this.fileRequest('PUT',this.folderUrl(datastore,path),{stream,size,type:'application/octet-stream',progress,headers:{'If-None-Match':'*'}},signal);
  }
  async uploadLeaseFile(url:string,stream:Readable,size:number,create:boolean,progress:(bytes:number)=>void,signal?:AbortSignal) {
    // Standalone ESXi can return https://*/ha-nfc/...; other hosts use /nfc/.
    // Both remain confined to the same pinned HTTPS origin.
    const host=this.o.host.includes(':')?'['+this.o.host.replace(/^\[|\]$/g,'')+']':this.o.host;
    const expected=new URL('https://'+host+':'+this.o.port);
    const target=new URL(url);
    if(target.hostname==='*'){target.hostname=expected.hostname;if(!target.port)target.port=expected.port;}
    if(target.protocol!=='https:'||target.hostname!==expected.hostname||target.port!==expected.port||
       target.username||target.password||target.hash||
       !(target.pathname.startsWith('/nfc/')||target.pathname.startsWith('/ha-nfc/')))
      throw new ValidationError('O ESXi devolveu uma URL de transferência fora do host confiável.');
    await this.fileRequest(create?'PUT':'POST',target.pathname+target.search,{stream,size,progress,
      type:create?'application/octet-stream':'application/x-vnd.vmware-streamVmdk',...(create?{headers:{Overwrite:'t'}}:{})},signal);
  }

  async retrieve(type: string, paths: string[], objectSet: string, signal?:AbortSignal): Promise<MoProps[]> {
    const c = await this.serviceContent();
    const spec = `<specSet><propSet><type>${type}</type>${paths.map((p) => `<pathSet>${p}</pathSet>`).join('')}</propSet>${objectSet}</specSet>`;
    const r = await this.call('RetrieveProperties', 'PropertyCollector', c.propertyCollector, spec,signal);
    return asArray(get(r, 'returnval')).map((oc) => {
      const props: Record<string, unknown> = {};
      for (const ps of asArray(get(oc, 'propSet'))) { const name = str(ps, 'name'); if (name) props[name] = get(ps, 'val'); }
      return { type: String(get(oc, 'obj', '@_type') ?? type), id: str(oc, 'obj') ?? '', props };
    });
  }

  /** Native PropertyCollector retrieval of a session-scoped NFC lease (vSphere >=4.1).
   * Older HostAgents may only implement RetrieveProperties correctly. Read the
   * exact lease returned by ImportVApp; do not confuse a missing state with initialization. */
  async leaseProperties(id:string,paths:string[],signal?:AbortSignal):Promise<Record<string,unknown>>{
    const c=await this.serviceContent();
    const spec='<specSet><propSet><type>HttpNfcLease</type>'+paths.map(p=>'<pathSet>'+p+'</pathSet>').join('')+
      '</propSet><objectSet><obj type="HttpNfcLease">'+esc(id)+'</obj><skip>false</skip></objectSet></specSet>';
    const collect=(values:unknown)=>{
      const obj=asArray(values).find(o=>str(o,'obj')===id);
      if(!obj)return undefined;
      const props:Record<string,unknown>={};
      for(const ps of asArray(get(obj,'propSet'))){const name=str(ps,'name');if(name)props[name]=get(ps,'val');}
      return {props,missing:asArray(get(obj,'missingSet'))};
    };
    let found:ReturnType<typeof collect>;
    if(!this.legacyNfcProperties){
      try{
        const rv=get(await this.call('RetrievePropertiesEx','PropertyCollector',c.propertyCollector,spec+'<options/>',signal),'returnval');
        found=collect(get(rv,'objects'));
        const token=str(rv,'token');
        if(token)await this.call('CancelRetrievePropertiesEx','PropertyCollector',c.propertyCollector,'<token>'+esc(token)+'</token>');
      }catch(e){
        if(!(e instanceof UnsupportedOperationError))throw e;
        this.legacyNfcProperties=true;
      }
      if(found&&found.props[paths[0]!]!==undefined)return found.props;
    }
    // A legacy query is useful if an old HostAgent omits the object/property
    // from RetrievePropertiesEx. It is still a native, read-only SOAP operation.
    const legacy=collect(get(await this.call('RetrieveProperties','PropertyCollector',c.propertyCollector,spec,signal),'returnval'));
    if(legacy&&legacy.props[paths[0]!]!==undefined){this.legacyNfcProperties=true;return legacy.props;}
    const observed=legacy??found;
    const missing=observed?.missing.find(m=>str(m,'path')===paths[0]);
    const fault=get(missing,'fault');
    if(fault)throw mapFault(str(fault,'localizedMessage')??'Propriedade NFC indisponível: '+paths[0],get(fault,'fault')??fault);
    if(!observed)throw new ProviderUnavailableError('O ESXi não retornou o objeto da sessão NFC solicitada.');
    return observed.props;
  }

  /** Todos os objetos de um tipo (VirtualMachine, HostSystem, Datastore, Network...) via ContainerView recursivo. */
  async listObjects(type: string, paths: string[]): Promise<MoProps[]> {
    const c = await this.serviceContent();
    const v = await this.call('CreateContainerView', 'ViewManager', c.viewManager,
      `<container type="Folder">${esc(c.rootFolder)}</container><type>${type}</type><recursive>true</recursive>`);
    const viewId = str(v, 'returnval');
    if (!viewId) throw new ProviderUnavailableError('O ESXi não criou a visão de inventário.');
    try {
      return await this.retrieve(type, paths,
        `<objectSet><obj type="ContainerView">${esc(viewId)}</obj><skip>true</skip>` +
        '<selectSet xsi:type="TraversalSpec"><name>view</name><type>ContainerView</type><path>view</path><skip>false</skip></selectSet></objectSet>');
    } finally {
      await this.call('DestroyView', 'ContainerView', viewId).catch(() => undefined);
    }
  }

  /** Resposta SOAP bruta de RetrieveProperties (para ecoar dispositivos de volta ao host sem perder campos). */
  async retrieveText(type: string, paths: string[], objectSet: string): Promise<string> {
    const c = await this.serviceContent();
    const spec = `<specSet><propSet><type>${type}</type>${paths.map((p) => `<pathSet>${p}</pathSet>`).join('')}</propSet>${objectSet}</specSet>`;
    return (await this.callFull('RetrieveProperties', 'PropertyCollector', c.propertyCollector, spec)).text;
  }

  async getObject(type: string, id: string, paths: string[], signal?:AbortSignal): Promise<MoProps | null> {
    const r = await this.retrieve(type, paths, `<objectSet><obj type="${type}">${esc(id)}</obj></objectSet>`,signal);
    return r[0] ?? null;
  }
}

export { text, deepFind };
