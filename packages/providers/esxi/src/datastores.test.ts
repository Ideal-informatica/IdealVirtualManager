import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EsxiProvider, VimClient } from './index';
import type { DatastoreProgress } from '@ivm/core';
import { startFakeEsxi, type FakeEsxi } from './testing/fake-esxi';
import { datastorePath, ovaIndex, ovfInfo, packageMember, withoutIsoMedia } from './vm-package';
import { str, isMoRef, isNfcLeaseRef } from './xml';
let fake:FakeEsxi;
let temp:string;
const ovf='<Envelope xmlns:ovf="http://schemas.dmtf.org/ovf/envelope/1"><NetworkSection><Network ovf:name="source-net"/></NetworkSection><VirtualSystem ovf:id="appliance"><Name>Appliance</Name></VirtualSystem></Envelope>';
const make=(readOnly=false)=>new EsxiProvider({connection:{id:'c1',name:'Lab',platform:'esxi',host:fake.host,port:fake.port,readOnly,enabled:true,tlsFingerprintSha256:fake.fingerprint,secretRef:'conn-c1',username:fake.user,createdAt:'',updatedAt:''},secret:fake.password,pollIntervalMs:5,requestTimeoutMs:2000});
function tar(name:string,content:Buffer){
  const header=Buffer.alloc(512);
  header.write(name,0,'utf8');header.write('0000644\0',100,'ascii');header.write('0000000\0',108,'ascii');header.write('0000000\0',116,'ascii');
  header.write(content.length.toString(8).padStart(11,'0')+'\0',124,'ascii');
  header.fill(32,148,156);header[156]=48;header.write('ustar\0',257,'ascii');header.write('00',263,'ascii');
  const sum=header.reduce((n,b)=>n+b,0);header.write(sum.toString(8).padStart(6,'0')+'\0 ',148,'ascii');
  return Buffer.concat([header,content,Buffer.alloc((512-content.length%512)%512)]);
}
const ova=()=>Buffer.concat([tar('machine.ovf',Buffer.from(ovf)),tar('disk.vmdk',Buffer.from('disk')),Buffer.alloc(1024)]);
const options=(name:string)=>({name,datastoreId:'c1:datastore-1',provisioning:'thin' as const,networks:[{source:'source-net',networkId:'c1:network-1'}]});
beforeAll(async()=>{fake=await startFakeEsxi();temp=await mkdtemp(join(tmpdir(),'ivm-datastore-tests-'));});
afterAll(async()=>{await fake.close();await rm(temp,{recursive:true,force:true});});

it('ESXi 6.5 exige fileOwner em FileQueryFlags e aceita a consulta completa do explorador',async()=>{
  const client=new VimClient({host:fake.host,port:fake.port,pin:fake.fingerprint});
  await client.login(fake.user,fake.password);
  try{
    await expect(client.call('SearchDatastore_Task','HostDatastoreBrowser','browser-1',
      '<datastorePath>[datastore1]</datastorePath><searchSpec><details><fileType>true</fileType><fileSize>true</fileSize><modification>true</modification></details></searchSpec>')).rejects.toThrow(/Required property fileOwner/);
  }finally{await client.logout();}
  const p=make();await p.connect();
  try{
    expect(await p.datastores.browse('c1:datastore-1','')).toEqual(expect.arrayContaining([expect.objectContaining({name:'backup',kind:'directory'})]));
    expect(await p.datastores.browse('c1:datastore-1','backup')).toEqual(expect.arrayContaining([expect.objectContaining({name:'backup.vmx',kind:'file'})]));
  }finally{await p.disconnect();}
});

