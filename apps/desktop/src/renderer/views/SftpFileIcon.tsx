import { useEffect, useState } from 'react';
import type { SftpFileIconKind } from './sftp-file-presentation';

const icons = new Map<string, Promise<string | null>>();

function useWindowsIcon(kind: SftpFileIconKind, name?: string) {
  const key = kind === 'folder' ? 'folder' : name?.toLowerCase().match(/\.[a-z0-9]{1,16}$/)?.[0];
  const [icon, setIcon] = useState<{ key: string; url: string }>();
  useEffect(() => {
    if (!key || kind === 'link' || !window.ivm?.fileIcon) return;
    let active = true;
    let pending = icons.get(key);
    if (!pending && icons.size < 512) {
      pending = window.ivm.fileIcon(key).catch(() => null);
      icons.set(key, pending);
    }
    void pending?.then(url => {
      if (active && url?.startsWith('data:image/png;base64,')) setIcon({ key, url });
    });
    return () => { active = false; };
  }, [key, kind]);
  return icon && icon.key === key && kind !== 'link' ? icon.url : null;
}

interface Props {
  name?: string;
  kind: SftpFileIconKind;
  className?: string;
  size?: number;
  title?: string;
}

function FileGlyph({ kind }: { kind: SftpFileIconKind }) {
  switch (kind) {
    case 'pdf':
      return <path d="M11 21.5c2.1-2.4 4.2-7.2 5-11.7 1.7 4.2 3.2 6.2 5.2 7.2-2.7-.2-6.4.4-9.4 2.3 2.2-2.8 6.2-4.3 10.2-4.2" strokeWidth="1.65" />;
    case 'document':
      return <><path d="M12 14.5h9M12 18h9M12 21.5h6" /><path d="M11 11.5h10" strokeWidth="2.2" /></>;
    case 'spreadsheet':
      return <><rect x="11" y="13.5" width="11" height="9.5" rx="1" /><path d="M11 17h11M14.7 13.5V23M18.4 13.5V23" /></>;
    case 'presentation':
      return <><rect x="11" y="13.5" width="11" height="7.5" rx="1" /><path d="M16.5 21v2.5M13.5 23.5h6M13.5 16.5l2 2 4-3" /></>;
    case 'archive':
      return <><path d="M11 14h11v8H11zM10 11.5h13v2.5H10zM15 11.5v4h3v-4" /><path d="M15 19h3" /></>;
    case 'image':
      return <><rect x="11" y="13.5" width="11" height="9" rx="1" /><circle cx="18.5" cy="16.5" r="1.1" fill="currentColor" stroke="none" /><path d="m12 21 3.2-3.2 2.2 2 1.7-1.5 2.9 2.7" /></>;
    case 'video':
      return <><rect x="11" y="14" width="11" height="8" rx="1.2" /><path d="m15.4 16.1 4 1.9-4 1.9z" fill="currentColor" stroke="none" /><path d="M13 14v-1.5M17 14v-1.5M21 14v-1.5" /></>;
    case 'audio':
      return <><path d="M18.5 20V12l-6 1.4v8" /><path d="m12.5 13.4 6-1.4" /><ellipse cx="11.2" cy="22" rx="2.3" ry="1.5" fill="currentColor" stroke="none" /><ellipse cx="17.2" cy="20.7" rx="2.3" ry="1.5" fill="currentColor" stroke="none" /></>;
    case 'code':
      return <><path d="m14.5 15-3 3 3 3M18.5 15l3 3-3 3M17.4 13.5l-2 9" /></>;
    case 'executable':
      return <><rect x="13" y="15" width="7" height="7" rx="1.2" /><path d="M15 12.5v2.5M18 12.5v2.5M15 22v2M18 22v2M10.5 17h2.5M10.5 20h2.5M20 17h2.5M20 20h2.5" /></>;
    case 'text':
      return <><path d="M11 14.5h11M11 18h11M11 21.5h7" /><path d="M11 11.5h7" /></>;
    case 'link':
      return <><path d="m15 19-1.6 1.6a3.1 3.1 0 0 1-4.4-4.4l3-3a3.1 3.1 0 0 1 4.4 0" /><path d="m17 13 1.6-1.6a3.1 3.1 0 0 1 4.4 4.4l-3 3a3.1 3.1 0 0 1-4.4 0" /><path d="m13.5 18.5 5-5" /></>;
    case 'file':
    default:
      return <><path d="M12 14.5h9M12 18h9M12 21.5h6" /></>;
  }
}

export function SftpFileIcon({ name, kind, className, size = 25, title }: Props) {
  const src = useWindowsIcon(kind, name);
  if (src) return <img className={className} src={src} alt={title ?? ''} draggable={false}
    width={size} height={size} style={{ objectFit: 'contain', pointerEvents: 'none' }} />;
  if (kind === 'folder') {
    return (
      <svg className={className} width={size} height={size} viewBox="0 0 32 32" fill="none"
        aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
        {title && <title>{title}</title>}
        <path d="M3.8 9a2.2 2.2 0 0 1 2.2-2.2h7l2.3 2.3h10.7A2.2 2.2 0 0 1 28.2 11v11.2a2.2 2.2 0 0 1-2.2 2.2H6a2.2 2.2 0 0 1-2.2-2.2z"
          fill="currentColor" fillOpacity=".22" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M4.2 12h23.2l-2.2 9.7H6.5z" fill="currentColor" fillOpacity=".18" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    );
  }

  return (
    <svg className={className} width={size} height={size} viewBox="0 0 32 32" fill="none"
      stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
      {title && <title>{title}</title>}
      <path d="M8 4.1h9.8L24 10v17.9H8z" fill="currentColor" fillOpacity=".11" />
      <path d="M8 4.1h9.8L24 10v17.9H8z" />
      <path d="M17.8 4.5V10H23" />
      <FileGlyph kind={kind} />
    </svg>
  );
}
