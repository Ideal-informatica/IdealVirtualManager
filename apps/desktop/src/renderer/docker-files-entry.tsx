import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DockerFilesWindow } from './views/DockerFilesWindow';
import './styles.css';
import { installWorkspaceKeyboardNavigation } from './keyboard-navigation';

installWorkspaceKeyboardNavigation();

// Entrada independente: não importa App, terminal xterm, noVNC nem editor Ace.
const root = document.getElementById('root')!;
const api = window.ivm?.dockerFiles;
createRoot(root).render(
  <StrictMode>
    {api ? <DockerFilesWindow api={api} /> : <div className="docker-files-startup" role="alert">Não foi possível inicializar o gerenciador de arquivos Docker.</div>}
  </StrictMode>,
);
