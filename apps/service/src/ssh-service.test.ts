import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '@ivm/database';
import { InMemoryVault, createLogger } from '@ivm/security';
import { SshService } from './ssh-service';

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'ivm-ssh-svc-')); dirs.push(dir);
  const db = openDatabase(join(dir, 'ivm.sqlite'));
  const vault = new InMemoryVault();
  let sequence = 0;
  const fingerprint = `SHA256:${'A'.repeat(43)}`;
  const service = new SshService({ db, vault, logger: createLogger(() => undefined), newId: () => `test-${++sequence}`,
    probe: async () => ({ fingerprint, keyType: 'ssh-ed25519' }) });
  return { db, vault, service, fingerprint };
}

describe('cofre de credenciais SSH e preparação SFTP', () => {
  it('salva credenciais criptografáveis no cofre e não retorna senhas ao renderer', async () => {
    const { service, vault } = setup();
    const password = 'Senha-super-secreta-2026';
    const credential = await service.createCredential({ label: 'Administrador Linux', username: 'root', authType: 'password', secret: password });
    expect(credential).toMatchObject({ label: 'Administrador Linux', username: 'root', authType: 'password', hasPassphrase: false });
    expect(JSON.stringify(await service.listCredentials())).not.toContain(password);
    expect(await vault.get(`ssh-credential-${credential.id}`)).toContain(password);
  });

  it('reutiliza uma credencial salva para criar um perfil SSH sem receber a senha de novo', async () => {
    const { service, vault, fingerprint } = setup();
    const password = 'Senha-reutilizada-2026';
    const credential = await service.createCredential({ label: 'Ubuntu root', username: 'root', authType: 'password', secret: password });
    const profile = await service.create({ name: 'Servidor de teste', host: 'ssh.example.org', credentialId: credential.id });
    expect(profile).toMatchObject({ username: 'root', authType: 'password', hasSecret: true, hostKeyStatus: 'pending' });
    expect(await vault.get(`ssh-${profile.id}`)).toBe(password);
    await service.trustHostKey({ id: profile.id, fingerprint });
    const plan = await service.prepareSftp({ profileId: profile.id });
    expect(plan).toMatchObject({ host: 'ssh.example.org', username: 'root', password, pin: fingerprint });
    expect(JSON.stringify(profile)).not.toContain(password);
  });

  it('preserva a passphrase de uma chave quando apenas o rótulo/usuário é alterado', async () => {
    const { service, vault } = setup();
    const credential = await service.createCredential({
      label: 'Chave de produção', username: 'root', authType: 'key',
      secret: '-----BEGIN OPENSSH PRIVATE KEY-----\nconteudo-de-teste\n-----END OPENSSH PRIVATE KEY-----',
      passphrase: 'passphrase-forte',
    });
    await service.updateCredential({ id: credential.id, label: 'Chave principal', username: 'admin' });
    const raw = await vault.get(`ssh-credential-${credential.id}`);
    expect(JSON.parse(raw ?? '{}')).toMatchObject({ passphrase: 'passphrase-forte' });
  });

  it('atualiza e remove credenciais sem deixar a entrada no índice', async () => {
    const { service, vault } = setup();
    const credential = await service.createCredential({ label: 'Admin', username: 'admin', authType: 'password', secret: 'Senha-antiga' });
    const updated = await service.updateCredential({ id: credential.id, label: 'Administrador', username: 'root', secret: 'Senha-nova' });
    expect(updated).toMatchObject({ label: 'Administrador', username: 'root' });
    expect(await vault.get(`ssh-credential-${credential.id}`)).toContain('Senha-nova');
    await service.deleteCredential(credential.id);
    expect(await service.listCredentials()).toHaveLength(0);
    expect(await vault.has(`ssh-credential-${credential.id}`)).toBe(false);
  });
});
