import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, rename, stat, unlink } from 'node:fs/promises';
import { posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Client, type ClientChannel } from 'ssh2';
import { ProviderUnavailableError, ValidationError } from '@ivm/core';
import type { SftpChannel, SftpFileInfo, SftpOptions } from './index';
import type { TextDocument } from './editor';
import { dockerStorageCommand, storageReadOnly, validateDockerStorage, type DockerStorageTarget } from './docker-storage';

// Comandos fixos; os caminhos são argumentos do shell, jamais código.
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const absolutePath = (path: string) => {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 4096 || /[\0\r\n]/.test(path))
    throw new ValidationError('Caminho absoluto inválido.');
  return posix.normalize(path);
};
const filePath = (path: string) => {
  const p = absolutePath(path);
  if (p === '/') throw new ValidationError('A raiz não pode ser alterada.');
  return p;
};
export function containerFileCommand(id: string, script: string, args: string[]) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new ValidationError('ID de container inválido.');
  return ['docker','--host','unix:///var/run/docker.sock','exec','-i','--user','0',id,'/bin/sh','-c',quote(script),'ivm',...args.map(quote)].join(' ');
}
const scripts = {
  list: 'set -e; d=$1; test -d "$d"; for p in "$d"/.[!.]* "$d"/..?* "$d"/*; do [ -e "$p" ] || [ -L "$p" ] || continue; if [ -L "$p" ]; then k=symlink; elif [ -d "$p" ]; then k=directory; elif [ -f "$p" ]; then k=file; else k=other; fi; a=$(stat -c "%s %Y %a" "$p") || exit 1; printf "%s\\0%s\\0%s\\0" "${p##*/}" "$k" "$a"; done',
  info: 'test -f "$1" && test ! -L "$1" && stat -c "%s %a %u %g" "$1"',
  read: 'test -f "$1" && test ! -L "$1" && cat "$1"',
  mkdir: 'mkdir "$1"',
  rename: 'set -e; test -e "$1"; test ! -L "$1"; test ! -e "$2"; test ! -L "$2"; mv -nT "$1" "$2"; test ! -e "$1"',
  removeFile: 'test -f "$1" && test ! -L "$1" && rm "$1"',
  removeDirectory: 'test -d "$1" && test ! -L "$1" && rmdir "$1"',
  exists: 'if [ -e "$1" ] || [ -L "$1" ]; then printf 1; else printf 0; fi',
  // A gravação é temporária no mesmo diretório. ln impede substituição não autorizada.
  upload: 'set -eu; umask 077; t=$2; trap \'rm -f "$t"\' EXIT HUP INT TERM; set -C; cat > "$t"; test "$(stat -c %s "$t")" = "$3"; if [ "$4" = yes ] && [ -f "$1" ] && [ ! -L "$1" ]; then mv -fT "$t" "$1"; else test ! -e "$1"; test ! -L "$1"; ln -T "$t" "$1"; fi',
  // Edita somente arquivos regulares, preserva proprietário/modo e detecta alterações concorrentes.
  edit: 'set -eu; p=$1; t=$2; test -f "$p"; test ! -L "$p"; test "$(stat -c "%a %u %g" "$p")" = "$5"; test "$(sha256sum "$p" | cut -d " " -f 1)" = "$3"; umask 077; trap \'rm -f "$t"\' EXIT HUP INT TERM; set -C; : > "$t"; cp -p "$p" "$t"; set +C; cat > "$t"; test "$(stat -c %s "$t")" = "$4"; test "$(stat -c "%a %u %g" "$t")" = "$5"; test ! -L "$p"; test "$(stat -c "%a %u %g" "$p")" = "$5"; test "$(sha256sum "$p" | cut -d " " -f 1)" = "$3"; mv -fT "$t" "$p"',
} as const;
type Script = keyof typeof scripts;
export function dockerStorageFileCommand(target:DockerStorageTarget, script:Script, args:string[]){
  return dockerStorageCommand(validateDockerStorage(target),script,scripts[script],args);
}
const fingerprint = (key: Buffer | string) => 'SHA256:' + createHash('sha256').update(Buffer.from(key)).digest('base64').replace(/=+$/, '');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const maxText = 2 * 1024 * 1024;

