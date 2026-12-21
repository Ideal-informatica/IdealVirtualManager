import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { Readable } from 'node:stream';
import { ValidationError } from '@ivm/core';

type Attributes = { mode: number; uid: number; gid: number; size: number };
type Done = (error?: Error | null) => void;
export interface EditorTransport {
  lstat(path: string, cb: (error: Error | null, attrs: Attributes) => void): void;
  createReadStream(path: string): Readable;
  open(path: string, flags: string, mode: number, cb: (error: Error | null, handle: Buffer) => void): void;
  write(handle: Buffer, data: Buffer, offset: number, length: number, position: number, cb: Done): void;
  fstat(handle: Buffer, cb: (error: Error | null, attrs: Attributes) => void): void;
  fchmod(handle: Buffer, mode: number, cb: Done): void;
  fchown(handle: Buffer, uid: number, gid: number, cb: Done): void;
  close(handle: Buffer, cb: Done): void;
  unlink(path: string, cb: Done): void;
  ext_openssh_rename(from: string, to: string, cb: Done): void;
}
export interface TextDocument {
  text: string; eol: 'LF' | 'CRLF'; bom: boolean;
  save(text: string): Promise<void>;
}

const limit = 2 * 1024 * 1024;
const call = (op: (done: Done) => void) => new Promise<void>((resolve, reject) =>
  op(err => err ? reject(err) : resolve()));
const attributes = (op: (done: (err: Error | null, attrs: Attributes) => void) => void) =>
  new Promise<Attributes>((resolve, reject) => op((err, attrs) => err ? reject(err) : resolve(attrs)));

async function read(sftp: EditorTransport, path: string) {
  const attrs = await attributes(cb => sftp.lstat(path, cb));
  if ((attrs.mode & 0o170000) !== 0o100000) throw new ValidationError('Selecione um arquivo regular, sem link simbólico.');
  const tooBig = 'O editor aceita arquivos de até 2 MiB.';
  if (attrs.size > limit) throw new ValidationError(tooBig);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of sftp.createReadStream(path)) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw new ValidationError(tooBig);
    chunks.push(bytes);
  }
  if (size !== attrs.size) throw new ValidationError('O arquivo mudou durante a leitura. Tente novamente.');
  return { attrs, bytes: Buffer.concat(chunks) };
}

// O texto original permanece no processo principal para detectar edições concorrentes.
export async function openText(sftp: EditorTransport, path: string): Promise<TextDocument> {
  let base = await read(sftp, path);
  const bom = base.bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]));
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(base.bytes); }
  catch { throw new ValidationError('Este arquivo não é texto UTF-8. Use o download para abri-lo localmente.'); }
  if (source.includes('\0')) throw new ValidationError('Arquivo binário. Use o download para abri-lo localmente.');
  const crlf = source.includes('\r\n');
  if (/\r(?!\n)/.test(source) || (crlf && /(^|[^\r])\n/.test(source))) {
    throw new ValidationError('Quebras de linha mistas ou incompatíveis. Baixe o arquivo para preservar a formatação.');
  }
  const check = async () => {
    const fresh = await read(sftp, path);
    const { mode, uid, gid } = base.attrs;
    if (!fresh.bytes.equals(base.bytes) || fresh.attrs.mode !== mode || fresh.attrs.uid !== uid || fresh.attrs.gid !== gid) {
      throw new ValidationError('O arquivo mudou no servidor. Copie suas alterações e reabra o arquivo para comparar.');
    }
  };
  return {
    text: source.replace(/\r\n/g, '\n'), eol: crlf ? 'CRLF' : 'LF', bom,
    async save(text) {
      if (typeof text !== 'string' || text.length > limit || text.includes('\0')) throw new ValidationError('Texto inválido ou maior que 2 MiB.');
      const normalized = text.replace(/\r\n?/g, '\n');
      const bytes = Buffer.from((bom ? '\uFEFF' : '') + (crlf ? normalized.replace(/\n/g, '\r\n') : normalized));
      if (bytes.length > limit) throw new ValidationError('O arquivo excede 2 MiB.');
      const { mode, uid, gid } = base.attrs;
      if ((mode & 0o7000) || !Number.isInteger(uid) || !Number.isInteger(gid)) throw new ValidationError('Não é seguro preservar os atributos deste arquivo.');
      await check();
      const tmp = posix.join(posix.dirname(path), '.ivm-' + randomUUID());
      const handle = await new Promise<Buffer>((resolve, reject) =>
        sftp.open(tmp, 'wx', 0o600, (err, h) => err ? reject(err) : resolve(h)));
      try {
        try {
          for (let offset = 0; offset < bytes.length; offset += 16384) {
            const length = Math.min(16384, bytes.length - offset);
            await call(cb => sftp.write(handle, bytes, offset, length, offset, cb));
          }
          const current = await attributes(cb => sftp.fstat(handle, cb));
          if (current.size !== bytes.length) throw new ValidationError('Transferência incompleta. A gravação foi cancelada.');
          if (current.uid !== uid || current.gid !== gid) await call(cb => sftp.fchown(handle, uid, gid, cb));
          await call(cb => sftp.fchmod(handle, mode & 0o777, cb));
        } finally { await call(cb => sftp.close(handle, cb)); }
        await check();
        await call(cb => sftp.ext_openssh_rename(tmp, path, cb));
        base = { bytes, attrs: { ...base.attrs, size: bytes.length } };
      } catch (err) {
        await call(cb => sftp.unlink(tmp, cb)).catch(() => undefined);
        if (err instanceof ValidationError) throw err;
        throw new ValidationError('Falha ao salvar. Verifique permissões e suporte à substituição atômica OpenSSH.');
      }
    },
  };
}
