import type { IDecoration, IDisposable, IMarker, Terminal } from '@xterm/xterm';

interface HighlightRule {
  pattern: RegExp;
  color: string;
  priority: number;
  trimUrl?: boolean;
}

interface HighlightSpan {
  start: number;
  end: number;
  color: string;
  priority: number;
}

interface LineSnapshot {
  text: string;
  signature: string;
  columnsByCharacter: number[];
  widthsByCharacter: number[];
  defaultForegroundByCharacter: boolean[];
}

interface HighlightedLine {
  marker: IMarker;
  signature: string;
  decorations: IDecoration[];
}

// URLs têm prioridade sobre IPs para não colorir o endereço que faz parte de um link.
const HIGHLIGHT_RULES: HighlightRule[] = [
  { pattern: /\b(?:https?:\/\/|www\.)[^\s<>"'()[\]{}]+/gi, color: '#36FFFF', priority: 0, trimUrl: true },
  {
    pattern: /(?<![\d.])(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}(?![\d.])/g,
    color: '#FF36FF',
    priority: 1,
  },
  { pattern: /\b(?:ERROR|FAILED|FAIL|FATAL|CRITICAL|ERRO|FALHA|STOPPED|DISCONNECTED|OFFLINE)\b/gi, color: '#FF6060', priority: 2 },
  { pattern: /\b(?:WARNING|WARN|AVISO|PENDING|ATENÇÃO)\b/gi, color: '#FFFF36', priority: 3 },
  { pattern: /\b(?:SUCCESS|SUCESSO|DONE|OK|ONLINE|READY|RUNNING|ACTIVE|ATIVO|CONCLU[IÍ]DO)\b/gi, color: '#60FF60', priority: 4 },
];

const MAX_HIGHLIGHTED_LINES = 400;

/** Lê o texto e as colunas reais do buffer, sem modificar os bytes recebidos por SSH. */
function snapshotLine(line: ReturnType<Terminal['buffer']['active']['getLine']>, columns: number): LineSnapshot | null {
  if (!line) return null;

  const parts: string[] = [];
  const columnsByCharacter: number[] = [];
  const widthsByCharacter: number[] = [];
  const defaultForegroundByCharacter: boolean[] = [];
  const attributes: string[] = [];
  const limit = Math.min(line.length, columns);

  for (let column = 0; column < limit; column += 1) {
    const cell = line.getCell(column);
    if (!cell || cell.getWidth() === 0) continue;

    const chars = cell.getChars() || ' ';
    const width = Math.max(1, cell.getWidth());
    parts.push(chars);
    attributes.push([
      cell.getFgColorMode(),
      cell.getFgColor(),
      cell.isBold(),
      cell.isDim(),
      cell.isUnderline(),
      cell.isInverse(),
      cell.isInvisible(),
    ].join(':'));

    for (let index = 0; index < chars.length; index += 1) {
      columnsByCharacter.push(column);
      widthsByCharacter.push(width);
      defaultForegroundByCharacter.push(cell.isFgDefault());
    }
  }

  const text = parts.join('');
  if (!text.trim()) return { text, signature: '', columnsByCharacter, widthsByCharacter, defaultForegroundByCharacter };

  return {
    text,
    signature: `${text}\u0000${attributes.join('|')}`,
    columnsByCharacter,
    widthsByCharacter,
    defaultForegroundByCharacter,
  };
}

function findHighlightSpans(snapshot: LineSnapshot): HighlightSpan[] {
  const candidates: HighlightSpan[] = [];

  for (const rule of HIGHLIGHT_RULES) {
    // Reinicia o cursor da expressão para reutilizar os padrões entre linhas.
    rule.pattern.lastIndex = 0;
    for (const match of snapshot.text.matchAll(rule.pattern)) {
      const matchedText = match[0];
      const start = match.index;
      if (start === undefined) continue;

      const value = rule.trimUrl ? matchedText.replace(/[),.;!?]+$/g, '') : matchedText;
      if (!value) continue;

      candidates.push({
        start,
        end: start + value.length,
        color: rule.color,
        priority: rule.priority,
      });
    }
  }

  candidates.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - a.end);

  const accepted: HighlightSpan[] = [];
  let lastEnd = -1;

  for (const candidate of candidates) {
    if (candidate.start < lastEnd) continue;

    // Mantém intactas as cores que o próprio programa remoto já enviou via ANSI.
    let hasDefaultForeground = true;
    for (let index = candidate.start; index < candidate.end; index += 1) {
      if (!snapshot.defaultForegroundByCharacter[index]) {
        hasDefaultForeground = false;
        break;
      }
    }
    if (!hasDefaultForeground) continue;

    accepted.push(candidate);
    lastEnd = candidate.end;
  }

  return accepted;
}

