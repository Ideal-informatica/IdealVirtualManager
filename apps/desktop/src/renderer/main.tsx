import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

const DockerFilesWindow = lazy(async () => ({ default: (await import('./views/DockerFilesWindow')).DockerFilesWindow }));
const FileEditor = lazy(async () => ({ default: (await import('./views/FileEditor')).FileEditor }));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {window.ivm.editor ? <Suspense fallback={null}><FileEditor api={window.ivm.editor} /></Suspense> : window.ivm.dockerFiles ? <Suspense fallback={null}><DockerFilesWindow api={window.ivm.dockerFiles} /></Suspense> : <App />}
  </StrictMode>,
);
