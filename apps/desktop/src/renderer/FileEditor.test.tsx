import { StrictMode } from 'react';
import { SftpFileIcon } from './views/SftpFileIcon';
import { language } from './views/editor-engine';
import * as ace from 'ace-builds';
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
  render(<StrictMode><FileEditor api={api} /></StrictMode>);
  const file: EditorDocument = { id: '1', sessionId: 'a', server: 'web', path: '/config', fileName: 'config', text: 'a', bom: false, eol: 'LF' };
  act(() => open(file));
  const active = () => ace.edit(document.querySelector<HTMLElement>('.ed-pane:not([hidden]) .ed-code')!);
  await act(async () => { active().setValue('editado', -1); });
  act(() => open({ ...file, id: '2', sessionId: 'b', server: 'db', text: 'b' }));
  expect(active().getValue()).toBe('b');
  act(() => open(file));
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  expect(active().getValue()).toBe('editado');
  fireEvent.click(screen.getByLabelText('Quebra automática de linha (Alt+Z)'));
  expect(active().session.getUseWrapMode()).toBe(true);
  fireEvent.click(screen.getByLabelText('Substituir (Ctrl+H)'));
  fireEvent.change(screen.getByLabelText('Localizar texto'), { target: { value: 'editado' } });
  fireEvent.change(screen.getByLabelText('Substituir por'), { target: { value: 'novo' } });
  await act(async () => { fireEvent.click(screen.getByLabelText('Substituir tudo nesta aba')); });
  expect(active().getValue()).toBe('novo');
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.keyDown(window, { key: 'w', ctrlKey: true });
  expect(api.close).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 's', ctrlKey: true });
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('1', 'novo'));
  await waitFor(() => expect(screen.queryByText('Salvando…')).toBeNull());
  fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true });
  expect(active().getValue()).toBe('b');
});

it('identifica configurações e scripts sem depender da extensão', () => {
  expect(language('/etc/nginx/sites-available/loja', '')).toBe('nginx');
  expect(language('/loja/.env.local', '')).toBe('ini');
  expect(language('/root/backup', '#!/bin/bash')).toBe('sh');
  expect(language('/srv/compose.yaml', '')).toBe('yaml');
  expect(language('/srv/index.php', '')).toBe('php');
});

it('compartilha o ícone da extensão e não envia nomes ao Windows', async () => {
  const fileIcon = vi.fn(async () => 'data:image/png;base64,AAAA');
  const previous = window.ivm;
  try {
    window.ivm = { ...previous, fileIcon };
    const { container } = render(<><SftpFileIcon kind="folder" name="docs.pdf" /><SftpFileIcon kind="pdf" name="primeiro.PDF" /><SftpFileIcon kind="pdf" name="outro.pdf" /></>);
    await waitFor(() => expect(container.querySelectorAll('img')).toHaveLength(2));
    expect(container.querySelectorAll("svg")).toHaveLength(1);
    expect(fileIcon).toHaveBeenCalledTimes(1);
    expect(fileIcon).toHaveBeenCalledWith('.pdf');
  } finally { window.ivm = previous; }
});

it('exibe texto de imagem ou volume protegido sem permitir alteração',async()=>{
  let open!:(doc:EditorDocument)=>void;
  const api:EditorApi={subscribe:cb=>{open=cb;return()=>undefined;},save:vi.fn(async()=>null),close:vi.fn(async()=>null)};
  render(<FileEditor api={api}/>);
  act(()=>open({id:'ro',sessionId:'s',server:'imagem',path:'/etc/test',fileName:'test',text:'conteúdo',bom:false,eol:'LF',readOnly:true}));
  const editor=ace.edit(document.querySelector<HTMLElement>('.ed-code')!);
  expect(editor.getReadOnly()).toBe(true);
  expect(screen.getByText('Somente leitura')).toBeTruthy();
  expect((screen.getByLabelText('Salvar (Ctrl+S)') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(window,{key:'s',ctrlKey:true});
  expect(api.save).not.toHaveBeenCalled();
});

it('rola abas com o mouse, navega por setas e protege alterações no clique central', async()=>{
  let open!:(doc:EditorDocument)=>void;
  const api:EditorApi={subscribe:cb=>{open=cb;return()=>undefined;},save:vi.fn(async()=>null),close:vi.fn(async()=>null)};
  render(<FileEditor api={api}/>);
  const file:EditorDocument={id:'one',sessionId:'s',server:'web',path:'/one',fileName:'one',text:'original',bom:false,eol:'LF'};
  act(()=>open(file));act(()=>open({...file,id:'two',path:'/two',fileName:'two'}));
  const strip=screen.getByRole('tablist');
  Object.defineProperty(strip,'scrollWidth',{value:400});Object.defineProperty(strip,'clientWidth',{value:100});
  fireEvent.wheel(strip,{deltaY:75});
  expect(strip.scrollLeft).toBe(75);
  const tabs=screen.getAllByRole('tab');
  fireEvent.keyDown(tabs[1]!,{key:'ArrowLeft'});
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
  await act(async()=>{ace.edit(document.querySelector<HTMLElement>('.ed-pane:not([hidden]) .ed-code')!).setValue('alterado',-1);});
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  fireEvent(tabs[0]!,new MouseEvent('auxclick',{button:1,bubbles:true,cancelable:true}));
  expect(api.close).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  fireEvent(tabs[0]!,new MouseEvent('auxclick',{button:1,bubbles:true,cancelable:true}));
  await waitFor(()=>expect(api.close).toHaveBeenCalledWith('one'));
  await waitFor(()=>expect(screen.getAllByRole('tab')).toHaveLength(1));
});
