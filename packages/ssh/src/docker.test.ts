import { expect, it } from 'vitest';
import { dockerCommand, dockerRows } from './docker';

it('aceita somente operações conhecidas e IDs completos', () => {
  expect(dockerCommand('containers')).toContain('container ls -a --no-trunc');
  expect(dockerCommand('stop', 'a'.repeat(64))).toContain('com.docker.swarm.service.name');
  expect(() => dockerCommand('stop', 'abc;echo')).toThrow();
  expect(() => dockerCommand('constructor')).toThrow();
  expect(() => dockerCommand('remove', 'a'.repeat(64))).toThrow();
  expect(() => dockerCommand('scale', 'a'.repeat(25), -1)).toThrow();
  expect(() => dockerCommand('scale', 'a'.repeat(25), '2')).toThrow();
  expect(dockerCommand('scale', 'a'.repeat(25), 2)).toContain('--replicas 2');
  expect(dockerCommand('serviceLogs', 'b'.repeat(12))).toContain('service logs');
});
it('lê listas do Docker e rejeita resposta incompleta', () => {
  expect(dockerRows('["web",2]\n["db",1]\n')).toEqual([['web','2'],['db','1']]);
  expect(dockerRows('')).toEqual([]);
  expect(() => dockerRows('["web"')).toThrow();
});

import { managementInput } from './docker-manage';
it('limita a entrada administrativa e mantém as consultas separadas', () => {
  expect(managementInput('containers', undefined, {})).toBeNull();
  expect(managementInput('arbitrary', undefined, {})).toBeNull();
  expect(() => managementInput('deploy', undefined, { yaml: 'x'.repeat(524289) })).toThrow();
  expect(JSON.parse(managementInput('create', undefined, { env: 'SITE=loja' })!).spec.env).toBe('SITE=loja');
});

it('inspeciona e remove recursos por identificadores validados sem remoção forçada', () => {
  const image = 'sha256:' + 'a'.repeat(64);
  const overlay = 'z'.repeat(25);
  expect(dockerCommand('inspectImage', image)).toContain('image inspect -- ' + image);
  expect(dockerCommand('removeImage', image)).toContain('image rm --no-prune -- ' + image);
  expect(dockerCommand('inspectNetwork', overlay)).toContain('network inspect -- ' + overlay);
  expect(dockerCommand('removeNetwork', overlay)).toContain('network rm -- ' + overlay);
  expect(dockerCommand('removeVolume', 'project_data')).toContain('volume rm -- project_data');
  for (const action of ['inspectImage','inspectVolume','inspectNetwork','removeImage','removeVolume','removeNetwork']) {
    expect(() => dockerCommand(action, '--force')).toThrow();
    expect(() => dockerCommand(action, 'x;echo')).toThrow();
  }
});

import { containerFileCommand } from './docker-files';
it('protege argumentos da navegação no sistema de arquivos do container',()=>{
  const command=containerFileCommand('a'.repeat(64),'cat "$1"',["/a' ; echo injecao"]);
  expect(command).toContain("'/a'\\'' ; echo injecao'");
  expect(()=>containerFileCommand('invalid; echo','cat "$1"',['/a'])).toThrow();
});
it('encaminha backup e alterações de redes apenas como JSON no stdin',()=>{
  const id='a'.repeat(64);
  expect(JSON.parse(managementInput('connectNetwork',id,{networkId:'b'.repeat(64)})!).id).toBe(id);
  expect(JSON.parse(managementInput('backupContainer',id,{destinationType:'remote',destination:'/root/backup'})!).spec.destination).toBe('/root/backup');
});

it('consulta serviços somente em um manager e encaminha energia e backup Swarm por JSON',()=>{
  const command=dockerCommand('machineServices');
  expect(command).toContain('.Swarm.ControlAvailable');
  expect(command).toContain('service ls --format');
  expect(command).toContain("service inspect --format '{{.ID}}'");
  expect(command).not.toContain('service ls --no-trunc');
  const sid='b'.repeat(25);
  expect(JSON.parse(managementInput('servicePower',sid,{name:'web',power:'stop',expectedReplicas:2,desiredReplicas:0})!).id).toBe(sid);
  expect(JSON.parse(managementInput('backupService',sid,{backupMode:'configuration',destinationType:'remote',destination:'/backup'})!).spec.backupMode).toBe('configuration');
});

import { validateDockerStorage, storageReadOnly } from './docker-storage';
import { dockerStorageFileCommand } from './docker-files';
it('valida identificadores de origem, impede gravação em imagens e não aceita caminhos de host arbitrários',()=>{
  const cid='a'.repeat(64);
  expect(storageReadOnly(validateDockerStorage({kind:'image',id:'sha256:'+cid,writable:true}))).toBe(true);
  expect(storageReadOnly(validateDockerStorage({kind:'volume',id:'dbdata'}))).toBe(true);
  expect(storageReadOnly(validateDockerStorage({kind:'volume',id:'dbdata',writable:true}))).toBe(false);
  expect(()=>validateDockerStorage({kind:'volume',id:'/root'})).toThrow();
  expect(()=>validateDockerStorage({kind:'containerMount',id:cid,destination:'relative'})).toThrow();
  expect(()=>validateDockerStorage({kind:'serviceMount',id:'b'.repeat(12),destination:'/data'})).toThrow();
  const command=dockerStorageFileCommand({kind:'containerMount',id:cid,destination:"/dir's"} ,'list',['/']);
  expect(command).toContain('python3 -I -c');
  expect(command).toContain('volume-nocopy');
  expect(command).toContain('io.ivm.files=mount');
});

it('resolve IDs completos em Swarm e filtra stacks por rótulo exato',()=>{
  expect(dockerCommand('services')).toContain("service inspect --format '{{.ID}}'");
  const command=dockerCommand('stackServices','shop-prod');
  expect(command).toContain('service ls --filter label=com.docker.stack.namespace=shop-prod');
  expect(command).toContain("service inspect --format '{{.ID}}'");
  expect(()=>dockerCommand('stackServices','shop; echo unsafe')).toThrow();
  expect(JSON.parse(managementInput('readNetworkMembers','f'.repeat(64),{})!).action).toBe('readNetworkMembers');
});
