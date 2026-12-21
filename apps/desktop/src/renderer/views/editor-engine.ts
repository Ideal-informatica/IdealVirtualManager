import * as ace from 'ace-builds';
import 'ace-builds/src-noconflict/theme-tomorrow_night';
import 'ace-builds/src-noconflict/mode-javascript';
import 'ace-builds/src-noconflict/mode-typescript';
import 'ace-builds/src-noconflict/mode-jsx';
import 'ace-builds/src-noconflict/mode-tsx';
import 'ace-builds/src-noconflict/mode-css';
import 'ace-builds/src-noconflict/mode-html';
import 'ace-builds/src-noconflict/mode-php';
import 'ace-builds/src-noconflict/mode-json';
import 'ace-builds/src-noconflict/mode-xml';
import 'ace-builds/src-noconflict/mode-markdown';
import 'ace-builds/src-noconflict/mode-sql';
import 'ace-builds/src-noconflict/mode-sh';
import 'ace-builds/src-noconflict/mode-yaml';
import 'ace-builds/src-noconflict/mode-ini';
import 'ace-builds/src-noconflict/mode-nginx';
import 'ace-builds/src-noconflict/mode-apache_conf';
import 'ace-builds/src-noconflict/mode-dockerfile';
import 'ace-builds/src-noconflict/mode-python';
import 'ace-builds/src-noconflict/mode-powershell';
import 'ace-builds/src-noconflict/mode-java';
import 'ace-builds/src-noconflict/mode-c_cpp';
import 'ace-builds/src-noconflict/mode-csharp';
import 'ace-builds/src-noconflict/mode-ruby';
import 'ace-builds/src-noconflict/mode-lua';
import 'ace-builds/src-noconflict/mode-toml';
import 'ace-builds/src-noconflict/mode-batchfile';

const languages: Record<string, string> = {
  js:'javascript', mjs:'javascript', cjs:'javascript', ts:'typescript', jsx:'jsx', tsx:'tsx',
  html:'html', htm:'html', css:'css', php:'php', phtml:'php', json:'json', xml:'xml', svg:'xml',
  md:'markdown', sql:'sql', sh:'sh', bash:'sh', zsh:'sh', bashrc:'sh', profile:'sh', yml:'yaml',
  yaml:'yaml', ini:'ini', env:'ini', properties:'ini', conf:'ini', cfg:'ini', toml:'toml',
  htaccess:'apache_conf', py:'python', ps1:'powershell', java:'java', c:'c_cpp', cpp:'c_cpp',
  h:'c_cpp', cs:'csharp', rb:'ruby', lua:'lua', bat:'batchfile', cmd:'batchfile',
};

export function language(path: string, text: string) {
  const file = path.toLowerCase().split('/').pop() ?? '';
  if (/^dockerfile(\.|$)/.test(file)) return 'dockerfile';
  if (/^\.env(\.|$)/.test(file)) return 'ini';
  if (/^#!.*\b(bash|sh|zsh)\b/.test(text)) return 'sh';
  if (/^#!.*\bpython[\d.]*\b/.test(text)) return 'python';
  const ext = file.split('.').pop() ?? '';
  if (ext === 'conf' || !file.includes('.')) {
    if (path.includes('/nginx/') || file === 'nginx.conf') return 'nginx';
    if (/\/(apache2|httpd)\//.test(path)) return 'apache_conf';
  }
  return Object.hasOwn(languages, ext) ? languages[ext]! : 'text';
}

export function createEditor(el: HTMLElement, mode: string, text: string) {
  const editor = ace.edit(el);
  editor.session.setUseWorker(false);
  editor.setTheme('ace/theme/tomorrow_night');
  editor.session.setMode('ace/mode/' + mode);
  editor.session.setNewLineMode('unix');
  editor.setOptions({ fontSize: 14, fontFamily: 'Consolas, monospace', showPrintMargin: false,
    tabSize: 4, useSoftTabs: false, showFoldWidgets: true, highlightActiveLine: true,
    highlightSelectedWord: true, scrollPastEnd: 0.3 });
  for (const name of ['find', 'replace', 'findnext', 'findprevious', 'gotoline']) editor.commands.removeCommand(name);
  editor.setValue(text, -1);
  editor.session.getUndoManager().reset();
  return editor;
}

export function replaceAll(editor: ace.Ace.Editor, query: string, replacement: string, matchCase: boolean) {
  if (!query) return 0;
  editor.session.markUndoGroup();
  const count = editor.replaceAll(replacement, { needle: query, caseSensitive: matchCase, regExp: false,
    wholeWord: false, backwards: false, wrap: true });
  editor.session.markUndoGroup();
  return count;
}
