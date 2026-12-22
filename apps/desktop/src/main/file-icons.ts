import { app, ipcMain, type BrowserWindow } from 'electron';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FILE_ICON_CHANNEL } from '@ivm/shared';

// O Windows recebe apenas um exemplo vazio em uma pasta exclusiva do aplicativo.
async function lookup(extension: string) {
  const dir = await mkdtemp(join(app.getPath('temp'), 'ivm-icon-'));
  try {
    const sample = join(dir, 'sample' + extension);
    await writeFile(sample, '', { flag: 'wx' });
    const icon = await app.getFileIcon(sample, { size: 'normal' });
    return icon.isEmpty() ? null : icon.toDataURL();
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function registerFileIcons(win: BrowserWindow, isFileOwner: (sender: Electron.WebContents) => boolean = () => false) {
  const cache = new Map<string, Promise<string | null>>();
  let queue = Promise.resolve();
  ipcMain.handle(FILE_ICON_CHANNEL, (event, ext: unknown) => {
    if (process.platform !== 'win32' || (event.sender !== win.webContents && !isFileOwner(event.sender)) ||
        event.senderFrame !== event.sender.mainFrame || typeof ext !== 'string' ||
        !/^\.[a-z0-9]{1,16}$/.test(ext)) return null;
    const hit = cache.get(ext);
    if (hit) return hit;
    if (cache.size >= 512) return null;
    const result = queue.then(() => lookup(ext)).catch(() => null);
    queue = result.then(() => undefined);
    cache.set(ext, result);
    return result;
  });
}