export async function openDockerFiles(o: SftpOptions, id: string | DockerStorageTarget): Promise<SftpChannel> {
  const target=typeof id==='string'?null:validateDockerStorage(id);
  if (typeof id==='string'&&!/^[a-f0-9]{64}$/.test(id)) throw new ValidationError('ID de container inválido.');
  const readOnly=target!==null&&storageReadOnly(target);
  const writable=()=>{if(readOnly)throw new ValidationError('Armazenamento aberto em somente leitura.');};
  const client = new Client();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { client.destroy(); reject(new ProviderUnavailableError('Tempo esgotado na conexão Docker.')); }, o.timeoutMs ?? 15000);
    client.once('ready', () => { clearTimeout(timer); resolve(); });
    client.on('error', () => { clearTimeout(timer); reject(new ProviderUnavailableError('Falha na conexão SSH do container.')); });
    client.on('close', () => { clearTimeout(timer); reject(new ProviderUnavailableError('Conexão SSH encerrada.')); });
    client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, cb) => cb(prompts.map(() => o.password ?? '')));
    client.connect({host:o.host,port:o.port,username:o.username,readyTimeout:o.timeoutMs ?? 15000,keepaliveInterval:15000,keepaliveCountMax:4,
      ...(o.password !== undefined ? {password:o.password,tryKeyboard:true} : {}),
      ...(o.privateKey !== undefined ? {privateKey:o.privateKey,...(o.passphrase !== undefined ? {passphrase:o.passphrase} : {})} : {}),
      hostVerifier: (fingerprintKey: Buffer | string) => fingerprint(fingerprintKey) === o.pin,
    });
  });
  function start(script: Script, args: string[]) {
    return new Promise<{ stream: ClientChannel; completed: Promise<void> }>((resolve,reject) => {
      const command=target?dockerStorageFileCommand(target,script,args):containerFileCommand(id as string,scripts[script],args);
      client.exec(command, (err,stream) => {
        if (err) { reject(new ProviderUnavailableError('Canal do container indisponível.')); return; }
        stream.stderr.resume();
        const completed = new Promise<void>((ok,fail) => {
          stream.once('error', () => fail(new ProviderUnavailableError('Transferência interrompida.')));
          stream.once('close', (code: number | null) => code === 0 ? ok() : fail(new ValidationError(target
            ? (code===72?'Montagem indisponível ou não suportada neste nó. Se for Swarm, acesse o nó que contém os dados.'
              : code===73?'Montagem protegida contra gravação.' : code===75?'Não foi possível obter a imagem auxiliar Alpine. Confira acesso ao registry.'
              : 'Não foi possível acessar os arquivos. Confira se o recurso existe, o Docker, Python 3, as permissões e se o caminho é uma pasta ou arquivo regular.')
            : 'Operação recusada pelo container. Confira se está em execução, possui /bin/sh e utilitários básicos, e se o caminho é acessível.')));
        });
        // O consumidor pode falhar antes do fechamento do canal.
        void completed.catch(() => undefined);
        resolve({stream,completed});
      });
    });
  }
  async function collect(script: Script, args: string[], limit = 4 * 1024 * 1024, input?: Buffer) {
    const {stream,completed} = await start(script,args);
    const chunks: Buffer[] = []; let size = 0;
    try {
      stream.end(input);
      for await (const part of stream) {
        const bytes = Buffer.from(part); size += bytes.length;
        if (size > limit) throw new ValidationError('Resposta muito grande. Use o download ou uma pasta menor.');
        chunks.push(bytes);
      }
      await completed;
      return Buffer.concat(chunks);
    } catch (e) { stream.destroy(); throw e; }
  }
  async function info(path: string) {
    const result = (await collect('info',[path],256)).toString().trim().split(' ');
    const size = Number(result[0]); const attrs = result.slice(1).join(' ');
    if (!Number.isSafeInteger(size) || size < 0 || !/^[0-7]{1,4} \d+ \d+$/.test(attrs)) throw new ValidationError('Atributos inválidos.');
    return {size,attrs};
  }
  let initialList: SftpFileInfo[]|undefined;
  const channel: SftpChannel = {
    home:'/', ...(readOnly?{readOnly:true}:{}),
    async list(path) {
      const dir = absolutePath(path);
      if(dir==='/'&&initialList){const cached=initialList;initialList=undefined;return cached;}
      const parts = (await collect('list',[dir])).toString('utf8').split('\0');
      if (parts.pop() !== '' || parts.length % 3 !== 0) throw new ValidationError('Listagem inválida.');
      const files: SftpFileInfo[] = [];
      for (let i=0;i<parts.length;i+=3) {
        const name=parts[i]!,kind=parts[i+1]! as SftpFileInfo['kind'];
        const [size,mtime,permissions]=parts[i+2]!.split(' ');
        if (!name || name === '.' || name === '..' || name.includes('/') || !['directory','file','symlink','other'].includes(kind)) continue;
        files.push({name,path:posix.join(dir,name),kind,size:Number(size)||0,modifiedAt:Number(mtime)>0 ? new Date(Number(mtime)*1000).toISOString() : null,permissions:permissions??'—'});
      }
      return files.sort((a,b)=> Number(b.kind==='directory')-Number(a.kind==='directory') || a.name.localeCompare(b.name));
    },
    async exists(path) { return (await collect('exists',[absolutePath(path)],16)).toString() === '1'; },
    async mkdir(path) { writable(); await collect('mkdir',[filePath(path)]); },
    async rename(path,target) { writable(); await collect('rename',[filePath(path),filePath(target)]); },
    async remove(path,kind) { writable(); await collect(kind==='file'?'removeFile':'removeDirectory',[filePath(path)]); },
    async upload(localPath,remotePath,overwrite=false,onProgress) {
      writable();
      const remote=filePath(remotePath), local=await stat(localPath);
      if (!local.isFile()) throw new ValidationError('Selecione um arquivo comum.');
      if (!overwrite && await channel.exists(remote)) throw new ValidationError('O arquivo já existe no container.');
      const temp=posix.join(posix.dirname(remote),'.ivm-upload-'+randomUUID());
      const {stream,completed}=await start('upload',[remote,temp,String(local.size),overwrite?'yes':'no']);
      let transferred=0;
      const source=createReadStream(localPath);
      source.on('data',(part:Buffer | string)=>{ transferred+=Buffer.byteLength(part); onProgress?.(transferred,local.size); });
      stream.resume();
      try { await pipeline(source,stream); await completed; }
      catch(e){ stream.destroy(); throw e; }
    },
    async download(remotePath,localPath,overwrite=false,onProgress) {
      const remote=filePath(remotePath), meta=await info(remote);
      const temp=localPath+'.ivm-'+randomUUID();
      const {stream,completed}=await start('read',[remote]);
      let transferred=0;
      stream.end();
      try {
        stream.on('data',(part:Buffer)=>{transferred+=part.length; onProgress?.(transferred,meta.size);});
        await pipeline(stream,createWriteStream(temp,{flags:'wx'})); await completed;
        if (transferred!==meta.size) throw new ValidationError('O arquivo mudou durante a transferência.');
        if (overwrite) await rename(temp,localPath);
        else { await link(temp,localPath); await unlink(temp); }
      } catch(e) { stream.destroy(); await unlink(temp).catch(()=>undefined); throw e; }
    },
    async editText(path): Promise<TextDocument> {
      const remote=filePath(path);
      const load=async()=>{
        const meta=await info(remote);
        if (meta.size>maxText) throw new ValidationError('O editor aceita arquivos de até 2 MiB.');
        const bytes=await collect('read',[remote],maxText);
        if(bytes.length!==meta.size) throw new ValidationError('Arquivo alterado durante a leitura.');
        return {bytes,attrs:meta.attrs};
      };
      let original=await load();
      const bom=original.bytes.subarray(0,3).equals(Buffer.from([239,187,191]));
      let text:string;
      try { text=new TextDecoder('utf-8',{fatal:true}).decode(original.bytes); }
      catch { throw new ValidationError('Este arquivo não é texto UTF-8.'); }
      const crlf=text.includes('\r\n');
      if(text.includes('\0') || /\r(?!\n)/.test(text) || (crlf && /(^|[^\r])\n/.test(text))) throw new ValidationError('Arquivo binário ou com quebras de linha mistas.');
      return {text:text.replace(/\r\n/g,'\n'),bom,eol:crlf?'CRLF':'LF',async save(value) {
        writable();
        if (typeof value!=='string'||value.includes('\0')||value.length>maxText) throw new ValidationError('Texto inválido.');
        const normalized=value.replace(/\r\n?/g,'\n');
        const bytes=Buffer.from((bom?'\uFEFF':'')+(crlf?normalized.replace(/\n/g,'\r\n'):normalized));
        if(bytes.length>maxText || (parseInt(original.attrs.split(' ')[0]!,8)&0o7000)) throw new ValidationError('Tamanho ou atributos não suportados.');
        const current=await load();
        if(!current.bytes.equals(original.bytes)||current.attrs!==original.attrs) throw new ValidationError('O arquivo mudou. Reabra antes de salvar.');
        await collect('edit',[remote,posix.join(posix.dirname(remote),'.ivm-'+randomUUID()),hash(original.bytes),String(bytes.length),original.attrs],4096,bytes);
        original={bytes,attrs:original.attrs};
      }};
    },
    close(){client.end();},
  };
  try { const listed=await channel.list('/'); if(target)initialList=listed; return channel; }
  catch(e){channel.close();throw e;}
}
