import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EditorApi, EditorDocument } from '@ivm/shared';
import './file-editor.css';

type Tab = EditorDocument & { saved: string; busy: boolean; error: string };
const dirty = (doc: Tab) => doc.text !== doc.saved;
const locationOf = (doc: Tab) => doc.server + ' · ' + doc.path;

function BufferPane({ doc, active, change }: { doc: Tab; active: boolean; change: (text: string) => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [position, setPosition] = useState([1, 1]);
  const [scroll, setScroll] = useState(0);
  const lineCount = doc.text.split('\n').length;
  const start = Math.floor(scroll / 21);
  const updatePosition = () => {
    const el = area.current;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart);
    setPosition([before.split('\n').length, before.length - before.lastIndexOf('\n')]);
  };
  useLayoutEffect(() => {
    if (active) { area.current?.focus(); updatePosition(); }
  }, [active]);
  return <section className="ed-pane" hidden={!active} role="tabpanel" aria-label={locationOf(doc)}>
    <div className="ed-body">
      <div className="ed-lines" aria-hidden="true">
        <div style={{ transform: 'translateY(-' + scroll % 21 + 'px)' }}>
          {Array.from({ length: Math.max(0, Math.min(300, lineCount - start)) }, (_, i) =>
            <div className={position[0] === start + i + 1 ? 'current' : ''} key={i}>{start + i + 1}</div>)}
        </div>
      </div>
      <textarea aria-label={'Editar ' + doc.path} ref={area} wrap="off" spellCheck={false} autoCapitalize="off"
        autoCorrect="off" value={doc.text} onChange={event => { change(event.target.value); updatePosition(); }}
        onSelect={updatePosition} onScroll={event => setScroll(event.currentTarget.scrollTop)}
        onKeyDown={event => {
          if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
            event.preventDefault();
            document.execCommand('insertText', false, '\t');
          }
        }} />
    </div>
    {doc.error && <div className="ed-error" role="alert">{doc.error}</div>}
    <footer><strong>{doc.busy ? 'Salvando…' : dirty(doc) ? 'Alterações não salvas' : 'Sincronizado'}</strong>
      <span>Ln {position[0]} · Col {position[1]}</span><span>{lineCount} linhas</span>
      <span>UTF-8{doc.bom ? ' BOM' : ''}</span><span>{doc.eol}</span></footer>
  </section>;
}

export function FileEditor({ api }: { api: EditorApi }) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [id, select] = useState('');
  const tab = tabs.find(item => item.id === id) ?? tabs[0];
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [missing, setMissing] = useState(false);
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
    setMissing(false);
  }, [tab?.id]);

  async function save(doc: Tab) {
    if (locks.current.has(doc.id) || !dirty(doc)) return;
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
  function find() {
    const area = document.querySelector<HTMLTextAreaElement>('.ed-pane:not([hidden]) textarea');
    if (!query || !area) return;
    const from = area.value.indexOf(query, area.selectionEnd);
    const offset = from < 0 ? area.value.indexOf(query) : from;
    setMissing(offset < 0);
    if (offset < 0) return;
    area.focus();
    area.setSelectionRange(offset, offset + query.length);
    area.scrollTop = Math.max(0, (area.value.slice(0, offset).split('\n').length - 3) * 21);
    area.scrollLeft = Math.max(0, (offset - area.value.lastIndexOf('\n', offset - 1) - 6) * 8);
  }
  const showSearch = () => { setSearch(true); requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); }); };
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setSearch(false); document.querySelector<HTMLTextAreaElement>('.ed-pane:not([hidden]) textarea')?.focus(); }
      if (!tab || !(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (!['s', 'w', 'f', 'tab'].includes(key)) return;
      e.preventDefault();
      if (key === 's') void save(tab);
      if (key === 'w') void close(tab);
      if (key === 'f') showSearch();
      if (key === 'tab') select(tabs[(tabs.indexOf(tab) + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]!.id);
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });

  return <main className="ivm-editor">
    <header>
      <svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="#67dfb0" strokeWidth="1.8"><path d="M8 6l-6 6 6 6m8-12 6 6-6 6M14 3l-4 18" /></svg>
      <strong>Editor SFTP</strong>
      <button disabled={!tab || !dirty(tab) || tab.busy} onClick={() => tab && void save(tab)} title="Salvar no servidor (Ctrl+S)">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 3h13l4 4v14H3V3zm3 0v7h10V3M7 21v-7h10v7" /></svg>Salvar</button>
      <button disabled={!tab} onClick={showSearch} title="Localizar (Ctrl+F)">Localizar</button>
      <small>{tabs.length} {tabs.length === 1 ? 'arquivo' : 'arquivos'}</small>
    </header>
    <nav className="ed-tabs" role="tablist" aria-label="Arquivos abertos">
      {tabs.map(doc => <div key={doc.id} className={doc === tab ? 'active' : ''} title={locationOf(doc)}>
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
      <input ref={input} aria-label="Localizar texto" placeholder="Localizar texto" value={query} onChange={e => { setQuery(e.target.value); setMissing(false); }} />
      <button disabled={!query}>Próximo</button>{missing && <span>Nenhuma ocorrência</span>}
      <button type="button" onClick={() => setSearch(false)} aria-label="Fechar busca">×</button>
    </form>}
    {tabs.map(doc => <BufferPane key={doc.id} doc={doc} active={tab === doc} change={text => patch(doc.id, { text })} />)}
  </main>;
}