it('preserva a referência longa da tarefa HostAgent e consulta seu estado sem truncar',async()=>{
  const client=new VimClient({host:fake.host,port:fake.port,pin:fake.fingerprint});
  await client.login(fake.user,fake.password);
  const p=make();await p.connect();
  try{
    const result=await client.call('SearchDatastore_Task','HostDatastoreBrowser','browser-1',
      '<datastorePath>[datastore1]</datastorePath><searchSpec><details><fileType>true</fileType><fileSize>true</fileSize><modification>true</modification><fileOwner>false</fileOwner></details></searchSpec>');
    const id=str(result,'returnval')!;
    expect(id.length).toBeGreaterThan(64);
    expect(isMoRef(id)).toBe(true);
    expect((await p.getTask(id)).id).toBe(id);
    expect((await p.getTask('c1:'+id)).state).toBe('succeeded');
    expect(isMoRef('x'.repeat(513))).toBe(false);
    expect(isMoRef('invalid<id>')).toBe(false);
    await expect(p.getTask('invalid<id>')).rejects.toThrow(/Identificador de tarefa inválido/);
    expect(await p.datastores.browse('c1:datastore-1','backup')).toEqual(expect.arrayContaining([expect.objectContaining({name:'backup.vmx',kind:'file'})]));
  }finally{await p.disconnect();await client.logout();}
});

it('lista pastas, tamanho e espaço, cria diretório, envia/baixa via HTTPS autenticado sem sobrescrever',async()=>{
  const p=make();await p.connect();
  expect(await p.datastores.listStores()).toEqual([{id:'c1:datastore-1',name:'datastore1',accessible:true,capacity:500*1024**3,freeSpace:200*1024**3,uncommitted:400*1024**3}]);
  expect(await p.datastores.browse('c1:datastore-1','')).toEqual(expect.arrayContaining([expect.objectContaining({name:'backup',kind:'directory'}),expect.objectContaining({name:'install.iso',size:3})]));
  await p.datastores.mkdir('c1:datastore-1','','New Folder');
  const file=join(temp,'space test.txt');await writeFile(file,'hello');
  const upload=vi.fn<(e:DatastoreProgress)=>void>();
  await p.datastores.upload('c1:datastore-1','New Folder',[file],upload);
  expect(upload).toHaveBeenLastCalledWith(expect.objectContaining({transferDirection:'upload',transferred:5,total:5}));
  expect(fake.datastoreFiles.get('New Folder/space test.txt')?.toString()).toBe('hello');
  await expect(p.datastores.upload('c1:datastore-1','New Folder',[file],()=>undefined)).rejects.toThrow(/Já existe/);
  const output=join(temp,'download.txt'),download=vi.fn<(e:DatastoreProgress)=>void>();
  await p.datastores.download('c1:datastore-1','New Folder/space test.txt',output,download);
  expect(download).toHaveBeenLastCalledWith(expect.objectContaining({transferDirection:'download',transferred:5,total:5}));
  expect(await readFile(output,'utf8')).toBe('hello');
  await expect(p.datastores.download('c1:datastore-1','New Folder/space test.txt',output,()=>undefined)).rejects.toThrow(/já existe/);
  await expect(p.datastores.browse('other:datastore-1','')).rejects.toThrow(/pertence/);
  await p.disconnect();
},20000);

it('registra VMX remoto no lugar e envia backup local completo em pasta nova',async()=>{
  const p=make();await p.connect();
  await p.datastores.deploy({kind:'datastore',datastoreId:'c1:datastore-1',path:'backup/backup.vmx'},options('Backup remoto'),()=>undefined);
  expect(fake.stats.methods).toContain('RegisterVM_Task');expect(fake.vms.size).toBe(5);
  await expect(p.datastores.deploy({kind:'datastore',datastoreId:'c1:datastore-1',path:'backup/backup.vmx'},options('Duplicada'),()=>undefined)).rejects.toThrow(/já está registrada/);
  const root=join(temp,'vmx');await mkdir(root);const vmx=join(root,'local.vmx');
  await writeFile(vmx,'scsi0:0.fileName = "disk.vmdk"\n');await writeFile(join(root,'disk.vmdk'),'disk');
  await p.datastores.deploy({kind:'local',path:vmx},options('Backup local'),()=>undefined);
  expect(fake.datastoreFiles.get('Backup local/disk.vmdk')?.toString()).toBe('disk');
  expect([...fake.vms.values()].find(v=>v.name==='Backup local')?.power).toBe('poweredOff');
  await expect(p.datastores.deploy({kind:'local',path:vmx},options('Backup local'),()=>undefined)).rejects.toThrow();
  const ro=make(true);await ro.connect();
  await expect(ro.datastores.mkdir('c1:datastore-1','','x')).rejects.toMatchObject({code:'PERMISSION'});
  await expect(ro.datastores.deploy({kind:'local',path:vmx},options('Proibida'),()=>undefined)).rejects.toMatchObject({code:'PERMISSION'});
  await p.disconnect();await ro.disconnect();
},20000);

