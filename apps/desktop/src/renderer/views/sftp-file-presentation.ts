import type { SftpEntryDTO } from '@ivm/shared';

const extensionOf = (name: string): string => {
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index + 1).toLocaleLowerCase() : '';
};

const groups: Array<{ extensions: string[]; label: string; symbol: string; tone: string }> = [
  { extensions: ['pdf'], label: 'PDF', symbol: 'PDF', tone: 'pdf' },
  { extensions: ['doc', 'docx', 'odt', 'rtf'], label: 'Documento', symbol: 'DOC', tone: 'document' },
  { extensions: ['xls', 'xlsx', 'csv', 'ods'], label: 'Planilha', symbol: 'XLS', tone: 'spreadsheet' },
  { extensions: ['ppt', 'pptx', 'odp'], label: 'Apresentação', symbol: 'PPT', tone: 'presentation' },
  { extensions: ['zip', '7z', 'rar', 'tar', 'gz', 'bz2', 'xz'], label: 'Arquivo compactado', symbol: 'ZIP', tone: 'archive' },
  { extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'tif', 'tiff', 'avif'], label: 'Imagem', symbol: 'IMG', tone: 'image' },
  { extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v'], label: 'Vídeo', symbol: 'VID', tone: 'video' },
  { extensions: ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'], label: 'Áudio', symbol: '♪', tone: 'audio' },
  { extensions: ['js', 'jsx', 'ts', 'tsx', 'html', 'css', 'scss', 'php', 'py', 'sh', 'json', 'xml', 'yml', 'yaml', 'sql', 'go', 'rs', 'java', 'c', 'cpp', 'h'], label: 'Código', symbol: '</>', tone: 'code' },
  { extensions: ['exe', 'msi', 'deb', 'rpm', 'appimage', 'dmg'], label: 'Executável', symbol: 'APP', tone: 'executable' },
  { extensions: ['txt', 'log', 'md', 'ini', 'conf', 'cfg', 'env'], label: 'Texto', symbol: 'TXT', tone: 'text' },
];

export const isPreviewImage = (item: SftpEntryDTO): boolean =>
  item.kind === 'file' && ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif'].includes(extensionOf(item.name));

export const getSftpFilePresentation = (item: SftpEntryDTO): { symbol: string; label: string; tone: string } => {
  if (item.kind === 'directory') return { symbol: 'DIR', label: 'Pasta', tone: 'folder' };
  if (item.kind === 'symlink') return { symbol: '↗', label: 'Link simbólico', tone: 'link' };
  if (item.kind !== 'file') return { symbol: '···', label: 'Outro', tone: 'other' };
  const extension = extensionOf(item.name);
  const group = groups.find((entry) => entry.extensions.includes(extension));
  return group ? { symbol: group.symbol, label: group.label, tone: group.tone } : { symbol: extension ? extension.slice(0, 4).toUpperCase() : 'FILE', label: 'Arquivo', tone: 'file' };
};
