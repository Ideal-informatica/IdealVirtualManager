import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { SecretStorageUnavailableError, ValidationError } from '@ivm/core';

/** Cifra injetada pelo processo principal (Electron `safeStorage`). Nunca há fallback em texto puro. */
export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

export interface SecretVault {
  set(ref: string, secret: string): Promise<void>;
  get(ref: string): Promise<string | null>;
  has(ref: string): Promise<boolean>;
  delete(ref: string): Promise<void>;
}

const REF_PATTERN = /^[A-Za-z0-9:_-]{1,128}$/;
function assertRef(ref: string): void {
  if (!REF_PATTERN.test(ref)) throw new ValidationError('Referência de segredo inválida.');
}

interface VaultFile { version: 1; entries: Record<string, string> }

/**
 * Cofre em arquivo: cada segredo é cifrado pela `SecretCipher` (SO/Electron) e guardado em Base64.
 * O SQLite guarda apenas a referência (`secretRef`); o segredo nunca vai ao banco nem aos logs.
 */
export class EncryptedFileVault implements SecretVault {
  constructor(private readonly filePath: string, private readonly cipher: SecretCipher) {}

  private ensureAvailable(): void {
    if (!this.cipher.isAvailable()) {
      throw new SecretStorageUnavailableError(
        'O cofre de segredos do sistema operacional não está disponível. Nenhum segredo foi gravado.',
      );
    }
  }

  private load(): VaultFile {
    if (!existsSync(this.filePath)) return { version: 1, entries: {} };
    const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as VaultFile;
    if (parsed.version !== 1 || typeof parsed.entries !== 'object') {
      throw new SecretStorageUnavailableError('Arquivo do cofre em formato desconhecido.');
    }
    return parsed;
  }

  private save(file: VaultFile): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(file), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.filePath);
    try { chmodSync(this.filePath, 0o600); } catch { /* Windows */ }
  }

  async set(ref: string, secret: string): Promise<void> {
    assertRef(ref);
    this.ensureAvailable();
    const file = this.load();
    file.entries[ref] = this.cipher.encrypt(secret).toString('base64');
    this.save(file);
  }

  async get(ref: string): Promise<string | null> {
    assertRef(ref);
    this.ensureAvailable();
    const blob = this.load().entries[ref];
    return blob === undefined ? null : this.cipher.decrypt(Buffer.from(blob, 'base64'));
  }

  async has(ref: string): Promise<boolean> {
    assertRef(ref);
    return this.load().entries[ref] !== undefined;
  }

  async delete(ref: string): Promise<void> {
    assertRef(ref);
    const file = this.load();
    if (file.entries[ref] === undefined) return;
    delete file.entries[ref];
    this.save(file);
  }
}

/** Apenas para testes. */
export class InMemoryVault implements SecretVault {
  private readonly map = new Map<string, string>();
  async set(ref: string, secret: string) { assertRef(ref); this.map.set(ref, secret); }
  async get(ref: string) { assertRef(ref); return this.map.get(ref) ?? null; }
  async has(ref: string) { assertRef(ref); return this.map.has(ref); }
  async delete(ref: string) { assertRef(ref); this.map.delete(ref); }
}
