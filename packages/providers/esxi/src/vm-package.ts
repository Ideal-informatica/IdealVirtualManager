import { createReadStream } from 'node:fs';
import { lstat, open, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { ValidationError, type VmPackageFormat } from '@ivm/core';
import { asArray, get, parseXml } from './xml';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';

export const MAX_DESCRIPTOR=4*1024*1024;
export function datastorePath(value:unknown,root=true):string {
  if(typeof value!=='string'||value.length>2048)throw new ValidationError('Caminho de datastore inválido.');
  if(value===''&&root)return '';
  // eslint-disable-next-line no-control-regex
  if(!value||/[\\\u0000-\u001f\u007f]/.test(value)||value.split('/').some(p=>!p||p==='.'||p==='..'||p.length>255))
    throw new ValidationError('Caminho de datastore inválido.');
  return value;
}
export function childPath(parent:string,name:string) {
  if(name.includes('/'))throw new ValidationError('Nome de arquivo inválido.');
  return datastorePath(parent?parent+'/'+name:name,false);
}
export const parentPath=(path:string)=>path.includes('/')?path.slice(0,path.lastIndexOf('/')):'';
export const fileName=(path:string)=>path.split('/').at(-1)??'';
export function packageFormat(path:string):VmPackageFormat {
  const ext=path.toLowerCase().split('.').at(-1);
  if(ext!=='vmx'&&ext!=='ovf'&&ext!=='ova')throw new ValidationError('Selecione um arquivo VMX, OVF ou OVA.');
  return ext;
}
export function ovfInfo(xml:string) {
  if(!xml||Buffer.byteLength(xml)>MAX_DESCRIPTOR||/<!DOCTYPE|<!ENTITY/i.test(xml))throw new ValidationError('Descritor OVF inválido ou grande demais.');
  const envelope=get(parseXml(xml),'Envelope');
  if(!envelope)throw new ValidationError('Descritor OVF sem Envelope.');
  // Direct ESXi supports single VirtualSystem appliances; do not partially deploy vApps.
  if(!get(envelope,'VirtualSystem')||get(envelope,'VirtualSystemCollection')||Array.isArray(get(envelope,'VirtualSystem')))
    throw new ValidationError('Este importador suporta appliances OVF/OVA com uma única máquina virtual.');
  const networks=asArray(get(envelope,'NetworkSection','Network')).map(n=>get(n,'@_name')).filter((n):n is string=>typeof n==='string'&&!!n);
  if(new Set(networks).size!==networks.length||networks.length>128)throw new ValidationError('Redes do OVF inválidas.');
  return networks;
}
/** Edit only the in-memory descriptor, not the OVA/OVF or its virtual disks.
 * Remove ISO-backed CD/DVD Items from the standard VirtualHardwareSection.
 * Namespace prefixes, attributes and unrelated device order are preserved. */
export function withoutIsoMedia(xml:string):{xml:string;removed:number} {
  ovfInfo(xml);
  const opts={preserveOrder:true,ignoreAttributes:false,attributeNamePrefix:'@_',parseTagValue:false,parseAttributeValue:false,trimValues:false,commentPropName:'#comment'};
  type Node=Record<string,unknown>;
  function children(nodes:Node[],local:string):Node[][] {
    return nodes.flatMap(n=>Object.entries(n).flatMap(([key,value])=>key.split(':').at(-1)===local&&Array.isArray(value)?[value as Node[]]:[]));
  }
  function value(nodes:Node[],name:string):string {
    return children(nodes,name).flatMap(n=>n.map(v=>typeof v['#text']==='string'?v['#text']:'')).join('').trim();
  }
  const doc=new XMLParser(opts).parse(xml) as Node[];
  let removed=0;
  for(const envelope of children(doc,'Envelope'))for(const system of children(envelope,'VirtualSystem')){
    for(const hardware of children(system,'VirtualHardwareSection')){
      for(let i=hardware.length-1;i>=0;i--){
        const item=children([hardware[i]!],'Item')[0];
        if(!item)continue;
        const resource=value(item,'ResourceType'),subtype=value(item,'ResourceSubType'),host=value(item,'HostResource');
        if((resource==='15'||resource==='16')&&(/iso/i.test(subtype)||/\.iso(?:$|[?&#])/i.test(host)||/^ovf:\/file\//i.test(host)||/^\[/.test(host))){
          hardware.splice(i,1);removed++;
        }
      }
    }
  }
  return {xml:removed?new XMLBuilder({...opts,suppressEmptyNode:false}).build(doc):xml,removed};
}
export function packageMember(value:string):string {
  let path:string;
  try{path=decodeURIComponent(value);}catch{throw new ValidationError('Caminho de arquivo do OVF inválido.');}
  if(/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path))throw new ValidationError('O OVF referencia um arquivo externo.');
  return datastorePath(path.replace(/^\.\//,''),false);
}
export async function regularFile(path:string) {
  const info=await lstat(path);
  if(!info.isFile()||!Number.isSafeInteger(info.size))throw new ValidationError('A origem deve ser um arquivo regular, sem links simbólicos.');
  return info;
}
export async function localMember(root:string,path:string) {
  const safe=packageMember(path);
  const full=resolve(root,...safe.split('/'));
  const absolute=await realpath(full);
  if(absolute!==full||!absolute.startsWith(root+sep))throw new ValidationError('O pacote referencia um arquivo fora da pasta escolhida ou um link simbólico.');
  const stat=await regularFile(full);
  return {path:full,size:stat.size};
}
export async function descriptorFile(path:string) {
  const info=await regularFile(path);
  if(info.size>MAX_DESCRIPTOR)throw new ValidationError('Descritor OVF/VMX grande demais.');
  return readFile(path,'utf8');
}

interface TarMember { name:string; offset:number; size:number; directory:boolean }
function octal(data:Buffer) {
  const s=data.toString('ascii').replace(/\0.*$/,'').trim();
  if(!/^[0-7]+$/.test(s))throw new ValidationError('Cabeçalho TAR inválido ou formato OVA não suportado.');
  const n=Number.parseInt(s,8);
  if(!Number.isSafeInteger(n)||n<0)throw new ValidationError('Tamanho inválido no OVA.');
  return n;
}
function tarText(data:Buffer) {return data.toString('utf8').replace(/\0.*$/,'');}
export function tarHeader(header:Buffer,offset:number):TarMember|null {
  if(header.length!==512)throw new ValidationError('OVA truncado.');
  if(header.every(b=>b===0))return null;
  const checksum=octal(header.subarray(148,156));
  const sum=header.reduce((n,b,i)=>n+(i>=148&&i<156?32:b),0);
  if(checksum!==sum)throw new ValidationError('Checksum do cabeçalho OVA inválido.');
  const type=header[156];
  if(type!==0&&type!==48&&type!==53)throw new ValidationError('OVA deve usar TAR USTAR sem links, extensões PAX ou arquivos especiais.');
  const prefix=tarText(header.subarray(345,500));
  const raw=tarText(header.subarray(0,100));
  const name=(prefix?prefix+'/'+raw:raw).replace(/^\.\//,'').replace(/\/$/,'');
  const size=octal(header.subarray(124,136));
  return {name:datastorePath(name,false),offset:offset+512,size,directory:type===53};
}
export const TRANSFER_BUFFER=1024*1024;

export async function ovaIndex(path:string) {
  const stat=await regularFile(path);
  const fd=await open(path,'r');
  const members=new Map<string,TarMember>();
  let descriptor:TarMember|undefined;
  try{
    let next=0,ended=false;
    while(next+512<=stat.size){
      const h=Buffer.alloc(512);const {bytesRead}=await fd.read(h,0,512,next);
      if(bytesRead!==512)throw new ValidationError('OVA truncado.');
      const member=tarHeader(h,next);
      if(!member){ended=true;break;}
      next=member.offset+Math.ceil(member.size/512)*512;
      if(!Number.isSafeInteger(next)||next>stat.size||members.size>=10000)throw new ValidationError('OVA truncado ou com arquivos demais.');
      if(member.directory)continue;
      if(members.has(member.name))throw new ValidationError('OVA contém nomes duplicados.');
      members.set(member.name,member);
      if(member.name.toLowerCase().endsWith('.ovf')){
        if(descriptor)throw new ValidationError('OVA contém mais de um descritor OVF.');
        descriptor=member;
      }
    }
    if(!ended||!descriptor||descriptor.size>MAX_DESCRIPTOR)throw new ValidationError('Descritor OVF não encontrado ou OVA inválido.');
    const data=Buffer.alloc(descriptor.size);
    if((await fd.read(data,0,data.length,descriptor.offset)).bytesRead!==data.length)throw new ValidationError('OVA truncado.');
    const xml=data.toString('utf8');
    const folder=parentPath(descriptor.name);
    return {xml,open(member:string){
      const name=folder?folder+'/'+packageMember(member):packageMember(member);
      const item=members.get(name);
      if(!item)throw new ValidationError('Arquivo referenciado não encontrado no OVA: '+name);
      if(!item.size)throw new ValidationError('Arquivo vazio no OVA: '+name);
      return {size:item.size,stream:createReadStream(path,{start:item.offset,end:item.offset+item.size-1,highWaterMark:TRANSFER_BUFFER})};
    }};
  }finally{await fd.close();}
}

/** OVA format requires the descriptor first. Inspect it without downloading the entire appliance. */
export async function remoteOvaDescriptor(stream:Readable) {
  let data=Buffer.alloc(0),member:TarMember|null|undefined;
  try{
    for await(const chunk of stream){
      const b=Buffer.from(chunk as Uint8Array);
      const limit=member?512+member.size:512+MAX_DESCRIPTOR;
      data=Buffer.concat([data,b.subarray(0,Math.max(0,limit-data.length))]);
      if(!member&&data.length>=512){
        member=tarHeader(data.subarray(0,512),0);
        if(!member||member.directory||!member.name.toLowerCase().endsWith('.ovf')||member.size>MAX_DESCRIPTOR)
          throw new ValidationError('O OVA remoto deve iniciar pelo descritor OVF (formato padrão).');
      }
      if(member&&data.length>=512+member.size)return data.subarray(512,512+member.size).toString('utf8');
    }
    throw new ValidationError('OVA remoto truncado.');
  }finally{stream.destroy();}
}
export async function readDescriptor(stream:Readable) {
  let size=0;const data:Buffer[]=[];
  try{for await(const chunk of stream){const b=Buffer.from(chunk as Uint8Array);size+=b.length;
    if(size>MAX_DESCRIPTOR)throw new ValidationError('Descritor grande demais.');
    data.push(b);
  }return Buffer.concat(data).toString('utf8');}finally{stream.destroy();}
}

export async function inspectVmxFolder(vmx:string) {
  const root=await realpath(dirname(vmx));
  if(await realpath(vmx)!==join(root,basename(vmx)))throw new ValidationError('VMX de origem inválido.');
  const files:{local:string;path:string;size:number}[]=[];const directories:string[]=[];
  async function walk(dir:string,depth:number){
    if(depth>32)throw new ValidationError('Estrutura de backup profunda demais.');
    for(const entry of await readdir(dir,{withFileTypes:true})){
      // Locks, memory/suspend and runtime logs aren't needed when restoring a powered-off VM.
      if(/(?:\.lck|\.vmem|\.vmss|\.vswp|\.log)$/i.test(entry.name))continue;
      const full=join(dir,entry.name);const path=datastorePath(relative(root,full).split(sep).join('/'),false);
      if(entry.isSymbolicLink())throw new ValidationError('Remova links simbólicos da pasta de backup.');
      if(entry.isDirectory()){directories.push(path);await walk(full,depth+1);}
      else if(entry.isFile()){const stat=await regularFile(full);files.push({local:full,path,size:stat.size});}
      else throw new ValidationError('Arquivo especial não suportado na pasta de backup.');
      if(files.length+directories.length>10000)throw new ValidationError('A pasta de backup tem arquivos demais.');
    }
  }
  await walk(root,0);
  if(files.filter(f=>/\.vmx$/i.test(f.path)).length!==1)throw new ValidationError('Selecione uma pasta de backup contendo apenas uma máquina VMX.');
  const paths=new Set(files.map(f=>f.path));
  const check=(path:string,folder='')=>{
    const value=path.replaceAll('\\','/');
    if(/^(?:\[|\/|[A-Za-z]:)/.test(value))throw new ValidationError('O backup referencia um disco fora da pasta selecionada: '+path);
    const safe=datastorePath(folder?folder+'/'+value:value,false);
    if(!paths.has(safe))throw new ValidationError('Disco referenciado não encontrado na pasta de backup: '+path);
  };
  const config=await descriptorFile(vmx);
  for(const m of config.matchAll(/^\s*[^#\r\n=]+\.fileName\s*=\s*"([^"]+\.vmdk)"\s*$/gim))check(m[1]!);
  for(const file of files.filter(f=>/\.vmdk$/i.test(f.path)&&f.size<=MAX_DESCRIPTOR)){
    const content=await readFile(file.local,'utf8');
    if(!/^# Disk DescriptorFile/m.test(content))continue;
    for(const m of content.matchAll(/^(?:\s*parentFileNameHint\s*=\s*|\s*(?:RW|RDONLY|NOACCESS)\s+\d+\s+\S+\s+)"([^"]+)"/gim))check(m[1]!,parentPath(file.path));
  }
  return {files,directories,vmx:basename(vmx)};
}
