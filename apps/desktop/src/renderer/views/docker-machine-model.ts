// Inventário lógico: nomes são estáveis ao recriar containers e tarefas de serviços.
export interface MachinePin { key:string; name:string; image:string }
export type MachinePreferences = Record<string, { pins:MachinePin[]; replicas:Record<string,number> }>;
const preferenceKey='ivm.docker.machines.v1';
const validKey=(v:unknown): v is string => typeof v==='string' && /^(container|swarm):[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/.test(v);
export const machineKey = (row:string[]) => row[7] ? 'swarm:'+row[7] : 'container:'+row[1];
export const isMachineKey = validKey;
export function readMachinePreferences():MachinePreferences {
  try {
    const data:unknown=JSON.parse(localStorage.getItem(preferenceKey)||'{}');
    const result:MachinePreferences=Object.create(null);
    if(!data||typeof data!=='object'||Array.isArray(data))return result;
    for(const [id,value] of Object.entries(data)){
      if(!value||typeof value!=='object')continue;
      const pins:MachinePin[]=Array.isArray(value.pins)?value.pins.filter((p:MachinePin)=>p && validKey(p.key) && typeof p.name==='string'&&typeof p.image==='string').slice(0,2000):[];
      const replicas:Record<string,number>=Object.create(null);
      if(value.replicas&&typeof value.replicas==='object')for(const [key,count] of Object.entries(value.replicas)){
        if(validKey(key)&&typeof count==='number'&&Number.isSafeInteger(count)&&count>0&&count<=1000)replicas[key]=count;
      }
      result[id]={pins,replicas};
    }
    return result;
  }catch{return Object.create(null) as MachinePreferences;}
}
export function writeMachinePreferences(data:MachinePreferences){
  try{localStorage.setItem(preferenceKey,JSON.stringify(data));}catch{/* Workspace preference only. */}
}
export function replicasOf(value:string|undefined):[number,number] | undefined {
  const m=/^(\d+)\/(\d+)(?:\s|$)/.exec(value??'');
  if(!m)return undefined;
  const actual=Number(m[1]),desired=Number(m[2]);
  return Number.isSafeInteger(actual)&&Number.isSafeInteger(desired)?[actual,desired]:undefined;
}
// Normalized rows keep the existing presentation fields. [0] stable machine key,
// [9] current Docker ID, [10] kind, [11] service mode, [12] replica count.
export function machineInventory(containers:string[][],services:string[][]):string[][]{
  const result:string[][]=[];
  const groups=new Map<string,string[][]>();
  for(const row of containers){
    if(!/^[a-f0-9]{64}$/.test(row[0]??'')||!validKey(machineKey(row)))continue;
    if(row[7]){
      const tasks=groups.get(row[7])??[];tasks.push(row);groups.set(row[7],tasks);
    }else result.push([machineKey(row),...row.slice(1,9),...Array(Math.max(0,9-row.length)).fill(''),row[0]!, 'container','','']);
  }
  const names=new Set<string>();
  for(const service of services){
    const [id,name,image,mode,count,ports]=service;
    if(!id||!/^[a-z0-9]{25}$/.test(id)||!name||!validKey('swarm:'+name)||names.has(name))continue;
    names.add(name);
    const tasks=(groups.get(name)??[]).filter(t=>t[3]==='running');
    const nets=[...new Set(tasks.flatMap(t=>(t[8]??'').split(',').map(n=>n.trim()).filter(Boolean)))].join(', ');
    const replica=replicasOf(count);
    const state=replica ? replica[0]>0?'running':replica[1]>0?'restarting':'exited' : tasks.length?'running':'unknown';
    result.push(['swarm:'+name,name,image??'',state,count??'',ports??'','',name,nets,id,'service',mode??'',count??'']);
  }
  // Workers cannot administer the service. Represent only locally running tasks,
  // never turn old shutdown tasks into separate machines.
  for(const [name,tasks] of groups){
    if(names.has(name))continue;
    const running=tasks.filter(t=>t[3]==='running');
    if(!running.length)continue;
    const sample=running[0]!;
    const nets=[...new Set(running.flatMap(t=>(t[8]??'').split(',').map(n=>n.trim()).filter(Boolean)))].join(', ');
    result.push(['swarm:'+name,name,sample[2]??'','running',String(running.length)+' tarefa(s) local(is)',sample[5]??'','',name,nets,'','worker','','']);
  }
  return result;
}
export function withPinnedMachines(rows:string[][],pins:MachinePin[]){
  const keys=new Set(rows.map(r=>r[0]));
  return [...rows,...pins.filter(p=>!keys.has(p.key)).map(p=>[p.key,p.name,p.image,'missing','','','',p.key.startsWith('swarm:')?p.name:'','','','missing','',''])];
}
