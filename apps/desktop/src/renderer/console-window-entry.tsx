import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ConsoleWindowContext } from '@ivm/shared';
import { ConsoleView } from './views/ConsoleView';
import { errorMessage, unwrap } from './api';
import './styles.css';

function ConsoleWindow(){
  const [context,setContext]=useState<ConsoleWindowContext>();
  const [error,setError]=useState<string|null>(null);
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let active=true;
    const get=window.ivm.getConsoleWindowContext;
    if(!get){setError('Janela de console indisponível.');return;}
    void unwrap(get()).then(c=>{if(active)setContext(c);}).catch(e=>{if(active)setError(errorMessage(e));});
    return()=>{active=false;};
  },[]);
  return <main className="console-native-window">
    {error&&<p role="alert" className="error-text">{error}</p>}
    {notice&&<p role="status" className="muted">{notice}</p>}
    {context?<ConsoleView {...context} canEdit={false} onClipboardEnabled={()=>undefined} onNotice={setNotice} onError={setError}/>:!error&&<p role="status">Abrindo console…</p>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<ConsoleWindow/>);
