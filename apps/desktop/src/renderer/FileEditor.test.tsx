import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { EditorApi, EditorDocument } from '@ivm/shared';
import { FileEditor } from './views/FileEditor';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('mantém edições por sessão, reutiliza abas e salva somente a ativa', async () => {
  let open!: (doc: EditorDocument) => void;
  const api: EditorApi = {
    subscribe: cb => { open = cb; return () => undefined; },
    save: vi.fn(async () => null), close: vi.fn(async () => null),
  };
  render(<FileEditor api={api} />);
  const file: EditorDocument = { id: '1', sessionId: 'a', server: 'web', path: '/config', fileName: 'config', text: 'a', bom: false, eol: 'LF' };
  act(() => open(file));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'editado' } });
  act(() => open({ ...file, id: '2', sessionId: 'b', server: 'db', text: 'b' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('b');
  act(() => open(file));
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('editado');
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
  expect(api.close).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 's', ctrlKey: true });
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('1', 'editado'));
  await waitFor(() => expect(screen.queryByText('Salvando…')).toBeNull());
  fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('b');
});