it('reproduz os campos obrigatórios de OvfManagerCommonParams no ESXi 6.5',async()=>{
  const client=new VimClient({host:fake.host,port:fake.port,pin:fake.fingerprint});
  await client.login(fake.user,fake.password);
  try{
    const args='<ovfDescriptor>test</ovfDescriptor><resourcePool type="ResourcePool">ha-root-pool</resourcePool><datastore type="Datastore">datastore-1</datastore>';
    await expect(client.call('CreateImportSpec','OvfManager','ha-ovfmanager',args+'<cisp><entityName>VM</entityName></cisp>')).rejects.toThrow(/Required property locale/);
    await expect(client.call('CreateImportSpec','OvfManager','ha-ovfmanager',args+'<cisp><locale></locale><entityName>VM</entityName></cisp>')).rejects.toThrow(/Required property deploymentOption/);
  }finally{await client.logout();}
});

it('aceita somente a forma de referência NFC emitida pela sessão HostAgent além dos IDs convencionais',()=>{
  const scoped='session[12345678-1234-1234-1234-123456789012]12345678-1234-1234-1234-123456789012';
  expect(scoped.length).toBe(81);
  expect(isMoRef(scoped)).toBe(false); // não amplia a validação de datastore/rede/tarefas
  expect(isNfcLeaseRef(scoped)).toBe(true);
  expect(isNfcLeaseRef('lease-1')).toBe(true);
  for(const invalid of ['', 'session[]abc','session[abc]','session[abc]a<id>','session[abc]a&b','session[abc]a b','session[abc]a\n','session['+'x'.repeat(512)+']a','session[abc][def]ghi'])
    expect(isNfcLeaseRef(invalid)).toBe(false);
});

it('importa OVF e OVA do computador e do datastore pelo fluxo NFC',async()=>{
  const p=make();await p.connect();
  const root=join(temp,'ovf');await mkdir(root);
  const f=join(root,'machine.ovf');await writeFile(f,ovf);await writeFile(join(root,'disk.vmdk'),'disk');
  const a=join(root,'machine.ova');await writeFile(a,ova());
  fake.datastoreFiles.set('backup/machine.ovf',Buffer.from(ovf));fake.datastoreFiles.set('backup/machine.ova',ova());
  const sources=[
    {kind:'local' as const,path:f},{kind:'local' as const,path:a},
    {kind:'datastore' as const,datastoreId:'c1:datastore-1',path:'backup/machine.ovf'},
    {kind:'datastore' as const,datastoreId:'c1:datastore-1',path:'backup/machine.ova'},
  ];
  for(const [i,source] of sources.entries()){
    expect((await p.datastores.inspect(source)).networks).toEqual(['source-net']);
    const events:DatastoreProgress[]=[];
    await p.datastores.deploy(source,options('Appliance '+i),e=>events.push(e));
    expect(events.filter(e=>e.transferDirection==='upload').at(-1)).toMatchObject({transferred:4,total:4});
    expect(events.at(-1)).toMatchObject({transferred:4,total:4,finalizing:true});
    if(source.kind==='datastore'&&source.path.endsWith('.ova'))
      expect(events.filter(e=>e.transferDirection==='download').at(-1)).toMatchObject({transferred:ova().length,total:ova().length});
    else expect(events.some(e=>e.transferDirection==='download')).toBe(false);
  }
  expect(fake.nfcUploaded.map(b=>b.toString())).toEqual(['disk','disk','disk','disk']);
  expect(fake.nfcLeaseIds).toHaveLength(4);
  expect(fake.nfcLeaseIds.every(id=>id.length===81&&isNfcLeaseRef(id))).toBe(true);
  expect(fake.stats.fileOps.filter(url=>url.startsWith('/ha-nfc/'))).toHaveLength(2);
  expect(fake.stats.fileOps.filter(url=>url.startsWith('/nfc/'))).toHaveLength(2);
  expect(fake.stats.methods.filter(m=>m==='HttpNfcLeaseComplete')).toHaveLength(4);
  const bad=join(temp,'incomplete.ovf');await writeFile(bad,ovf);
  const leases=fake.nfcLeaseIds.length;
  await expect(p.datastores.deploy({kind:'local',path:bad},options('Incompleta'),()=>undefined)).rejects.toThrow(/Arquivo necessário.*disk.vmdk/);
  expect(fake.nfcLeaseIds).toHaveLength(leases);
  await p.disconnect();
},30000);

