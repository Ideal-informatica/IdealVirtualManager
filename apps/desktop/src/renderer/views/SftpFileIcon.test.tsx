import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SftpFileIcon } from './SftpFileIcon';

describe('ícones gráficos SFTP', () => {
  it('renderiza SVG sem abreviações textuais para representar tipos de arquivo', () => {
    const { container } = render(<SftpFileIcon kind="pdf" />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('viewBox')).toBe('0 0 32 32');
    expect(svg?.textContent).toBe('');
  });

  it('renderiza pasta como desenho vetorial', () => {
    const { container } = render(<SftpFileIcon kind="folder" />);
    expect(container.querySelector('svg path')).not.toBeNull();
    expect(container.textContent).toBe('');
  });
});
