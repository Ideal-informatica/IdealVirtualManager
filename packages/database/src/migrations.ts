export interface Migration { version: number; name: string; sql: string }

/** Migrações versionadas e imutáveis: nunca editar uma já publicada, apenas acrescentar. */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'conexoes_preferencias_auditoria',
    sql: `
      CREATE TABLE connections (
        id                     TEXT PRIMARY KEY,
        name                   TEXT NOT NULL,
        platform               TEXT NOT NULL CHECK (platform IN ('esxi','workstation','proxmox')),
        host                   TEXT NOT NULL,
        port                   INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
        read_only              INTEGER NOT NULL DEFAULT 1 CHECK (read_only IN (0,1)),
        enabled                INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
        tls_fingerprint_sha256 TEXT,
        secret_ref             TEXT,
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_connections_endpoint ON connections (platform, host, port);

      CREATE TABLE preferences (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE audit_log (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        ts_utc         TEXT NOT NULL,
        action         TEXT NOT NULL,
        connection_id  TEXT,
        resource       TEXT,
        actor          TEXT NOT NULL,
        result         TEXT NOT NULL CHECK (result IN ('success','failure','denied')),
        correlation_id TEXT NOT NULL,
        details_json   TEXT
      );
      CREATE INDEX idx_audit_ts ON audit_log (ts_utc);
    `,
  },
  {
    version: 2,
    name: 'conexoes_usuario',
    sql: `ALTER TABLE connections ADD COLUMN username TEXT;`,
  },
  {
    version: 3,
    name: 'perfis_ssh',
    sql: `
      CREATE TABLE ssh_profiles (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL,
        port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535), username TEXT NOT NULL,
        auth_type TEXT NOT NULL CHECK (auth_type IN ('password','key')),
        secret_ref TEXT, passphrase_ref TEXT, host_key_sha256 TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_ssh_endpoint ON ssh_profiles (host, port, username);
    `,
  },
];
