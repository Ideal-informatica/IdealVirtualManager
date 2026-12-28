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
} as const;
export type VmIconName=keyof typeof paths;
export function VmIconButton({icon,label,onClick,disabled,danger=false}:{icon:VmIconName;label:string;onClick:()=>void;disabled?:boolean;danger?:boolean}){
  return <button type="button" className={'vm-icon-button'+(danger?' danger':'')} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[icon]}/></svg>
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
