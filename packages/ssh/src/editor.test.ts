import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { openText, type EditorTransport } from './editor';

function fixture(initial: string) {
  let file: Buffer = Buffer.from(initial);
  let temp: Buffer = Buffer.alloc(0);
  const attrs = { mode: 0o100640, uid: 10, gid: 20 };
  const transport: EditorTransport = {
    lstat: (_, cb) => cb(null, { ...attrs, size: file.length }),
    createReadStream: () => Readable.from([file]),
    open: (_, _flags, _mode, cb) => { temp = Buffer.alloc(0); cb(null, Buffer.alloc(1)); },
    write: (_, data, offset, length, _position, cb) => {
      temp = Buffer.concat([temp, data.subarray(offset, offset + length)]); cb();
    },
    fstat: (_, cb) => cb(null, { ...attrs, size: temp.length }),
    fchmod: (_, mode, cb) => { expect(mode).toBe(0o640); cb(); },
    fchown: (_, _uid, _gid, cb) => cb(),
    close: (_, cb) => cb(),
    unlink: (_, cb) => { temp = Buffer.alloc(0); cb(); },
    ext_openssh_rename: (_, _path, cb) => { file = temp; cb(); },
  };
  return { transport, read: () => file.toString(), external: (s: string) => { file = Buffer.from(s); }, pending: () => temp.length };
}

it('preserva BOM, CRLF e permissões em salvamentos sucessivos', async () => {
  const f = fixture('\uFEFFolá\r\n');
  const doc = await openText(f.transport, '/a');
  expect(doc.text).toBe('olá\n');
  await doc.save('a'.repeat(40000) + '\n');
  expect(f.read()).toBe('\uFEFF' + 'a'.repeat(40000) + '\r\n');
  await doc.save('b\n');
  expect(f.read()).toBe('\uFEFFb\r\n');
});
it('cancela se houver alteração durante o envio e remove o temporário', async () => {
  const f = fixture('abc');
  const doc = await openText(f.transport, '/a');
  f.transport.close = (_, cb) => { f.external('xyz'); cb(); };
  await expect(doc.save('novo')).rejects.toThrow(/mudou/);
  expect(f.read()).toBe('xyz');
  expect(f.pending()).toBe(0);
});
it('recusa binários e arquivos acima do limite', async () => {
  await expect(openText(fixture('a\0b').transport, '/a')).rejects.toThrow(/binário/);
  await expect(openText(fixture('x'.repeat(2097153)).transport, '/a')).rejects.toThrow(/MiB/);
});
