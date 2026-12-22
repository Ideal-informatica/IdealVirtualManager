// O catálogo Docker referencia conexões SSH; nunca armazena credenciais.
export const dockerServerCatalogKey = 'ivm.docker.servers.v1';

export function readDockerServerCatalog(): string[] | null {
  try {
    const raw = localStorage.getItem(dockerServerCatalogKey);
    if (raw === null) return null;
    const saved: unknown = JSON.parse(raw);
    return Array.isArray(saved) ? [...new Set(saved.filter((id): id is string => typeof id === 'string' && id.length > 0))] : [];
  } catch { return []; }
}

export function writeDockerServerCatalog(ids: string[]) {
  localStorage.setItem(dockerServerCatalogKey, JSON.stringify([...new Set(ids)]));
}
