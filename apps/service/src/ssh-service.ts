import { randomUUID } from 'node:crypto';
import { IvmError, NotFoundError, TlsTrustError, ValidationError, type SshProfile } from '@ivm/core';
import { SshProfileRepository, AuditRepository, type Db } from '@ivm/database';
import { normalizeSshFingerprint, probeHostKey } from '@ivm/ssh';
import { validateDestination, type Logger, type SecretVault } from '@ivm/security';
import type { CreateSshCredentialRequest, CreateSshProfileRequest, HostKeyProbeDTO, SshCredentialDTO, SshProfileDTO, UpdateSshCredentialRequest, UpdateSshProfileRequest } from '@ivm/shared';

export interface SshService_Deps {
  db: Db; vault: SecretVault; logger: Logger; now?: () => Date; newId?: () => string; actor?: string;
  probe?: (host: string, port: number) => Promise<{ fingerprint: string; keyType: string }>;
}
/** Dados para o processo principal abrir o terminal. Segredos NUNCA vão ao renderer. */
export interface SshOpenPlan { host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string; pin: string; cols: number; rows: number; title: string }
export interface SshSftpPlan { host: string; port: number; username: string; password?: string; privateKey?: string; passphrase?: string; pin: string; title: string }

const obj = (v: unknown): Record<string, unknown> => { if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ValidationError('Requisição inválida.'); return v as Record<string, unknown>; };
const str = (v: unknown, field: string, max: number, min = 1): string => {
  if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw new ValidationError(`Campo inválido: ${field}.`);
  return v;
};
const name = (v: unknown) => { const t = str(v, 'nome', 80).trim(); if ([...t].some((c) => c.charCodeAt(0) < 32)) throw new ValidationError('O nome contém caracteres de controle.'); return t; };
const user = (v: unknown) => { const t = str(v, 'usuário', 64).trim(); if (!/^[A-Za-z0-9._][A-Za-z0-9._@-]{0,63}$/.test(t)) throw new ValidationError('Usuário inválido (letras, números, ponto, hífen, sublinhado ou @).'); return t; };
const auth = (v: unknown): 'password' | 'key' => { if (v !== 'password' && v !== 'key') throw new ValidationError('Tipo de autenticação inválido.'); return v; };
const secret = (v: unknown, type: 'password' | 'key'): string => {
  if (type === 'password') return str(v, 'senha', 1024);
  const k = str(v, 'chave privada', 32768);
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(k)) throw new ValidationError('A chave privada deve estar no formato PEM/OpenSSH (-----BEGIN ... PRIVATE KEY-----).');
  return k;
};
const int = (v: unknown, field: string, min: number, max: number): number => { if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ValidationError(`Valor inválido: ${field}.`); return v; };
interface SavedCredential { id: string; label: string; username: string; authType: 'password' | 'key'; hasPassphrase: boolean; updatedAt: string }
interface CredentialSecret { secret: string; passphrase?: string }
const CREDENTIAL_INDEX_REF = 'ssh-credential-index-v1';
const credentialRef = (id: string) => `ssh-credential-${id}`;

export class SshService {
  private readonly repo: SshProfileRepository;
  private readonly audit: AuditRepository;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly actor: string;
  private readonly probe: (h: string, p: number) => Promise<{ fingerprint: string; keyType: string }>;
  constructor(private readonly d: SshService_Deps) {
    this.repo = new SshProfileRepository(d.db);
    this.now = d.now ?? (() => new Date());
    this.audit = new AuditRepository(d.db, this.now);
    this.newId = d.newId ?? randomUUID;
    this.actor = d.actor ?? 'local-admin';
    this.probe = d.probe ?? probeHostKey;
  }

