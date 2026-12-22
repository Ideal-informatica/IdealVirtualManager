import { useScrollableTabs, tabStripKey } from '../keyboard-navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EditorApi, EditorDocument } from '@ivm/shared';
import './file-editor.css';

type Tab = EditorDocument & { saved: string; busy: boolean; error: string };
const dirty = (doc: Tab) => doc.text !== doc.saved;
const locationOf = (doc: Tab) => doc.server + ' · ' + doc.path;

import { createEditor, language, replaceAll } from './editor-engine';
import type { Ace } from 'ace-builds';

const icons = {
  save:'M3 3h14l4 4v14H3z M7 3v7h10V3M7 21v-7h10v7',
  undo:'M9 5L3 11l6 6M3 11h11q7 0 7 8',
  redo:'M15 5l6 6-6 6M21 11H10q-7 0-7 8',
  find:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  replace:'M3 7h17l-4-4m4 4-4 4M21 17H4l4-4m-4 4 4 4',
  wrap:'M3 5h18M3 11h14a4 4 0 0 1 0 8h-6m3-3-3 3 3 3M3 17h4',
  spaces:'M13 21V4h5v17M21 4H9a5 5 0 0 0 0 10h4',
  previous:'M12 21V3m-7 7 7-7 7 7', next:'M12 3v18m-7-7 7 7 7-7',
  all:'M2 6h18l-3-3m3 3-3 3M2 13h18l-3-3m3 3-3 3M2 20h18l-3-3m3 3-3 3',
  close:'M5 5l14 14M19 5 5 19',
  match:'M2 18 7 5l5 13M4 14h6M15 10q6-3 6 2v6m0-5q-9 0-5 5 2 1 5-2',
};
function Tool({ icon, label, click, pressed, disabled }: {
  icon: keyof typeof icons; label: string; click: () => void; pressed?: boolean; disabled?: boolean;
}) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} aria-pressed={pressed} onClick={click}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[icon]} /></svg>
  </button>;
}
type Editors = Map<string, Ace.Editor>;
function BufferPane({ doc, active, change, editors, wrap, spaces }: {
  doc: Tab; active: boolean; change: (text: string) => void; editors: Editors; wrap: boolean; spaces: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState([1, 1]);
  const [mode] = useState(() => language(doc.path, doc.text));
  useLayoutEffect(() => {
    const el = host.current!;
    const editor = createEditor(el, mode, doc.text);
    editor.setReadOnly(doc.readOnly===true);
    editors.set(doc.id, editor);
    editor.textInput.getElement().setAttribute('aria-label', (doc.readOnly?'Visualizar ':'Editar ') + doc.path);
    let queued = false;
    editor.on('change', () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (editors.get(doc.id) === editor) change(editor.getValue());
      });
    });
    editor.selection.on('changeCursor', () => {
      const pos = editor.getCursorPosition();
      setPosition([pos.row + 1, pos.column + 1]);
    });
    return () => { editors.delete(doc.id); editor.destroy(); el.replaceChildren(); };
  }, [doc.id, editors, mode]);
  useLayoutEffect(() => {
    const editor = editors.get(doc.id)!;
    editor.session.setUseWrapMode(wrap);
    editor.setShowInvisibles(spaces);
    if (active) { editor.resize(true); editor.focus(); }
  }, [doc.id, active, editors, wrap, spaces]);
  return <section className="ed-pane" hidden={!active} role="tabpanel" aria-label={locationOf(doc)}>
    <div ref={host} className="ed-code" />
    {doc.error && <div className="ed-error" role="alert">{doc.error}</div>}
    <footer><strong>{doc.readOnly ? 'Somente leitura' : doc.busy ? 'Salvando…' : dirty(doc) ? 'Alterações não salvas' : 'Sincronizado'}</strong>
      <span>Ln {position[0]} · Col {position[1]}</span><span>{mode.toUpperCase()}</span>
      <span>UTF-8{doc.bom ? ' BOM' : ''}</span><span>{doc.eol}</span></footer>
  </section>;
}