it('recusa travessia de caminhos, pacotes malformados e NFC fora do host confiável',async()=>{
  for(const p of ['../secret','/etc','a/../x','a\\b','a//b'])expect(()=>datastorePath(p,false)).toThrow();
  expect(()=>packageMember('%2e%2e/secret')).toThrow();expect(()=>packageMember('https://host/file')).toThrow();
  expect(()=>ovfInfo('<!DOCTYPE x><Envelope/>')).toThrow();
  const invalid=join(temp,'bad.ova');await writeFile(invalid,Buffer.concat([tar('../disk.vmdk',Buffer.from('x')),Buffer.alloc(1024)]));
  await expect(ovaIndex(invalid)).rejects.toThrow();
  const client=new VimClient({host:fake.host,port:fake.port,pin:fake.fingerprint});
  await client.login(fake.user,fake.password);
  const {Readable}=await import('node:stream');
  for(const url of ['https://untrusted.example/nfc/secret','https://untrusted.example/ha-nfc/secret',
    'http://'+fake.host+':'+fake.port+'/ha-nfc/secret','https://'+fake.host+':'+fake.port+'/sdk',
    'https://'+fake.host+':'+fake.port+'/ha-nfc/../sdk','https://user@'+fake.host+':'+fake.port+'/ha-nfc/secret',
    'https://'+fake.host+':'+fake.port+'/ha-nfc/secret#fragment'])
    await expect(client.uploadLeaseFile(url,Readable.from(['disk']),4,false,()=>undefined)).rejects.toThrow(/host confiável/);
  await client.logout();
});

it('estima crescimento por datastore quando o HostAgent omite summary.uncommitted',async()=>{
  fake.omitDatastoreUncommitted=true;
  const p=make();await p.connect();
  try{expect((await p.datastores.listStores())[0]?.uncommitted).toBe(fake.vms.size*20*1024**3);}
  finally{fake.omitDatastoreUncommitted=false;await p.disconnect();}
});

it('diagnostica FileNotFound no lease e importa sem ISO externo sem alterar disco ou descritor original',async()=>{
  const xml=ovf.replace('</VirtualSystem>', '<VirtualHardwareSection xmlns:rasd="urn:rasd"><Item ovf:required="false"><rasd:ResourceType>15</rasd:ResourceType><rasd:ResourceSubType>vmware.cdrom.iso</rasd:ResourceSubType><rasd:HostResource>[old-datastore] missing.iso</rasd:HostResource></Item><Item><rasd:ResourceType>17</rasd:ResourceType><rasd:HostResource>ovf:/disk/disk1</rasd:HostResource></Item></VirtualHardwareSection></VirtualSystem>');
  const filtered=withoutIsoMedia(xml);
  expect(filtered.removed).toBe(1);
  expect(filtered.xml).not.toContain('vmware.cdrom.iso');
  expect(filtered.xml).toContain('ovf:/disk/disk1');
  expect(filtered.xml).toContain('xmlns:rasd="urn:rasd"');
  const folder=join(temp,'iso-test');await mkdir(folder);
  const path=join(folder,'backup.ova');const original=Buffer.concat([tar('machine.ovf',Buffer.from(xml)),tar('disk.vmdk',Buffer.from('disk')),Buffer.alloc(1024)]);
  await writeFile(path,original);
  const p=make();await p.connect();
  try{
    await expect(p.datastores.deploy({kind:'local',path},options('Com ISO'),()=>undefined)).rejects.toThrow(/FileNotFound.*missing.iso/);
    expect(fake.stats.methods).toContain('HttpNfcLeaseAbort');
    const done=await p.datastores.deploy({kind:'local',path},{...options('Sem ISO'),ignoreIso:true},()=>undefined);
    expect(done.warnings.join(' ')).toContain('CD/DVD');
    expect(await readFile(path)).toEqual(original);
  }finally{await p.disconnect();}
},30000);

