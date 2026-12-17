/** Aceita IPC somente de páginas do próprio aplicativo (arquivo local empacotado ou o servidor de dev). */
export function isTrustedSender(url: string | undefined, devServerUrl?: string): boolean {
  if (!url) return false;
  if (url.startsWith('file://')) return true;
  if (!devServerUrl) return false;
  try {
    return new URL(url).origin === new URL(devServerUrl).origin;
  } catch {
    return false;
  }
}
