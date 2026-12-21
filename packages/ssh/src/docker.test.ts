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
