import type { VmDTO } from '@ivm/shared';
import { POWER_LABELS } from './labels';

const paths={
  play:'M8 5v14l11-7z',
  power:'M12 2v10 M6 5a9 9 0 1 0 12 0',
  restart:'M20 7v5h-5 M20 12a8 8 0 1 0-2.3 5.7',
  pause:'M9 5v14 M15 5v14',
  stop:'M6 6h12v12H6z',
  snapshot:'M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  terminal:'M3 5h18v14H3z M7 9l3 3-3 3 M13 15h4',
  edit:'M4 16l-1 5 5-1L20 8l-4-4z M14 6l4 4',
  settings:'M4 6h16 M4 12h16 M4 18h16 M9 3v6 M15 9v6 M8 15v6',
  console:'M3 4h18v13H3z M8 21h8 M12 17v4 M9 8l3 3-3 3 M15 14h2',
  unregister:'M3 5h18v14H3z M7 12h10',
  trash:'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
  connect:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  disconnect:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-5-8 M9 19l-1 1a5 5 0 0 1-7-7l3-3a5 5 0 0 1 4-1 M3 3l18 18',
  checkCircle:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M8 12l3 3 5-6',
  clock:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
  warning:'M12 3 2 20h20z M12 9v4 M12 16h.01',
  lock:'M6 10h12v11H6z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  keyboard:'M3 5h18v14H3z M7 9h.01 M12 9h.01 M17 9h.01 M7 12h.01 M12 12h.01 M17 12h.01 M8 15h8',
  clipboard:'M9 5H5v16h14V5h-4 M9 3h6v5H9z M8 13h8 M8 17h6',
  fit:'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5 M7 8h10v8H7z',
  fullscreen:'M8 3H3v5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5',
  exitFullscreen:'M3 8h5V3 M21 8h-5V3 M16 21v-5h5 M8 21v-5H3',
  detach:'M13 3h8v8 M21 3l-9 9 M10 5H3v16h16v-7',
  close:'M6 6l12 12 M18 6 6 18',
  palette:'M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5H13a1.5 1.5 0 0 1 0-3h4a4 4 0 0 0 4-4 6 6 0 0 0-6-6z M7 10h.1 M10 7h.1 M15 7h.1 M7 15h.1',
  clipboardLink:'M9 5H5v16h14v-5 M9 3h6v5H9z M12 13l3-3a3 3 0 0 1 4 4l-3 3 M13 16l-3 3 M11 17l-1 1',
  clipboardCopy:'M9 5H5v16h14v-7 M9 3h6v5H9z M20 11h-8 M15 8l-3 3 3 3',
  clipboardSync:'M9 5H5v16h14v-7 M9 3h6v5H9z M14 11h8 M19 8l3 3-3 3',
} as const;
export type VmIconName=keyof typeof paths;
export function VmIcon({icon,size=17}:{icon:VmIconName;size?:number}){
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={paths[icon]}/></svg>;
}
export function VmIconButton({icon,label,onClick,disabled,danger=false,pressed}:{icon:VmIconName;label:string;onClick:()=>void;disabled?:boolean;danger?:boolean;pressed?:boolean}){
  return <button type="button" className={'vm-icon-button'+(danger?' danger':'')} aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
    <VmIcon icon={icon}/>
  </button>;
}
export function VmStateIcon({state}:{state:VmDTO['powerState']}){
  return <span className={'vm-state-icon vm-state-'+state} role="img" aria-label={POWER_LABELS[state]} title={POWER_LABELS[state]}>
    <svg viewBox="0 0 24 24" width="19" height="19" stroke="currentColor" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 4h18v13H3z M8 21h8 M12 17v4"/>{state==='on'?<path d="M9 7l6 3.5L9 14z" fill="currentColor" stroke="none"/>:state==='suspended'?<path d="M10 7v7 M14 7v7"/>:state==='off'?<path d="M9 8h6v6H9z" fill="currentColor" stroke="none"/>:<path d="M12 7v3 M12 13h.01"/>}</svg>
  </span>;
}

export function vmSize(bytes:number|null|undefined){
  if(bytes==null||!Number.isFinite(bytes)||bytes<0)return '—';
  const units=['B','KiB','MiB','GiB','TiB','PiB'];
  const i=bytes===0?0:Math.min(units.length-1,Math.max(0,Math.floor(Math.log(bytes)/Math.log(1024))));
  return new Intl.NumberFormat('pt-BR',{maximumFractionDigits:2}).format(bytes/1024**i)+' '+units[i];
}
