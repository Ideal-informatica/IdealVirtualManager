import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { app, screen, type BrowserWindow } from 'electron';
import { createDefaultWindowState, parseWindowState, restoreWindowState } from './window-state';

export function applicationIcon() {
  const iconCandidates = [
    join(app.getAppPath(), 'build', 'icon.ico'),
    join(app.getAppPath(), '..', '..', 'build', 'icon.ico'),
    join(process.cwd(), 'build', 'icon.ico'),
    join(process.cwd(), '..', '..', 'build', 'icon.ico'),
  ];
  return iconCandidates.find((candidate) => existsSync(candidate));
}

export function windowLayout(dataDir: string, editor = false, dockerFiles = false, datastoreKey?: string) {
  const datastoreState = datastoreKey ? 'esxi-datastore-' + createHash('sha256').update(datastoreKey).digest('hex').slice(0, 32) + '-window-state.json' : undefined;
  const windowStatePath = join(dataDir, datastoreState ?? (dockerFiles ? 'docker-files-window-state.json' : editor ? 'editor-window-state.json' : 'window-state.json'));
  const primary = screen.getPrimaryDisplay();
  const workAreas = [primary.workArea, ...screen.getAllDisplays().filter(d => d.id !== primary.id).map(d => d.workArea)];
  const defaultState = createDefaultWindowState(primary.workArea, editor ? { width: 1050, height: 720 } : undefined);
  let savedState: ReturnType<typeof parseWindowState> = null;
  try {
    savedState = existsSync(windowStatePath)
      ? parseWindowState(readFileSync(windowStatePath, 'utf8'), editor ? { width: 540, height: 340 } : undefined)
      : null;
  } catch {
    // Mantém null quando o arquivo estiver ausente ou inválido.
  }
  const restored = restoreWindowState(savedState, workAreas, defaultState);

  return { restored, track: (win: BrowserWindow) => track(win, windowStatePath) };
}

function track(win: BrowserWindow, windowStatePath: string) {
  let maximized = win.isMaximized();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const persistWindowState = () => {
    if (win.isDestroyed() || win.isFullScreen()) return;
    if (!win.isMinimized()) maximized = win.isMaximized();
    const bounds = maximized || win.isMinimized() ? win.getNormalBounds() : win.getBounds();
    const state = { ...bounds, isMaximized: maximized };
    const temporaryPath = `${windowStatePath}.tmp`;
    try {
      writeFileSync(temporaryPath, `${JSON.stringify(state)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(temporaryPath, windowStatePath);
    } catch {
      try { unlinkSync(temporaryPath); } catch { /* arquivo temporário já removido */ }
    }
  };
  const scheduleWindowStateSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(persistWindowState, 300);
  };
  win.on('move', scheduleWindowStateSave);
  win.on('resize', scheduleWindowStateSave);
  win.on('maximize', () => { maximized = true; scheduleWindowStateSave(); });
  win.on('unmaximize', () => { maximized = false; scheduleWindowStateSave(); });
  win.on('close', () => {
    if (saveTimer) clearTimeout(saveTimer);
    persistWindowState();
  });
  win.on('restore', scheduleWindowStateSave);
  win.on('closed', () => {
    if (saveTimer) clearTimeout(saveTimer);
  });
}
