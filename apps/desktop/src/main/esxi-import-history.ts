import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { EsxiRecentImport } from '@ivm/shared';

const MAX_RECENT=20;
const validPath=(p:unknown):p is string=>typeof p==='string'&&p.length<=32768&&isAbsolute(p)&&/\.(ova|ovf|vmx)$/i.test(p);
const validDate=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));

/** Local and bounded history. Only a native-selected path (never arbitrary renderer input)
 * is added. The history exposes opaque ids for reselecting a known file. */
export class EsxiImportHistory {
  private readonly file:string;
  private entries:EsxiRecentImport[]=[];
  private folder:string|undefined;
  constructor(dataDir:string){
    this.file=join(dataDir,'esxi-import-history.json');
    try{
      if(statSync(this.file).size>1024*1024)return;
      const saved=JSON.parse(readFileSync(this.file,'utf8')) as {folder?:unknown;entries?:unknown};
      if(typeof saved.folder==='string'&&isAbsolute(saved.folder))this.folder=saved.folder;
      if(Array.isArray(saved.entries))this.entries=saved.entries.filter((v:unknown):v is EsxiRecentImport=>{
        if(!v||typeof v!=='object')return false;
        const e=v as Partial<EsxiRecentImport>;
        return typeof e.id==='string'&&/^[0-9a-f-]{36}$/i.test(e.id)&&validPath(e.path)&&typeof e.name==='string'&&validDate(e.selectedAt)&&
          (e.importedAt===undefined||validDate(e.importedAt));
      }).slice(0,MAX_RECENT);
    }catch{/* first launch or invalid history: start empty */}
  }
  private save(){
    const tmp=this.file+'.tmp';
    try{writeFileSync(tmp,JSON.stringify({folder:this.folder,entries:this.entries}),{encoding:'utf8',mode:0o600});renameSync(tmp,this.file);}
    catch{try{unlinkSync(tmp);}catch{/* no temporary file */}}
  }
  list(){return this.entries.map(e=>({...e}));}
  resolve(id:string){
    const path=this.entries.find(e=>e.id===id)?.path;
    try{return path&&statSync(path).isFile()?path:undefined;}catch{return undefined;}
  }
  defaultPath(){try{return this.folder&&statSync(this.folder).isDirectory()?this.folder:undefined;}catch{return undefined;}}
  rememberFolder(path:string){if(!validPath(path))return;this.folder=dirname(path);this.save();}
  record(path:string,imported=false){
    if(!validPath(path))return;
    const previous=this.entries.find(e=>e.path===path);
    const now=new Date().toISOString();
    const next:EsxiRecentImport={id:previous?.id??randomUUID(),name:basename(path),path,selectedAt:now,
      ...(imported?{importedAt:now}:previous?.importedAt?{importedAt:previous.importedAt}:{})};
    this.entries=[next,...this.entries.filter(e=>e.path!==path)].slice(0,MAX_RECENT);
    this.folder=dirname(path);this.save();
  }
  remove(id:string){this.entries=this.entries.filter(e=>e.id!==id);this.save();}
}
