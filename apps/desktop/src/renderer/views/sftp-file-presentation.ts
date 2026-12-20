import type { SftpEntryDTO } from '@ivm/shared';

export type SftpFileIconKind =
  | 'folder'
  | 'pdf'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'archive'
  | 'image'
  | 'video'
  | 'audio'
  | 'code'
  | 'executable'
  | 'text'
  | 'link'
  | 'file';

interface FileGroup {
  extensions: string[];
  label: string;
  icon: SftpFileIconKind;
  tone: string;
}

const extensionOf = (name: string): string => {
  const index = name.lastIndexOf('.');
  return index > 0 && index < name.length - 1 ? name.slice(index + 1).toLocaleLowerCase() : '';
};

const groups: FileGroup[] = [
  { extensions: ['pdf'], label: 'PDF', icon: 'pdf', tone: 'pdf' },
  { extensions: ['doc', 'docx', 'odt', 'rtf'], label: 'Documento', icon: 'document', tone: 'document' },
  { extensions: ['xls', 'xlsx', 'csv', 'ods'], label: 'Planilha', icon: 'spreadsheet', tone: 'spreadsheet' },
  { extensions: ['ppt', 'pptx', 'odp'], label: 'Apresentação', icon: 'presentation', tone: 'presentation' },
  { extensions: ['zip', '7z', 'rar', 'tar', 'gz', 'bz2', 'xz'], label: 'Arquivo compactado', icon: 'archive', tone: 'archive' },
  { extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'tif', 'tiff', 'avif'], label: 'Imagem', icon: 'image', tone: 'image' },
  { extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v'], label: 'Vídeo', icon: 'video', tone: 'video' },
  { extensions: ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'], label: 'Áudio', icon: 'audio', tone: 'audio' },
  { extensions: ['js', 'jsx', 'ts', 'tsx', 'html', 'css', 'scss', 'php', 'py', 'sh', 'json', 'xml', 'yml', 'yaml', 'sql', 'go', 'rs', 'java', 'c', 'cpp', 'h'], label: 'Código', icon: 'code', tone: 'code' },
  { extensions: ['exe', 'msi', 'deb', 'rpm', 'appimage', 'dmg'], label: 'Executável', icon: 'executable', tone: 'executable' },
  { extensions: ['txt', 'log', 'md', 'ini', 'conf', 'cfg', 'env'], label: 'Texto', icon: 'text', tone: 'text' },
];

export const isPreviewImage = (item: SftpEntryDTO): boolean =>
  item.kind === 'file' && ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif'].includes(extensionOf(item.name));

export const getSftpFilePresentation = (item: SftpEntryDTO): { icon: SftpFileIconKind; label: string; tone: string } => {
  if (item.kind === 'directory') return { icon: 'folder', label: 'Pasta', tone: 'folder' };
  if (item.kind === 'symlink') return { icon: 'link', label: 'Link simbólico', tone: 'link' };
  if (item.kind !== 'file') return { icon: 'file', label: 'Outro', tone: 'other' };
  const extension = extensionOf(item.name);
  const group = groups.find((entry) => entry.extensions.includes(extension));
  return group
    ? { icon: group.icon, label: group.label, tone: group.tone }
    : { icon: 'file', label: 'Arquivo', tone: 'file' };
};
