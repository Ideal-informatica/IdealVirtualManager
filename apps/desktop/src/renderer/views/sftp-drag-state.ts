import type { SftpEntryDTO } from '@ivm/shared';

/** Somente arquivos e diretórios podem ser movidos ou copiados por arraste. */
export const isMovableSftpEntry = (item: SftpEntryDTO): boolean => item.kind === 'file' || item.kind === 'directory';
