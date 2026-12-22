import { createReadStream } from 'node:fs';
import { access, link, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { openSftp, runDocker, type SftpOptions } from '@ivm/ssh';
import { ValidationError } from '@ivm/core';
import type { DockerResult } from '@ivm/shared';

interface BackupMetadata { path: string; sha256: string; size: number; kind: string }
export async function saveDockerBackup(plan: SftpOptions, action: 'backupContainer' | 'backupHost' | 'backupService', id: unknown, input: unknown,
  choose: (name: string) => Promise<{ canceled: boolean; filePath?: string }>): Promise<DockerResult> {
  const spec = input as Record<string, unknown> | null | undefined;
  if (!spec || !['local','remote'].includes(String(spec.destinationType))) throw new ValidationError('Destino de backup inválido.');
  const local = spec.destinationType === 'local';
  let target: string | undefined;
  if (local) {
    const selection = await choose('IVM-' + (action === 'backupHost' ? 'servidor' : action === 'backupService' ? 'servico' : 'container') + '-' + new Date().toISOString().replace(/[:.]/g,'-') + '.tar.gz');
    if (selection.canceled || !selection.filePath) return { rows: [], logs: JSON.stringify({ canceled: true }) };
    target = selection.filePath;
    try { await access(target); throw new ValidationError('Escolha um novo arquivo para não substituir um backup existente.'); }
    catch (e) { if (e instanceof ValidationError) throw e; }
  }
  // O servidor gera um arquivo privado e fornece a soma após validar o tar.
  const result = await runDocker(plan,action,id,undefined,spec);
  if (!local || !target) return result;
  const metadata = JSON.parse(result.logs) as BackupMetadata;
  if (!metadata.path.startsWith('/') || !/^IVM-(?:container|servidor|servico)-[a-zA-Z0-9_.-]+\.tar\.gz$/.test(posix.basename(metadata.path)) ||
      !/^[a-f0-9]{64}$/.test(metadata.sha256) || !Number.isSafeInteger(metadata.size) || metadata.size < 1) {
    throw new ValidationError('Resultado de backup inválido.');
  }
  const temporary = target + '.ivm-' + randomUUID();
  try {
    const channel = await openSftp(plan);
    try {
      await channel.download(metadata.path,temporary,false);
      const hash = createHash('sha256');
      let size = 0;
      for await (const part of createReadStream(temporary)) { hash.update(part); size += part.length; }
      if (hash.digest('hex') !== metadata.sha256 || size !== metadata.size) throw new ValidationError('Checksum do backup local não confere.');
      // Publicar sem sobrescrever nenhum arquivo existente.
      await link(temporary,target);
      await unlink(temporary);
      // A origem é mantida se a limpeza falhar, nunca removemos um backup fornecido pelo usuário.
      let retainedRemote: string | undefined;
      try { await channel.remove(metadata.path,'file'); } catch { retainedRemote = metadata.path; }
      return { rows: [], logs: JSON.stringify({ ...metadata,path:target,retainedRemote }) };
    } finally { channel.close(); }
  } catch {
    await unlink(temporary).catch(()=>undefined);
    throw new ValidationError('A cópia local não foi concluída. O backup remoto foi preservado em: ' + metadata.path);
  }
}
