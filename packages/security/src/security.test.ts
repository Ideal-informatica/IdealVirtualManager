import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EncryptedFileVault, REDACTED, createLogger, evaluateTrust, normalizeFingerprint, redact, redactString,
  sha256Fingerprint, validateDestination, type SecretCipher,
} from './index';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'ivm-sec-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

/** Cifra AES-256-GCM de teste (substitui o safeStorage do Electron). */
function testCipher(available = true): SecretCipher {
  const key = randomBytes(32);
  return {
    isAvailable: () => available,
    encrypt(plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), enc]);
    },
    decrypt(data) {
      const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      d.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([d.update(data.subarray(28)), d.final()]).toString('utf8');
    },
  };
}

describe('redação', () => {
  it('oculta chaves sensíveis em objetos aninhados e arrays', () => {
    const out = redact({
      user: 'admin', password: 'p@ss', nested: { apiKey: 'k', Authorization: 'Bearer abc.def', list: [{ ticket: 't' }] },
      pwd: 'x', cookie: 'c',
    }) as { user: string; password: string; pwd: string; cookie: string; nested: { apiKey: string; Authorization: string; list: Array<{ ticket: string }> } };
    expect(out.user).toBe('admin');
    expect(out.password).toBe(REDACTED);
    expect(out.nested.apiKey).toBe(REDACTED);
    expect(out.nested.Authorization).toBe(REDACTED);
    expect(out.nested.list[0]?.ticket).toBe(REDACTED);
    expect(out.pwd).toBe(REDACTED);
    expect(out.cookie).toBe(REDACTED);
  });
  it('oculta segredos dentro de strings', () => {
    expect(redactString('GET /x?ticket=abc123&vm=1')).not.toContain('abc123');
    expect(redactString('falha: senha=hunter2')).not.toContain('hunter2');
    expect((redact({ senha: 'x', Senha_admin: 'y' }) as Record<string, string>)['senha']).toBe(REDACTED);
    expect(redactString('Authorization: Bearer abcdef123456')).not.toContain('abcdef123456');
    expect(redactString('PVEAPIToken=root@pam!t=uuid-secret')).not.toContain('uuid-secret');
    expect(redactString('Cookie: PVEAuthCookie=PVE:xyz; other=1')).not.toContain('PVE:xyz');
    expect(redactString('-----BEGIN RSA PRIVATE KEY-----\nAAA\n-----END RSA PRIVATE KEY-----')).toBe(REDACTED);
  });
  it('tolera ciclos e erros', () => {
    const a: Record<string, unknown> = { n: 1 }; a['self'] = a;
    expect(() => redact(a)).not.toThrow();
    expect(redact(new Error('falhou password=hunter2'))).toEqual({ name: 'Error', message: `falhou password=${REDACTED}` });
  });
});

describe('logger', () => {
  it('emite JSON com timestamp UTC e sem segredos', () => {
    const lines: string[] = [];
    const log = createLogger((l) => lines.push(l), { now: () => new Date('2026-01-02T03:04:05.000Z') }).child({ app: 'ivm' });
    log.info('login com password=abc', { token: 'T0K3N', err: new Error('Bearer zzzzzzzz'), ok: true });
    const rec = JSON.parse(lines[0]!);
    expect(rec.ts).toBe('2026-01-02T03:04:05.000Z');
    expect(rec.app).toBe('ivm');
    expect(lines[0]).not.toMatch(/T0K3N|password=abc|zzzzzzzz/);
  });
});

describe('cofre de segredos', () => {
  it('cifra em disco, restaura e remove; arquivo com permissão 0600', async () => {
    const file = join(tmp(), 'secrets.json');
    const vault = new EncryptedFileVault(file, testCipher());
    await vault.set('conn-1', 'S3nh@-Super-Secreta');
    expect(readFileSync(file, 'utf8')).not.toContain('S3nh@-Super-Secreta');
    expect(await vault.get('conn-1')).toBe('S3nh@-Super-Secreta');
    expect(await vault.has('conn-1')).toBe(true);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    await vault.delete('conn-1');
    expect(await vault.get('conn-1')).toBeNull();
  });
  it('recusa gravar quando o cofre do SO não está disponível (sem fallback em texto puro)', async () => {
    const file = join(tmp(), 'secrets.json');
    const vault = new EncryptedFileVault(file, testCipher(false));
    await expect(vault.set('conn-1', 'segredo')).rejects.toMatchObject({ code: 'SECRET_STORAGE_UNAVAILABLE' });
    expect(() => readFileSync(file)).toThrow();
  });
  it('rejeita referências inválidas', async () => {
    const vault = new EncryptedFileVault(join(tmp(), 's.json'), testCipher());
    await expect(vault.set('../etc/passwd', 'x')).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('TLS por conexão', () => {
  const fp = 'ab'.repeat(32);
  it('normaliza e valida SHA-256', () => {
    expect(normalizeFingerprint(fp)).toBe(Array(32).fill('AB').join(':'));
    expect(() => normalizeFingerprint('1234')).toThrow(/inválida/);
    expect(sha256Fingerprint(new Uint8Array([1, 2, 3]))).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });
  it('sem aceite => pendente; igual => confiável; diferente => alterada', () => {
    expect(evaluateTrust(fp, null).status).toBe('pending');
    expect(evaluateTrust(fp, fp.toUpperCase()).status).toBe('trusted');
    expect(evaluateTrust(fp, 'cd'.repeat(32)).status).toBe('changed');
  });
});

describe('validação de destino (SSRF)', () => {
  it.each([
    ['192.168.1.10', 443], ['esxi-lab.local', '443'], ['127.0.0.1', 8697], ['[2001:db8::1]', 8006], ['pve.exemplo.com.br', 8006],
  ])('aceita %s:%s', (h, p) => { expect(() => validateDestination(h, p)).not.toThrow(); });
  it.each([
    ['https://host', 443], ['host/path', 443], ['user@host', 443], ['host name', 443], ['', 443], ['169.254.169.254', 80],
    ['0.0.0.0', 80], ['224.0.0.1', 80], ['0177.0.0.1', 80], ['fe80::1', 80], ['host', 0], ['host', 70000], ['host', 'abc'], ['host', 1.5],
    [123 as unknown as string, 443],
  ])('rejeita %s:%s', (h, p) => { expect(() => validateDestination(h, p)).toThrow(); });
  it('normaliza para minúsculas e converte porta numérica em texto', () => {
    expect(validateDestination(' ESXI-Lab ', '443')).toEqual({ host: 'esxi-lab', port: 443 });
  });
});
