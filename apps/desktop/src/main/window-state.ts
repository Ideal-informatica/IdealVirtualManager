export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type WindowWorkArea = WindowRect;
export interface PersistedWindowState extends WindowRect {
  isMaximized: boolean;
}

const MIN_SAVED_WIDTH = 640;
const MIN_SAVED_HEIGHT = 400;
const MAX_SAVED_DIMENSION = 10000;
const MIN_VISIBLE_WIDTH = 160;
const MIN_VISIBLE_HEIGHT = 80;

export function parseWindowState(raw: string, minimum = { width: MIN_SAVED_WIDTH, height: MIN_SAVED_HEIGHT }): PersistedWindowState | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const state = value as Record<string, unknown>;
    const numeric = ['x', 'y', 'width', 'height'] as const;
    if (!numeric.every((key) => typeof state[key] === 'number' && Number.isFinite(state[key]))) return null;
    if (typeof state.isMaximized !== 'boolean') return null;

    const x = state.x as number;
    const y = state.y as number;
    const width = state.width as number;
    const height = state.height as number;
    if (Math.abs(x) > 100000 || Math.abs(y) > 100000) return null;
    if (width < minimum.width || height < minimum.height) return null;
    if (width > MAX_SAVED_DIMENSION || height > MAX_SAVED_DIMENSION) return null;

    return { x, y, width, height, isMaximized: state.isMaximized };
  } catch {
    return null;
  }
}

export function createDefaultWindowState(workArea: WindowWorkArea, size = { width: 1280, height: 800 }): PersistedWindowState {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
    isMaximized: false,
  };
}

function intersectionArea(bounds: WindowRect, area: WindowWorkArea): { width: number; height: number; area: number } {
  const width = Math.max(0, Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x));
  const height = Math.max(0, Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y));
  return { width, height, area: width * height };
}

export function restoreWindowState(
  saved: PersistedWindowState | null,
  workAreas: WindowWorkArea[],
  fallback: PersistedWindowState,
): PersistedWindowState {
  if (!saved || workAreas.length === 0) return { ...fallback, isMaximized: saved?.isMaximized ?? false };

  const best = workAreas
    .map((workArea) => ({ workArea, overlap: intersectionArea(saved, workArea) }))
    .sort((a, b) => b.overlap.area - a.overlap.area)[0];

  if (!best || best.overlap.width < MIN_VISIBLE_WIDTH || best.overlap.height < MIN_VISIBLE_HEIGHT) {
    const primary = workAreas[0];
    if (!primary) return { ...fallback, isMaximized: saved.isMaximized };
    const width = Math.min(fallback.width, primary.width);
    const height = Math.min(fallback.height, primary.height);
    return {
      x: primary.x + Math.round((primary.width - width) / 2),
      y: primary.y + Math.round((primary.height - height) / 2),
      width,
      height,
      isMaximized: saved.isMaximized,
    };
  }

  const area = best.workArea;
  const width = Math.min(saved.width, area.width);
  const height = Math.min(saved.height, area.height);
  const visibleWidth = Math.min(MIN_VISIBLE_WIDTH, width);
  const visibleHeight = Math.min(MIN_VISIBLE_HEIGHT, height);
  const minX = area.x - width + visibleWidth;
  const maxX = area.x + area.width - visibleWidth;
  const minY = area.y;
  const maxY = area.y + area.height - visibleHeight;

  return {
    x: Math.max(minX, Math.min(saved.x, maxX)),
    y: Math.max(minY, Math.min(saved.y, maxY)),
    width,
    height,
    isMaximized: saved.isMaximized,
  };
}