  private dto(p: SshProfile): SshProfileDTO {
    return { id: p.id, name: p.name, host: p.host, port: p.port, username: p.username, authType: p.authType, hasSecret: p.secretRef !== null,
      hasPassphrase: p.passphraseRef !== null, hostKeyStatus: p.hostKeySha256 ? 'trusted' : 'pending', createdAt: p.createdAt, updatedAt: p.updatedAt };
  }
  private need(id: unknown): SshProfile {
    const p = this.repo.get(str(id, 'id', 128));
    if (!p) throw new NotFoundError('Perfil SSH não encontrado.');
    return p;
  }
  private rec(action: string, ok: boolean, p: SshProfile | null, details?: Record<string, unknown>) {
    this.audit.append({ action, actor: this.actor, result: ok ? 'success' : 'failure', correlationId: this.newId(), connectionId: null, resource: p ? `ssh:${p.username}@${p.host}:${p.port}` : null, ...(details ? { details } : {}) });
  }

  list(): SshProfileDTO[] { return this.repo.list().map((p) => this.dto(p)); }

  private async credentialIndex(): Promise<SavedCredential[]> {
    const raw = await this.d.vault.get(CREDENTIAL_INDEX_REF);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) throw new Error('index');
      return parsed as SavedCredential[];
    } catch { throw new ValidationError('Índice de credenciais inválido no cofre.'); }
  }
  private async saveCredentialIndex(rows: SavedCredential[]): Promise<void> {
    await this.d.vault.set(CREDENTIAL_INDEX_REF, JSON.stringify(rows));
  }
  private async credentialSecret(id: string): Promise<{ meta: SavedCredential; value: CredentialSecret }> {
    const rows = await this.credentialIndex();
    const meta = rows.find((x) => x.id === id);
    if (!meta) throw new NotFoundError('Credencial salva não encontrada.');
    const raw = await this.d.vault.get(credentialRef(id));
    if (!raw) throw new ValidationError('Segredo da credencial não encontrado no cofre.');
    try {
      const value = JSON.parse(raw) as CredentialSecret;
      if (typeof value.secret !== 'string' || !value.secret) throw new Error('secret');
      return { meta, value };
    } catch { throw new ValidationError('Credencial salva está corrompida.'); }
  }
  async listCredentials(): Promise<SshCredentialDTO[]> {
    const rows = await this.credentialIndex();
    return rows.map(({ id, label, username, authType, hasPassphrase, updatedAt }) => ({ id, label, username, authType, hasPassphrase, updatedAt }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
  }
  async createCredential(input: unknown): Promise<SshCredentialDTO> {
    const o = obj(input) as unknown as CreateSshCredentialRequest & Record<string, unknown>;
    const type = auth(o.authType);
    const row: SavedCredential = { id: this.newId(), label: name(o.label), username: user(o.username), authType: type,
      hasPassphrase: type === 'key' && Boolean(o.passphrase), updatedAt: this.now().toISOString() };
    const value: CredentialSecret = { secret: secret(o.secret, type), ...(type === 'key' && o.passphrase ? { passphrase: str(o.passphrase, 'passphrase', 1024) } : {}) };
    const rows = await this.credentialIndex();
    try {
      await this.d.vault.set(credentialRef(row.id), JSON.stringify(value));
      await this.saveCredentialIndex([...rows, row]);
    } catch (err) {
      await this.d.vault.delete(credentialRef(row.id)).catch(() => undefined);
      throw err;
    }
    this.audit.append({ action: 'ssh.credential.create', actor: this.actor, result: 'success', correlationId: this.newId(), resource: `ssh-credential:${row.label}`, details: { authType: type } });
    return row;
  }
  async updateCredential(input: unknown): Promise<SshCredentialDTO> {
    const o = obj(input) as unknown as UpdateSshCredentialRequest & Record<string, unknown>;
    const rows = await this.credentialIndex();
    const index = rows.findIndex((x) => x.id === str(o.id, 'id', 128));
    if (index < 0) throw new NotFoundError('Credencial salva não encontrada.');
    const current = rows[index]!;
    const old = await this.credentialSecret(current.id);
    const next: SavedCredential = { ...current, updatedAt: this.now().toISOString() };
    if (o.label !== undefined) next.label = name(o.label);
    if (o.username !== undefined) next.username = user(o.username);
    if (o.authType !== undefined) next.authType = auth(o.authType);

    const typeChanged = next.authType !== current.authType;
    const secretChanged = typeof o.secret === 'string' && o.secret.length > 0;
    if (typeChanged && !secretChanged) throw new ValidationError('Ao mudar o tipo de autenticação, informe o novo segredo.');
    const nextSecret = secretChanged ? secret(o.secret, next.authType) : old.value.secret;
    let nextPassphrase: string | undefined;
    if (next.authType === 'key') {
      if (typeChanged) nextPassphrase = o.passphrase ? str(o.passphrase, 'passphrase', 1024) : undefined;
      else if (o.passphrase !== undefined) nextPassphrase = o.passphrase ? str(o.passphrase, 'passphrase', 1024) : undefined;
      else nextPassphrase = old.value.passphrase;
    }
    const value: CredentialSecret = { secret: nextSecret, ...(nextPassphrase ? { passphrase: nextPassphrase } : {}) };
    next.hasPassphrase = Boolean(value.passphrase);

    // Persiste o segredo antes do índice e restaura o valor anterior se a segunda gravação falhar.
    await this.d.vault.set(credentialRef(current.id), JSON.stringify(value));
    rows[index] = next;
    try {
      await this.saveCredentialIndex(rows);
    } catch (err) {
      await this.d.vault.set(credentialRef(current.id), JSON.stringify(old.value)).catch(() => undefined);
      throw err;
    }
    this.audit.append({ action: 'ssh.credential.update', actor: this.actor, result: 'success', correlationId: this.newId(), resource: `ssh-credential:${next.label}`, details: { authType: next.authType } });
    return next;
  }
  async deleteCredential(id: unknown): Promise<null> {
    const key = str(id, 'id', 128);
    const rows = await this.credentialIndex();
    const found = rows.find((x) => x.id === key);
    if (!found) throw new NotFoundError('Credencial salva não encontrada.');
    await this.saveCredentialIndex(rows.filter((x) => x.id !== key));
    try {
      await this.d.vault.delete(credentialRef(key));
    } catch (err) {
      await this.saveCredentialIndex(rows).catch(() => undefined);
      throw err;
    }
    this.audit.append({ action: 'ssh.credential.delete', actor: this.actor, result: 'success', correlationId: this.newId(), resource: `ssh-credential:${found.label}` });
    return null;
  }

  async create(input: unknown): Promise<SshProfileDTO> {
    const o = obj(input) as unknown as Partial<CreateSshProfileRequest> & Record<string, unknown>;
    const saved = o.credentialId ? await this.credentialSecret(str(o.credentialId, 'credencial', 128)) : null;
    const type = saved?.meta.authType ?? auth(o.authType);
    const dest = validateDestination(o.host, o.port ?? 22);
    const id = this.newId(); const ts = this.now().toISOString();
    const sec = saved?.value.secret ?? secret(o.secret, type);
    const pass = saved?.value.passphrase ?? (o.passphrase ? str(o.passphrase, 'passphrase', 1024) : null);
    const p: SshProfile = { id, name: name(o.name), host: dest.host, port: dest.port, username: saved?.meta.username ?? user(o.username), authType: type,
      secretRef: `ssh-${id}`, passphraseRef: pass && type === 'key' ? `ssh-pp-${id}` : null, hostKeySha256: null, createdAt: ts, updatedAt: ts };
    try {
      await this.d.vault.set(p.secretRef!, sec);
      if (p.passphraseRef && pass) await this.d.vault.set(p.passphraseRef, pass);
      this.repo.insert(p);
    } catch (err) {
      await this.d.vault.delete(p.secretRef!).catch(() => undefined);
      if (p.passphraseRef) await this.d.vault.delete(p.passphraseRef).catch(() => undefined);
      if (err instanceof IvmError) throw err;
      if (err instanceof Error && /UNIQUE/i.test(err.message)) throw new ValidationError('Já existe um perfil para este usuário, host e porta.', { cause: err });
      throw err;
    }
    this.rec('ssh.profile.create', true, p, { authType: type });
    return this.dto(p);
  }

  async update(input: unknown): Promise<SshProfileDTO> {
    const o = obj(input) as unknown as Partial<UpdateSshProfileRequest> & Record<string, unknown>;
    const cur = this.need(o.id);
    const saved = o.credentialId ? await this.credentialSecret(str(o.credentialId, 'credencial', 128)) : null;
    const next: SshProfile = { ...cur, updatedAt: this.now().toISOString() };
    const previousSecrets = new Map<string, string | null>();
    const setSecret = async (ref: string, value: string | null) => {
      if (!previousSecrets.has(ref)) previousSecrets.set(ref, await this.d.vault.get(ref));
      if (value === null) await this.d.vault.delete(ref);
      else await this.d.vault.set(ref, value);
    };

    try {
      if (saved) {
        next.username = saved.meta.username; next.authType = saved.meta.authType;
        next.secretRef = cur.secretRef ?? `ssh-${cur.id}`;
        await setSecret(next.secretRef, saved.value.secret);
        if (saved.value.passphrase) {
          next.passphraseRef = cur.passphraseRef ?? `ssh-pp-${cur.id}`;
          await setSecret(next.passphraseRef, saved.value.passphrase);
        } else if (next.passphraseRef) {
          await setSecret(next.passphraseRef, null); next.passphraseRef = null;
        }
      }
      if (o.name !== undefined) next.name = name(o.name);
      if (!saved && o.username !== undefined) next.username = user(o.username);
      if (!saved && o.authType !== undefined) next.authType = auth(o.authType);
      if (o.host !== undefined || o.port !== undefined) {
        const dest = validateDestination(o.host ?? cur.host, o.port ?? cur.port);
        if (dest.host !== cur.host || dest.port !== cur.port) { next.host = dest.host; next.port = dest.port; next.hostKeySha256 = null; }
      }
      if (o.secret !== undefined && o.secret !== '') {
        next.secretRef = cur.secretRef ?? `ssh-${cur.id}`;
        await setSecret(next.secretRef, secret(o.secret, next.authType));
      }
      if (o.passphrase !== undefined && o.passphrase !== '' && next.authType === 'key') {
        next.passphraseRef = cur.passphraseRef ?? `ssh-pp-${cur.id}`;
        await setSecret(next.passphraseRef, str(o.passphrase, 'passphrase', 1024));
      }
      if (next.authType === 'password' && next.passphraseRef) {
        await setSecret(next.passphraseRef, null); next.passphraseRef = null;
      }
      this.repo.update(next);
    } catch (err) {
      for (const [ref, previous] of previousSecrets) {
        if (previous === null) await this.d.vault.delete(ref).catch(() => undefined);
        else await this.d.vault.set(ref, previous).catch(() => undefined);
      }
      throw err;
    }
    this.rec('ssh.profile.update', true, next);
    return this.dto(next);
  }
  async delete(id: unknown): Promise<null> {
    const p = this.need(id);
    this.repo.delete(p.id);
    if (p.secretRef) await this.d.vault.delete(p.secretRef);
    if (p.passphraseRef) await this.d.vault.delete(p.passphraseRef);
    this.rec('ssh.profile.delete', true, p);
    return null;
  }

  async probeHostKey(id: unknown): Promise<HostKeyProbeDTO> {
    const p = this.need(id);
    const k = await this.probe(p.host, p.port);
    const trust = p.hostKeySha256 === null ? 'pending' : p.hostKeySha256 === k.fingerprint ? 'trusted' : 'changed';
    this.rec('ssh.hostkey.probe', true, p, { fingerprint: k.fingerprint, trust });
    return { profileId: p.id, fingerprint: k.fingerprint, keyType: k.keyType, trust, previousFingerprint: p.hostKeySha256 };
  }

  async trustHostKey(input: unknown): Promise<SshProfileDTO> {
    const o = obj(input);
    const p = this.need(o['id']);
    const wanted = normalizeSshFingerprint(str(o['fingerprint'], 'impressão digital', 100));
    const fresh = await this.probe(p.host, p.port); // confirma o que o host apresenta AGORA
    if (fresh.fingerprint !== wanted) { this.rec('ssh.hostkey.trust', false, p, { reason: 'mismatch' }); throw new TlsTrustError('A chave do host mudou entre a exibição e a confirmação. Verifique novamente.'); }
    const next = { ...p, hostKeySha256: fresh.fingerprint, updatedAt: this.now().toISOString() };
    this.repo.update(next);
    this.rec('ssh.hostkey.trust', true, next, { fingerprint: fresh.fingerprint, previous: p.hostKeySha256 });
    return this.dto(next);
  }

  /** USO INTERNO do processo principal (SshHub). */
  async prepareOpen(input: unknown): Promise<SshOpenPlan> {
    const o = obj(input);
    const p = this.need(o['profileId']);
    if (!p.hostKeySha256) throw new TlsTrustError('A chave do host ainda não foi confirmada. Use "Verificar chave do host" antes de conectar.');
    if (!p.secretRef) throw new ValidationError('O perfil não tem senha ou chave cadastrada.');
    const sec = await this.d.vault.get(p.secretRef);
    if (sec === null) throw new ValidationError('Senha/chave não encontrada no cofre. Edite o perfil e informe de novo.');
    const pass = p.passphraseRef ? await this.d.vault.get(p.passphraseRef) : null;
    this.rec('ssh.open', true, p);
    return {
      host: p.host, port: p.port, username: p.username, pin: p.hostKeySha256, title: `${p.username}@${p.host}`,
      cols: int(o['cols'], 'colunas', 10, 500), rows: int(o['rows'], 'linhas', 3, 300),
      ...(p.authType === 'password' ? { password: sec } : { privateKey: sec, ...(pass ? { passphrase: pass } : {}) }),
    };
  }

  /** Plano interno para consultar informações do sistema sem expor credenciais ao renderer. */
  async prepareSystemInfo(input: unknown): Promise<SshSftpPlan> {
    const o = obj(input);
    const p = this.need(o['profileId']);
    if (!p.hostKeySha256) throw new TlsTrustError('A chave do host ainda não foi confirmada. Verifique e confirme antes de consultar o servidor.');
    if (!p.secretRef) throw new ValidationError('O perfil não tem senha ou chave cadastrada.');
    const sec = await this.d.vault.get(p.secretRef);
    if (sec === null) throw new ValidationError('Senha/chave não encontrada no cofre. Edite o perfil e informe novamente.');
    const pass = p.passphraseRef ? await this.d.vault.get(p.passphraseRef) : null;
    this.rec('ssh.system-info', true, p);
    return { host: p.host, port: p.port, username: p.username, pin: p.hostKeySha256, title: `${p.username}@${p.host}`,
      ...(p.authType === 'password' ? { password: sec } : { privateKey: sec, ...(pass ? { passphrase: pass } : {}) }) };
  }

  /** Plano SFTP interno: credenciais e fingerprint nunca são retornados ao renderer. */
  async prepareSftp(input: unknown): Promise<SshSftpPlan> {
    const o = obj(input);
    const p = this.need(o['profileId']);
    if (!p.hostKeySha256) throw new TlsTrustError('A chave do host ainda não foi confirmada. Verifique e confirme antes de abrir o gerenciador de arquivos.');
    if (!p.secretRef) throw new ValidationError('O perfil não tem senha ou chave cadastrada.');
    const sec = await this.d.vault.get(p.secretRef);
    if (sec === null) throw new ValidationError('Senha/chave não encontrada no cofre. Edite o perfil e informe novamente.');
    const pass = p.passphraseRef ? await this.d.vault.get(p.passphraseRef) : null;
    this.rec('sftp.open', true, p);
    return { host: p.host, port: p.port, username: p.username, pin: p.hostKeySha256, title: `${p.username}@${p.host}`,
      ...(p.authType === 'password' ? { password: sec } : { privateKey: sec, ...(pass ? { passphrase: pass } : {}) }) };
  }

}
