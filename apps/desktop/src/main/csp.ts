/** Content-Security-Policy aplicada por cabeçalho. Em dev o Vite precisa de scripts inline e WebSocket. */
export function buildCsp(dev: boolean): string {
  const script = dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'";
  // xterm.js injeta <style> dinamicamente; scripts continuam estritos (sem inline/eval).
  const style = "style-src 'self' 'unsafe-inline'";
  const connect = dev ? "connect-src 'self' ws://localhost:* http://localhost:*" : "connect-src 'none'";
  return [
    "default-src 'self'", script, style, "img-src 'self' data:",
    connect, "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; ');
}
