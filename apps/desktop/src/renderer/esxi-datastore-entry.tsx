import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { EsxiDatastoreWindowContext } from '@ivm/shared';
import { DatastoreView } from './views/DatastoreView';
import { errorMessage, unwrap } from './api';
import { installWorkspaceKeyboardNavigation } from './keyboard-navigation';
import './styles.css';

installWorkspaceKeyboardNavigation();
function DatastoreWindow(){
  const [context,setContext]=useState<EsxiDatastoreWindowContext>();
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    const get=window.ivm?.getEsxiDatastoreWindowContext;
    if(!get){setError('Não foi possível inicializar o explorador.');return;}
    void unwrap(get()).then(value=>{
      if(active){setContext(value);document.title=value.datastore.name+' · '+value.connection.name+' — Ideal Virtual Manager';}
    }).catch(e=>{if(active)setError(errorMessage(e));});
    return()=>{active=false;};
  },[]);
  if(error)return <p className="ds-window-startup" role="alert">{error}</p>;
  if(!context)return <p className="ds-window-startup" role="status">Abrindo datastore…</p>;
  return <main className="ds-native-window"><DatastoreView context={context}/></main>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><DatastoreWindow/></StrictMode>);
