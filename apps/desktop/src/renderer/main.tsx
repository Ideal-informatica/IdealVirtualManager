import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { FileEditor } from './views/FileEditor';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.ivm.editor ? <FileEditor api={window.ivm.editor} /> : <App />}
  </StrictMode>,
);
