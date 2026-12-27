import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { EsxiTasks } from './esxi-tasks';

it('registra início, fases distintas e fim; preserva o histórico por conexão após reiniciar',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ivm-tasks-'));
  try{
    const path=join(dir,'tasks.json');
    let time=0;const now=()=>new Date(time+=1000);
    const journal=new EsxiTasks(now,path);
    const task=journal.start('host1','datastore.deploy','VM');
    journal.progress(task,{phase:'Preparando NFC',item:'VM',transferred:0,total:null});
    journal.progress(task,{phase:'Enviando disco',item:'disk',transferred:10,total:100});
    journal.progress(task,{phase:'Enviando disco',item:'disk',transferred:90,total:100});
    journal.update(task,'succeeded');
    journal.start('host2','datastore.upload','pasta');
    const restored=new EsxiTasks(now,path);
    expect(restored.list('host1')[0]).toMatchObject({state:'succeeded',progress:{transferred:90}});
    expect(restored.list('host1')[0]?.log.map(l=>l.message)).toEqual(['Tarefa iniciada.','Preparando NFC','Enviando disco','Concluída.']);
    expect(restored.list('host1')[0]?.finishedAt).toBeTruthy();
    expect(restored.list('host2')[0]?.state).toBe('unknown');
  }finally{rmSync(dir,{recursive:true,force:true});}
});
it('não marca como concluída uma tarefa remota ainda pendente',()=>{
  const journal=new EsxiTasks(()=>new Date());
  const task=journal.start('host1','vm.power','vm1');
  journal.update(task,'running',undefined,'task-1');
  expect(journal.pending('host1')).toHaveLength(1);
  expect(task.finishedAt).toBeUndefined();
  journal.update(task,'cancelled');
  expect(journal.pending('host1')).toHaveLength(0);
  expect(task.finishedAt).toBeTruthy();
});
