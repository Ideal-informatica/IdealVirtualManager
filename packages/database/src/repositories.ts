import type { Connection, PlatformType, SshProfile } from '@ivm/core';
import { NotFoundError } from '@ivm/core';
import { redact } from '@ivm/security';
import type { Db } from './database';

interface ConnectionRow {
  id: string; name: string; platform: PlatformType; host: string; port: number;
  read_only: number; enabled: number; tls_fingerprint_sha256: string | null;
  secret_ref: string | null; username: string | null; created_at: string; updated_at: string;
}

const toConnection = (r: ConnectionRow): Connection => ({
  id: r.id, name: r.name, platform: r.platform, host: r.host, port: r.port,
  readOnly: r.read_only === 1, enabled: r.enabled === 1,
  tlsFingerprintSha256: r.tls_fingerprint_sha256, secretRef: r.secret_ref, username: r.username,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

export class ConnectionRepository {
  constructor(private readonly db: Db) {}

  insert(c: Connection): void {
    this.db.prepare(`INSERT INTO connections
      (id, name, platform, host, port, read_only, enabled, tls_fingerprint_sha256, secret_ref, username, created_at, updated_at)
      VALUES (@id, @name, @platform, @host, @port, @read_only, @enabled, @fp, @secret_ref, @username, @created_at, @updated_at)`).run({
      id: c.id, name: c.name, platform: c.platform, host: c.host, port: c.port,
      read_only: c.readOnly ? 1 : 0, enabled: c.enabled ? 1 : 0, fp: c.tlsFingerprintSha256,
      secret_ref: c.secretRef, username: c.username, created_at: c.createdAt, updated_at: c.updatedAt,
    });
  }

  update(c: Connection): void {
    const info = this.db.prepare(`UPDATE connections SET name=@name, host=@host, port=@port,
      read_only=@read_only, enabled=@enabled, tls_fingerprint_sha256=@fp, secret_ref=@secret_ref, username=@username, updated_at=@updated_at
      WHERE id=@id`).run({
      id: c.id, name: c.name, host: c.host, port: c.port, read_only: c.readOnly ? 1 : 0,
      enabled: c.enabled ? 1 : 0, fp: c.tlsFingerprintSha256, secret_ref: c.secretRef, username: c.username, updated_at: c.updatedAt,
    });
    if (info.changes === 0) throw new NotFoundError('Conexão não encontrada.');
  }

  get(id: string): Connection | null {
    const row = this.db.prepare('SELECT * FROM connections WHERE id = ?').get(id) as ConnectionRow | undefined;
    return row ? toConnection(row) : null;
  }

  list(): Connection[] {
    return (this.db.prepare('SELECT * FROM connections ORDER BY name COLLATE NOCASE, id').all() as ConnectionRow[]).map(toConnection);
  }

  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM connections WHERE id = ?').run(id).changes > 0;
  }
}

export interface AuditEntry {
  action: string;
  actor: string;
  result: 'success' | 'failure' | 'denied';
  correlationId: string;
  connectionId?: string | null;
  resource?: string | null;
  details?: Record<string, unknown>;
}
export interface AuditRecord extends AuditEntry { id: number; tsUtc: string }

export class AuditRepository {
  constructor(private readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  /** Auditoria nunca guarda segredos: `details` passa pela redação antes de gravar. */
  append(e: AuditEntry): void {
    this.db.prepare(`INSERT INTO audit_log (ts_utc, action, connection_id, resource, actor, result, correlation_id, details_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      this.now().toISOString(), e.action, e.connectionId ?? null, e.resource ?? null, e.actor, e.result,
      e.correlationId, e.details ? JSON.stringify(redact(e.details)) : null,
    );
  }

  list(limit = 100): AuditRecord[] {
    const rows = this.db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: r['id'] as number, tsUtc: r['ts_utc'] as string, action: r['action'] as string,
      connectionId: (r['connection_id'] as string | null) ?? null, resource: (r['resource'] as string | null) ?? null,
      actor: r['actor'] as string, result: r['result'] as AuditEntry['result'],
      correlationId: r['correlation_id'] as string,
      details: r['details_json'] ? (JSON.parse(r['details_json'] as string) as Record<string, unknown>) : undefined,
    }));
  }
}

interface SshRow { id: string; name: string; host: string; port: number; username: string; auth_type: 'password' | 'key'; secret_ref: string | null; passphrase_ref: string | null; host_key_sha256: string | null; created_at: string; updated_at: string }
const toSsh = (r: SshRow): SshProfile => ({
  id: r.id, name: r.name, host: r.host, port: r.port, username: r.username, authType: r.auth_type, secretRef: r.secret_ref,
  passphraseRef: r.passphrase_ref, hostKeySha256: r.host_key_sha256, createdAt: r.created_at, updatedAt: r.updated_at,
});

export class SshProfileRepository {
  constructor(private readonly db: Db) {}
  insert(p: SshProfile): void {
    this.db.prepare(`INSERT INTO ssh_profiles (id, name, host, port, username, auth_type, secret_ref, passphrase_ref, host_key_sha256, created_at, updated_at)
      VALUES (@id, @name, @host, @port, @username, @auth, @secret, @pass, @hk, @c, @u)`).run({
      id: p.id, name: p.name, host: p.host, port: p.port, username: p.username, auth: p.authType, secret: p.secretRef, pass: p.passphraseRef, hk: p.hostKeySha256, c: p.createdAt, u: p.updatedAt,
    });
  }
  update(p: SshProfile): void {
    const info = this.db.prepare(`UPDATE ssh_profiles SET name=@name, host=@host, port=@port, username=@username, auth_type=@auth, secret_ref=@secret,
      passphrase_ref=@pass, host_key_sha256=@hk, updated_at=@u WHERE id=@id`).run({
      id: p.id, name: p.name, host: p.host, port: p.port, username: p.username, auth: p.authType, secret: p.secretRef, pass: p.passphraseRef, hk: p.hostKeySha256, u: p.updatedAt,
    });
    if (info.changes === 0) throw new NotFoundError('Perfil SSH não encontrado.');
  }
  get(id: string): SshProfile | null { const r = this.db.prepare('SELECT * FROM ssh_profiles WHERE id = ?').get(id) as SshRow | undefined; return r ? toSsh(r) : null; }
  list(): SshProfile[] { return (this.db.prepare('SELECT * FROM ssh_profiles ORDER BY name COLLATE NOCASE, id').all() as SshRow[]).map(toSsh); }
  delete(id: string): boolean { return this.db.prepare('DELETE FROM ssh_profiles WHERE id = ?').run(id).changes > 0; }
}