it('consulta informações físicas do HostSystem com versão e recursos reais',async()=>{
  const p=make();await p.connect();
  try{
    const info=await p.datastores.hostInfo();
    expect(info.apiVersion).toBe('6.5');
    expect(info.hosts[0]).toMatchObject({name:'esxi-lab-01.local',vendor:'Dell Inc.',cpuModel:'Intel Xeon Lab',cpuCores:8,cpuThreads:16,maintenance:false,memoryBytes:32*1024**3});
    expect(info.storage).toEqual({capacity:500*1024**3,freeSpace:200*1024**3});
  }finally{await p.disconnect();}
});

it('envia VMDK em blocos maiores por NFC, aborta o envio em andamento e preserva o OVA',async()=>{
  const data=Buffer.alloc(8*1024**2,0x7a);
  const original=Buffer.concat([tar('machine.ovf',Buffer.from(ovf)),tar('disk.vmdk',data),Buffer.alloc(1024)]);
  const path=join(temp,'large.ova');await writeFile(path,original);
  const p=make();await p.connect();fake.nfcSize=data.length;
  const controller=new AbortController(), reason=new Error('cancelado');
  const before=fake.stats.methods.filter(m=>m==='HttpNfcLeaseAbort').length;
  const complete=fake.stats.methods.filter(m=>m==='HttpNfcLeaseComplete').length;
  try{
    await expect(p.datastores.deploy({kind:'local',path},options('Cancelada'),event=>{
      if(event.phase==='Importando OVF/OVA'&&event.transferred>=1024**2)controller.abort(reason);
    },controller.signal)).rejects.toBe(reason);
    expect(fake.stats.methods.filter(m=>m==='HttpNfcLeaseAbort')).toHaveLength(before+1);
    expect(fake.stats.methods.filter(m=>m==='HttpNfcLeaseComplete')).toHaveLength(complete);
    // Buffer.equals compares every byte natively; deep equality on multi-MiB
    // buffers can spend seconds allocating and walking JS array entries.
    expect((await readFile(path)).equals(original)).toBe(true);
    await p.datastores.deploy({kind:'local',path},options('Reimportada'),()=>undefined);
    expect(fake.nfcUploaded.at(-1)?.equals(data)).toBe(true);
  }finally{fake.nfcSize=4;await p.disconnect();}
},60000);

it('respeita conflito de arquivo informado pelo ImportVApp sem enviar discos',async()=>{
  const path=join(temp,'conflict.ova');await writeFile(path,ova());
  const p=make();await p.connect();
  try{
    const phases:string[]=[];const leases=fake.nfcLeaseIds.length,uploads=fake.nfcUploaded.length;
    const original=Buffer.from(fake.datastoreFiles.get('backup/backup.vmx')!);
    const before=fake.stats.methods.length;
    await expect(p.datastores.deploy({kind:'local',path},options('backup'),e=>phases.push(e.phase))).rejects.toThrow(/Conflito confirmado pelo ESXi: já existe um arquivo/);
    expect(phases).toContain('Validando especificação OVF no ESXi');
    expect(phases).toContain('Solicitando sessão NFC ao ESXi');
    expect(phases).not.toContain('Verificando pasta de destino');
    expect(fake.stats.methods.slice(before)).toContain('ImportVApp');
    expect(fake.nfcLeaseIds).toHaveLength(leases);
    expect(fake.nfcUploaded).toHaveLength(uploads);
    expect(fake.datastoreFiles.get('backup/backup.vmx')).toEqual(original);
  }finally{await p.disconnect();}
});
it('reutiliza a referência HostSystem e apenas consulta as métricas leves',async()=>{
  const p=make();await p.connect();
  try{
    const info=await p.datastores.hostInfo();
    const before=fake.stats.methods.length;
    const sample=await p.datastores.hostMetrics();
    expect(sample.hosts[0]).toMatchObject({id:info.hosts[0]!.id,cpuUsedMhz:info.hosts[0]!.cpuUsedMhz,memoryUsedMiB:info.hosts[0]!.memoryUsedMiB});
    expect(fake.stats.methods.slice(before)).toEqual(['RetrieveProperties']);
  }finally{await p.disconnect();}
});

