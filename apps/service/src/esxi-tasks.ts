import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { redactString } from '@ivm/security';
import type { DatastoreProgress, EsxiTaskEntry } from '@ivm/core';

const terminal=(s:EsxiTaskEntry['state'])=>s!=='running'&&s!=='queued';
const clean=(value:string)=>redactString(value).slice(0,800);

/** Bounded local history. Persist phase changes, not every byte transferred. */
export class EsxiTasks {
  private entries:EsxiTaskEntry[]=[];
  constructor(private readonly now:()=>Date,private readonly file?:string){
    if(!file)return;
    try{
      if(statSync(file).size>8*1024*1024)return;
      const raw:unknown=JSON.parse(readFileSync(file,'utf8'));
      if(Array.isArray(raw))this.entries=raw.filter((e):e is EsxiTaskEntry=>e&&typeof e.id==='string'&&typeof e.connectionId==='string'&&typeof e.startedAt==='string'&&typeof e.action==='string'&&typeof e.target==='string'&&['queued','running','succeeded','failed','cancelled','unknown'].includes(e.state)&&Array.isArray(e.log)&&e.log.every((l:unknown)=>!!l&&typeof l==='object'&&'message' in l&&typeof l.message==='string'&&'at' in l&&typeof l.at==='string')).slice(0,200);
      for(const e of this.entries)if(!terminal(e.state)&&!e.remoteId){
        e.state='unknown';e.log.push({at:this.at(),message:'IVM foi encerrado antes de confirmar o resultado. Confira o ESXi.'});
      }
      this.save();
    }catch{/* no history yet, or damaged local history */}
  }
  private at(){return this.now().toISOString();}
  private save(){
    this.entries=[...this.entries.filter(e=>!terminal(e.state)),...this.entries.filter(e=>terminal(e.state)).slice(0,200)].sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
    if(!this.file)return;
    try{writeFileSync(this.file+'.tmp',JSON.stringify(this.entries),{mode:0o600});renameSync(this.file+'.tmp',this.file);}catch{/* journal failure must never interrupt a remote operation */}
  }
  private log(e:EsxiTaskEntry,message:string){
    e.log.push({at:this.at(),message:clean(message)});
    if(e.log.length>40)e.log.splice(1,e.log.length-40);
  }
  start(connectionId:string,action:string,target:string){
    const e:EsxiTaskEntry={id:randomUUID(),connectionId,action:clean(action),target:clean(target),state:'running',startedAt:this.at(),log:[]};
    this.log(e,'Tarefa iniciada.');this.entries.unshift(e);this.save();return e;
  }
  progress(e:EsxiTaskEntry,p:DatastoreProgress){
    if(terminal(e.state))return;
    const phase=clean(p.phase), changed=e.progress?.phase!==phase;
    e.progress={...p,phase,item:clean(p.item)};
    if(changed){this.log(e,phase);this.save();}
  }
  update(e:EsxiTaskEntry,state:EsxiTaskEntry['state'],message?:string,remoteId?:string){
    if(terminal(e.state))return;
    e.state=state;
    if(remoteId)e.remoteId=remoteId;
    if(terminal(state)&&state!=='unknown')e.finishedAt=this.at();
    this.log(e,message??({queued:'Aguardando execução no ESXi.',running:'Em execução no ESXi.',succeeded:'Concluída.',failed:'Falhou.',cancelled:'Cancelada.',unknown:'Resultado não confirmado. Confira o ESXi.'}[state]));
    this.save();
  }
  pending(connectionId:string){return this.entries.filter(e=>e.connectionId===connectionId&&!terminal(e.state)&&e.remoteId);}
  list(connectionId:string){return this.entries.filter(e=>e.connectionId===connectionId);}
}
