import { describe, expect, it } from 'vitest';
import type { SftpEntryDTO } from '@ivm/shared';
import { getSftpFilePresentation, isPreviewImage } from './sftp-file-presentation';

const entry = (name: string, kind: SftpEntryDTO['kind'] = 'file'): SftpEntryDTO => ({
  name,
  path: `/tmp/${name}`,
  kind,
  size: 128,
  modifiedAt: null,
  permissions: '644',
});

describe('apresentação visual dos arquivos SFTP', () => {
  it.each([
    ['manual.pdf', 'pdf', 'PDF'],
    ['relatorio.docx', 'document', 'Documento'],
    ['dados.xlsx', 'spreadsheet', 'Planilha'],
    ['aula.pptx', 'presentation', 'Apresentação'],
    ['backup.zip', 'archive', 'Arquivo compactado'],
    ['foto.PNG', 'image', 'Imagem'],
    ['video.mp4', 'video', 'Vídeo'],
    ['audio.mp3', 'audio', 'Áudio'],
    ['app.tsx', 'code', 'Código'],
    ['instalador.exe', 'executable', 'Executável'],
    ['config.txt', 'text', 'Texto'],
    ['sem-extensao', 'file', 'Arquivo'],
  ] as const)('classifica %s com ícone gráfico %s', (name, icon, label) => {
    expect(getSftpFilePresentation(entry(name))).toMatchObject({ icon, label });
  });

  it('usa ícone de pasta e link simbólico', () => {
    expect(getSftpFilePresentation(entry('projeto', 'directory')).icon).toBe('folder');
    expect(getSftpFilePresentation(entry('atalho', 'symlink')).icon).toBe('link');
  });

  it('reconhece imagens para miniaturas', () => {
    expect(isPreviewImage(entry('foto.webp'))).toBe(true);
    expect(isPreviewImage(entry('documento.pdf'))).toBe(false);
  });
});