it('importa OVA local mesmo sem navegador do datastore, GET de pastas ou pesquisa',async()=>{
  const path=join(temp,'native-import.ova');await writeFile(path,ova());
  const p=make();await p.connect();
  fake.folderProbeUnsupported=true;fake.rejectDatastoreSearch=true;fake.omitDatastoreBrowser=true;
  try{
    const before=fake.stats.methods.length,requests=fake.stats.folderRequests;
    await p.datastores.deploy({kind:'local',path},options('DNS Server-1'),()=>undefined);
    const methods=fake.stats.methods.slice(before);
    expect(methods).not.toContain('SearchDatastore_Task');
    expect(methods).toContain('CreateImportSpec');
    expect(methods).toContain('ImportVApp');
    expect(methods).toContain('HttpNfcLeaseComplete');
    expect(fake.stats.folderRequests).toBe(requests);
  }finally{fake.folderProbeUnsupported=false;fake.rejectDatastoreSearch=false;fake.omitDatastoreBrowser=false;await p.disconnect();}
});
it('mostra conflitos nativos de nome no CreateImportSpec e ImportVApp sem obter lease',async()=>{
  const path=join(temp,'duplicate.ova');await writeFile(path,ova());
  const p=make();await p.connect();
  try{
    const leases=fake.nfcLeaseIds.length,uploads=fake.nfcUploaded.length;
    fake.nativeImportSpecFault=true;
    const before=fake.stats.methods.length;
    await expect(p.datastores.deploy({kind:'local',path},options('Duplicada pelo servidor'),()=>undefined)).rejects.toThrow(/Conflito confirmado pelo ESXi: já existe uma máquina/);
    expect(fake.stats.methods.slice(before)).not.toContain('ImportVApp');
    fake.nativeImportSpecFault=false;
    await expect(p.datastores.deploy({kind:'local',path},options('lab-dc01'),()=>undefined)).rejects.toThrow(/Conflito confirmado pelo ESXi: já existe uma máquina/);
    expect(fake.stats.methods.slice(before)).toContain('ImportVApp');
    expect(fake.nfcLeaseIds).toHaveLength(leases);
    expect(fake.nfcUploaded).toHaveLength(uploads);
  }finally{fake.nativeImportSpecFault=false;await p.disconnect();}
});
it('não envia discos se a sessão NFC retornar FileAlreadyExists e tenta abortá-la',async()=>{
  const path=join(temp,'native-lease-conflict.ova');await writeFile(path,ova());
  const p=make();await p.connect();
  fake.nativeImportLeaseFault=true;
  try{
    const before=fake.stats.methods.length,uploads=fake.nfcUploaded.length;
    await expect(p.datastores.deploy({kind:'local',path},options('Conflito NFC'),()=>undefined)).rejects.toThrow(/Conflito confirmado pelo ESXi: já existe um arquivo.*conflict.vmx/);
    const methods=fake.stats.methods.slice(before);
    expect(methods).toContain('HttpNfcLeaseAbort');
    expect(methods).not.toContain('HttpNfcLeaseComplete');
    expect(fake.nfcUploaded).toHaveLength(uploads);
  }finally{fake.nativeImportLeaseFault=false;await p.disconnect();}
});
it('consulta tarefas nativas de outro cliente com usuário, progresso e horários reais do TaskManager',async()=>{
  const other=new VimClient({host:fake.host,port:fake.port,pin:fake.fingerprint});
  await other.login(fake.user,fake.password);
  const p=make();await p.connect();
  try{
    const ref=str(await other.call('SearchDatastore_Task','HostDatastoreBrowser','browser-1',
      '<datastorePath>[datastore1]</datastorePath><searchSpec><details><fileType>false</fileType><fileSize>false</fileSize><modification>false</modification><fileOwner>false</fileOwner></details></searchSpec>'),'returnval')!;
    const first=await p.datastores.recentTasks();
    expect(first.tasks.find(t=>t.id===ref)).toMatchObject({state:'running',user:'root',progress:42,startedAt:'2026-12-27T08:00:01Z',finishedAt:null});
    const second=await p.datastores.recentTasks();
    expect(second.tasks.find(t=>t.id===ref)).toMatchObject({state:'succeeded',finishedAt:'2026-12-27T08:00:03Z'});
  }finally{await other.logout();await p.disconnect();}
});


