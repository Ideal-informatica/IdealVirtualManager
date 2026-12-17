import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Connection } from '@ivm/core';
import { AuditRepository, ConnectionRepository, MIGRATIONS, migrate, openDatabase } from './index';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'ivm-db-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

const conn = (over: Partial<Connection> = {}): Connection => ({
  id: 'c1', name: 'Lab', platform: 'esxi', host: 'lab.local', port: 443, readOnly: true, enabled: true,
  tlsFingerprintSha256: null, secretRef: 'conn-c1', username: 'root', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...over,
});

describe('migrações', () => {
  it('criam o esquema e são repetíveis (idempotentes)', () => {
    const file = join(tmp(), 'ivm.sqlite');
    const db1 = openDatabase(file);
    db1.close();
    const db2 = openDatabase(file); // segunda abertura não reaplica nada
    expect(migrate(db2)).toEqual([]);
    const versions = db2.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
    expect(versions).toEqual(MIGRATIONS.map((m) => ({ version: m.version })));
    const tables = (db2.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(['connections', 'preferences', 'audit_log', 'schema_migrations']));
    db2.close();
  });
  it('uma migração com erro é revertida por inteiro', () => {
    const db = openDatabase(':memory:');
    expect(() => migrate(db, [...MIGRATIONS, { version: 99, name: 'quebrada', sql: 'CREATE TABLE ok_antes(x); SELECT * FROM nao_existe;' }])).toThrow();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='ok_antes'").get()).toBeUndefined();
    expect(db.prepare('SELECT 1 FROM schema_migrations WHERE version=99').get()).toBeUndefined();
  });
  it('arquivo do banco fica com permissão 0600', () => {
    if (process.platform === 'win32') return;
    const file = join(tmp(), 'ivm.sqlite');
    openDatabase(file).close();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe('repositórios', () => {
  it('CRUD de conexões', () => {
    const repo = new ConnectionRepository(openDatabase(':memory:'));
    repo.insert(conn());
    expect(repo.get('c1')).toEqual(conn());
    repo.update(conn({ name: 'Outro', enabled: false }));
    expect(repo.list()[0]).toMatchObject({ name: 'Outro', enabled: false });
    expect(() => repo.update(conn({ id: 'nao-existe' }))).toThrow(/não encontrada/);
    expect(repo.delete('c1')).toBe(true);
    expect(repo.get('c1')).toBeNull();
  });
  it('impede conexão duplicada (plataforma+host+porta)', () => {
    const repo = new ConnectionRepository(openDatabase(':memory:'));
    repo.insert(conn());
    expect(() => repo.insert(conn({ id: 'c2' }))).toThrow(/UNIQUE/);
  });
  it('auditoria redige segredos nos detalhes', () => {
    const db = openDatabase(':memory:');
    const audit = new AuditRepository(db, () => new Date('2026-02-03T04:05:06.000Z'));
    audit.append({ action: 'x', actor: 'a', result: 'success', correlationId: 'k', details: { password: 'hunter2', nota: 'ok' } });
    const [rec] = audit.list();
    expect(rec?.tsUtc).toBe('2026-02-03T04:05:06.000Z');
    expect(rec?.details).toEqual({ password: '[REDACTED]', nota: 'ok' });
    expect(JSON.stringify(db.prepare('SELECT * FROM audit_log').all())).not.toContain('hunter2');
  });
});
