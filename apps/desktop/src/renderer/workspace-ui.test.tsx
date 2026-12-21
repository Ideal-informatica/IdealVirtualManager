import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useFlash, useSidebar } from './workspace-ui';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.removeItem('ivm.sidebar.files');
});

function Panel({ files }: { files: boolean }) {
  const panel = useSidebar(files ? 'files' : 'servers');
  return <div data-collapsed={panel.collapsed}>{panel.button}</div>;
}

it('recolhe uma lista sem alterar outra e restaura a preferência', () => {
  const ui = render(<Panel files />);
  fireEvent.click(screen.getByLabelText('Ocultar lista de arquivos SFTP'));
  expect(ui.container.firstElementChild?.getAttribute('data-collapsed')).toBe('files');
  ui.rerender(<Panel files={false} />);
  expect(screen.getByLabelText('Ocultar lista de servidores').getAttribute('aria-expanded')).toBe('true');
  ui.unmount();
  render(<Panel files />);
  fireEvent.click(screen.getByLabelText('Mostrar lista de arquivos SFTP'));
  expect(screen.getByLabelText('Ocultar lista de arquivos SFTP')).toBeTruthy();
});

it('reinicia o prazo para avisos repetidos e aguarda a leitura', () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook((paused: boolean) => useFlash(3000, paused), { initialProps: false });
  act(() => result.current[1]('Salvo'));
  act(() => { vi.advanceTimersByTime(2500); });
  act(() => result.current[1]('Salvo'));
  act(() => { vi.advanceTimersByTime(1000); });
  expect(result.current[0]).toBe('Salvo');
  rerender(true);
  act(() => { vi.advanceTimersByTime(5000); });
  expect(result.current[0]).toBe('Salvo');
  rerender(false);
  act(() => { vi.advanceTimersByTime(3000); });
  expect(result.current[0]).toBeNull();
});