function disposeHighlightedLine(line: HighlightedLine): void {
  for (const decoration of line.decorations) decoration.dispose();
  if (!line.marker.isDisposed) line.marker.dispose();
}

/**
 * Realce local inspirado no MobaXterm.
 * Atua somente sobre as células já renderizadas no buffer normal; não altera dados SSH.
 */
export function installTerminalSyntaxHighlight(terminal: Terminal): IDisposable {
  let tracked = new Map<number, HighlightedLine>();

  const refresh = (): void => {
    const buffer = terminal.buffer.active;
    // Programas de tela cheia (vim, htop, ncurses etc.) mantêm o controle da própria tela.
    if (buffer.type !== 'normal') return;

    const firstLine = Math.max(0, buffer.length - MAX_HIGHLIGHTED_LINES);
    const cursorLine = buffer.baseY + buffer.cursorY;
    const previous = new Map<number, HighlightedLine>();

    for (const entry of tracked.values()) {
      if (!entry.marker.isDisposed) previous.set(entry.marker.line, entry);
    }

    const next = new Map<number, HighlightedLine>();

    // Preserva decorações antigas que ainda estão no scrollback, fora da janela reavaliada.
    for (const [lineNumber, entry] of previous) {
      if (lineNumber < firstLine) {
        next.set(lineNumber, entry);
        previous.delete(lineNumber);
      }
    }

    for (let lineNumber = firstLine; lineNumber < buffer.length; lineNumber += 1) {
      const line = buffer.getLine(lineNumber);
      const snapshot = snapshotLine(line, terminal.cols);
      const existing = previous.get(lineNumber);

      if (!snapshot) {
        if (existing) {
          disposeHighlightedLine(existing);
          previous.delete(lineNumber);
        }
        continue;
      }

      if (existing && existing.signature === snapshot.signature) {
        next.set(lineNumber, existing);
        previous.delete(lineNumber);
        continue;
      }

      if (existing) {
        disposeHighlightedLine(existing);
        previous.delete(lineNumber);
      }

      const spans = findHighlightSpans(snapshot);
      if (spans.length === 0) continue;

      const marker = terminal.registerMarker(lineNumber - cursorLine);
      if (!marker) continue;

      const decorations: IDecoration[] = [];
      for (const span of spans) {
        const firstColumn = snapshot.columnsByCharacter[span.start];
        const lastCharacter = span.end - 1;
        const lastColumn = snapshot.columnsByCharacter[lastCharacter];
        const lastWidth = snapshot.widthsByCharacter[lastCharacter];
        if (firstColumn === undefined || lastColumn === undefined || lastWidth === undefined) continue;

        const decoration = terminal.registerDecoration({
          marker,
          x: firstColumn,
          width: Math.max(1, lastColumn + lastWidth - firstColumn),
          foregroundColor: span.color,
          layer: 'bottom',
        });
        if (decoration) decorations.push(decoration);
      }

      if (decorations.length > 0) {
        next.set(marker.line, { marker, signature: snapshot.signature, decorations });
      } else {
        marker.dispose();
      }
    }

    // Descarta entradas que foram substituídas, apagadas ou removidas do buffer.
    for (const entry of previous.values()) disposeHighlightedLine(entry);

    tracked = next;
  };

  const parsed = terminal.onWriteParsed(refresh);
  const rendered = terminal.onRender(refresh);
  const resized = terminal.onResize(refresh);

  return {
    dispose() {
      parsed.dispose();
      rendered.dispose();
      resized.dispose();
      for (const entry of tracked.values()) disposeHighlightedLine(entry);
      tracked.clear();
    },
  };
}