it('restaura a consulta original da sessão NFC e não aborta preparação após dois minutos',async()=>{
  const path=join(temp,'prepare-nfc.ova');await writeFile(path,ova());
  const p=make();await p.connect();fake.nfcInitializationSteps=[0,33,null,72,100];
  const preparation:(number|null)[]=[];const uploads=fake.nfcUploaded.length;
  const realNow=Date.now;let offset=0;const clock=vi.spyOn(Date,'now').mockImplementation(()=>realNow()+offset);
  try{
    const before=fake.stats.methods.length,requests=fake.stats.soapSessions.length;
    await p.datastores.deploy({kind:'local',path},options('Preparando NFC'),event=>{
      if(event.initializationProgress!==undefined){
        preparation.push(event.initializationProgress);
        if(preparation.length===3)offset=121000;
        expect(fake.nfcUploaded).toHaveLength(uploads);
      }
    });
    expect(preparation).toEqual([null,null,null,null,null,null]);
    const methods=fake.stats.methods.slice(before);
    expect(methods).not.toContain('RetrievePropertiesEx');
    expect(methods).toContain('HttpNfcLeaseComplete');
    const polls=fake.stats.soapSessions.slice(requests).filter(r=>r.type==='HttpNfcLease');
    expect(polls).toHaveLength(6);
    expect(polls.every(r=>r.method==='RetrieveProperties')).toBe(true);
    expect(fake.nfcUploaded).toHaveLength(uploads+1);
    expect(fake.stats.ovfDescriptors.at(-1)).toBe(ovf);
  }finally{clock.mockRestore();fake.nfcInitializationSteps=[];await p.disconnect();}
});

it('não refaz login nem tenta reutilizar uma referência NFC quando a sessão expira',async()=>{
  const path=join(temp,'expired-nfc.ova');await writeFile(path,ova());
  const p=make();await p.connect();fake.nfcInitializationSteps=[10,70];
  try{
    const before=fake.stats.logins,uploads=fake.nfcUploaded.length;
    await expect(p.datastores.deploy({kind:'local',path},options('NFC expirada'),event=>{
      if(event.initializationProgress!==undefined)fake.expireSessions();
    })).rejects.toThrow(/sessão de importação NFC do ESXi expirou/);
    expect(fake.stats.logins).toBe(before);
    expect(fake.nfcUploaded).toHaveLength(uploads);
  }finally{fake.nfcInitializationSteps=[];await p.disconnect();}
});

it('distingue resposta sem estado de uma sessão realmente inicializando',async()=>{
  const path=join(temp,'missing-nfc-state.ova');await writeFile(path,ova());
  const p=make();await p.connect();fake.omitNfcState=true;
  try{
    const uploads=fake.nfcUploaded.length,before=fake.stats.methods.length;
    await expect(p.datastores.deploy({kind:'local',path},options('Estado ausente'),()=>undefined)).rejects.toThrow(/estado NFC válido.*ausente/);
    expect(fake.stats.methods.slice(before)).toContain('HttpNfcLeaseAbort');
    expect(fake.nfcUploaded).toHaveLength(uploads);
  }finally{fake.omitNfcState=false;await p.disconnect();}
});

it('cancela a preparação NFC antes de transferir qualquer disco',async()=>{
  const path=join(temp,'cancel-nfc-preparation.ova');await writeFile(path,ova());
  const p=make();await p.connect();fake.nfcInitializationSteps=[1,2,3,4,5];
  const controller=new AbortController(),reason=new Error('cancelamento durante preparação');let preparation=0;
  try{
    const uploads=fake.nfcUploaded.length,before=fake.stats.methods.length;
    await expect(p.datastores.deploy({kind:'local',path},options('Cancelar NFC'),event=>{
      if(event.initializationProgress!==undefined&&++preparation===3)controller.abort(reason);
    },controller.signal)).rejects.toBe(reason);
    const methods=fake.stats.methods.slice(before);
    expect(methods).toContain('HttpNfcLeaseAbort');
    expect(methods).not.toContain('HttpNfcLeaseProgress');
    expect(methods).not.toContain('HttpNfcLeaseComplete');
    expect(fake.nfcUploaded).toHaveLength(uploads);
  }finally{fake.nfcInitializationSteps=[];await p.disconnect();}
});