export function FileEditor({ api }: { api: EditorApi }) {
  const tabStrip=useScrollableTabs<HTMLElement>();
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [id, select] = useState('');
  const tab = tabs.find(item => item.id === id) ?? tabs[0];
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [editors] = useState<Editors>(() => new Map());
  const activeEditor = () => tab && editors.get(tab.id);
  const [message, report] = useState('');
  const [replace, setReplace] = useState(false);
  const [replacement, setReplacement] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wrap, setWrap] = useState(() => localStorage.getItem('editor.wrap') === '1');
  const [spaces, setSpaces] = useState(false);
  const toggleWrap = () => { localStorage.setItem('editor.wrap', wrap ? '0' : '1'); setWrap(!wrap); };
  const input = useRef<HTMLInputElement>(null);
  const locks = useRef(new Set<string>());
  const patch = (key: string, props: Partial<Tab>) => setTabs(items => items.map(d => d.id === key ? { ...d, ...props } : d));

  useEffect(() => api.subscribe(file => {
    setTabs(items => items.some(d => d.id === file.id) ? items :
      [...items, { ...file, saved: file.text, busy: false, error: '' }]);
    select(file.id);
  }), [api]);
  useLayoutEffect(() => {
    document.title = tab ? (dirty(tab) ? '● ' : '') + locationOf(tab) + ' — Editor IVM' : 'Editor IVM';
    const guard = (event: BeforeUnloadEvent) => {
      if (tabs.some(dirty) || locks.current.size) { event.preventDefault(); event.returnValue = 'Alterações não salvas'; }
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [tabs, tab]);
  useEffect(() => {
    document.querySelector('.ed-tabs [aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    report('');
  }, [tab?.id]);

  async function save(doc: Tab) {
    if (doc.readOnly || locks.current.has(doc.id) || !dirty(doc)) return;
    locks.current.add(doc.id);
    patch(doc.id, { busy: true, error: '' });
    try {
      const error = await api.save(doc.id, doc.text);
      patch(doc.id, error ? { error } : { saved: doc.text });
    } catch { patch(doc.id, { error: 'Não foi possível confirmar o salvamento. O texto permanece no editor.' }); }
    finally { locks.current.delete(doc.id); patch(doc.id, { busy: false }); }
  }
  async function close(doc: Tab) {
    if (locks.current.has(doc.id)) return;
    if (dirty(doc) && !window.confirm('Descartar as alterações não salvas em ' + locationOf(doc) + '?')) return;
    locks.current.add(doc.id);
    try {
      const error = await api.close(doc.id);
      if (error) { patch(doc.id, { error }); return; }
      const index = tabs.indexOf(doc);
      const adjacent = tabs[index + 1] ?? tabs[index - 1];
      select(current => current === doc.id ? adjacent?.id ?? '' : current);
      setTabs(items => items.filter(d => d.id !== doc.id));
    } catch { patch(doc.id, { error: 'Não foi possível fechar esta aba.' }); }
    finally { locks.current.delete(doc.id); }
  }
  function find(backwards = false) {
    const current = activeEditor();
    if (!current || !query) return;
    const result = current.find(query, { backwards, wrap: true, caseSensitive: matchCase, regExp: false, wholeWord: false });
    report(result ? '' : 'Nenhuma ocorrência');
  }
  function substitute(all: boolean) {
    const current = activeEditor();
    if (!current || !query || tab?.readOnly) return;
    if (all) {
      const count = replaceAll(current, query, replacement, matchCase);
      report(count + (count === 1 ? ' substituição' : ' substituições'));
      return;
    }
    const selected = current.getSelectedText();
    if (matchCase ? selected === query : selected.toLowerCase() === query.toLowerCase()) {
      current.insert(replacement);
    }
    find();
  }
  const showSearch = (withReplace: boolean) => {
    const selected = activeEditor()?.getSelectedText();
    if (selected && !selected.includes("\n")) setQuery(selected);
    report(''); setSearch(true); setReplace(withReplace&&!tab?.readOnly);
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
  };
  const hideSearch = () => { setSearch(false); activeEditor()?.focus(); };
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && search) hideSearch();
      if (e.key === 'F3' && query) { e.preventDefault(); find(e.shiftKey); }
      if (e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); toggleWrap(); }
      if (!tab || !(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (!['s', 'w', 'f', 'h', 'tab'].includes(key)) return;
      e.preventDefault(); e.stopPropagation();
      if (key === 's') void save(tab);
      if (key === 'w') void close(tab);
      if (key === 'f' || key === 'h') showSearch(key === 'h');
      if (key === 'tab') select(tabs[(tabs.indexOf(tab) + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]!.id);
    };
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  });

  return <main className="ivm-editor">
    <header>
      <Tool icon="save" label="Salvar (Ctrl+S)" disabled={!tab || tab.readOnly || !dirty(tab) || tab.busy} click={() => tab && void save(tab)} />
      <Tool icon="undo" label="Desfazer (Ctrl+Z)" disabled={!tab||tab.readOnly} click={() => { activeEditor()?.undo(); activeEditor()?.focus(); }} />
      <Tool icon="redo" label="Refazer (Ctrl+Y)" disabled={!tab||tab.readOnly} click={() => { activeEditor()?.redo(); activeEditor()?.focus(); }} />
      <i />
      <Tool icon="find" label="Localizar (Ctrl+F)" disabled={!tab} click={() => showSearch(false)} />
      <Tool icon="replace" label="Substituir (Ctrl+H)" disabled={!tab||tab.readOnly} click={() => showSearch(true)} />
      <i />
      <Tool icon="wrap" label="Quebra automática de linha (Alt+Z)" pressed={wrap} click={toggleWrap} />
      <Tool icon="spaces" label="Mostrar espaços e tabulações" pressed={spaces} click={() => setSpaces(!spaces)} />
      <small>{tabs.length} {tabs.length === 1 ? 'arquivo' : 'arquivos'}</small>
    </header>
    <nav ref={tabStrip.ref} className="ed-tabs" role="tablist" aria-label="Arquivos abertos" onKeyDown={tabStripKey}>
      {tabs.map(doc => <div key={doc.id} className={doc === tab ? 'active' : ''} title={locationOf(doc)}
        onMouseDown={e=>{if(e.button===1)e.preventDefault();}} onAuxClick={e=>{if(e.button===1){e.preventDefault();void close(doc);}}}>
        <button role="tab" aria-selected={doc === tab} onClick={() => select(doc.id)}>
          {dirty(doc) && <i aria-label="Modificado" />}<span>{doc.fileName}</span>
          {tabs.some(d => d !== doc && d.fileName === doc.fileName) && <small>{doc.server} · {doc.path.slice(0, -doc.fileName.length)}</small>}
        </button>
        <button aria-label={'Fechar ' + doc.fileName} disabled={doc.busy} onClick={() => void close(doc)}>×</button>
      </div>)}
    </nav>
    {tab ? <div className="ed-path"><b>{tab.server}</b><span title={tab.path}>{tab.path}</span></div> :
      <div className="ed-empty">Abra um arquivo de texto com dois cliques no SFTP.</div>}
    {search && tab && <form onSubmit={e => { e.preventDefault(); find(); }}>
      <input ref={input} aria-label="Localizar texto" placeholder="Localizar" value={query} onChange={e => { setQuery(e.target.value); report(''); }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey); } }} />
      <Tool icon="match" label="Diferenciar maiúsculas e minúsculas" pressed={matchCase} click={() => setMatchCase(!matchCase)} />
      <Tool icon="previous" label="Anterior (Shift+F3)" disabled={!query} click={() => find(true)} />
      <Tool icon="next" label="Próximo (F3)" disabled={!query} click={() => find()} />
      {replace && !tab.readOnly && <>
        <input aria-label="Substituir por" placeholder="Substituir por" value={replacement} onChange={e => setReplacement(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); substitute(false); } }} />
        <Tool icon="replace" label="Substituir seleção e localizar próxima" disabled={!query} click={() => substitute(false)} />
        <Tool icon="all" label="Substituir tudo nesta aba" disabled={!query} click={() => substitute(true)} />
      </>}
      <span role="status">{message}</span>
      <Tool icon="close" label="Fechar busca (Esc)" click={hideSearch} />
    </form>}
    {tabs.map(doc => <BufferPane editors={editors} wrap={wrap} spaces={spaces} key={doc.id} doc={doc} active={tab === doc} change={text => {if(!doc.readOnly)patch(doc.id, { text });}} />)}
  </main>;
}
