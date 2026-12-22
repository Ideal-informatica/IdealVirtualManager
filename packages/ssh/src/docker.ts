import { ValidationError } from '@ivm/core';

const cli = 'docker --host unix:///var/run/docker.sock ';
const fields = (names: string[]) => " --format '[" + names.map(n => '{{json ' + n + '}}').join(',') + "]'";
const queries = {
  containers: 'container ls -a --no-trunc' + fields(['.ID', '.Names', '.Image', '.State', '.Status', '.Ports',
    '(.Label "com.docker.compose.project")', '(.Label "com.docker.swarm.service.name")', '.Networks']),
  stacks: 'stack ls' + fields(['.Name', '.Services']),
  images: 'image ls --no-trunc' + fields(['.Repository', '.Tag', '.ID', '.Size', '.CreatedSince']),
  volumes: 'volume ls' + fields(['.Name', '.Driver', '.Scope']),
  networks: 'network ls --no-trunc' + fields(['.Name', '.Driver', '.Scope', '.ID']),
};

export function dockerCommand(action: unknown, id?: unknown, replicas?: unknown) {
  if (typeof action !== 'string') throw new ValidationError('Operação Docker inválida.');
  if (action === 'machineServices' || action === 'services' || action === 'stackServices') {
    // Só managers podem listar serviços; hosts comuns e workers retornam lista vazia.
    // service ls não aceita --no-trunc. Resolva o ID completo por inspect, preservando
    // a contagem de réplicas e os demais campos da listagem.
    const format = "'{{.ID}} " + ['.Name','.Image','.Mode','.Replicas','.Ports'].map(n => '{{json ' + n + '}}').join(',') + "]'";
    if (action === 'stackServices' && (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(id))) throw new ValidationError('Nome de stack inválido.');
    const filter = action === 'stackServices' ? ' --filter label=com.docker.stack.namespace=' + id : '';
    const list = `rows=$(${cli}service ls${filter} --format ${format}) || exit 1; ` +
      `printf '%s\n' "$rows" | while IFS=' ' read -r short rest; do [ -n "$short" ] || continue; ` +
      `full=$(${cli}service inspect --format '{{.ID}}' -- "$short") || exit 1; ` +
      `printf '["%s",%s\n' "$full" "$rest"; done`;
    if (action !== 'machineServices') return list;
    return `manager=$(${cli}info --format '{{.Swarm.ControlAvailable}}') || exit 1; if [ "$manager" = true ]; then ` +
      list + `; fi`;
  }
  if (Object.hasOwn(queries, action)) return cli + queries[action as keyof typeof queries];
  const resources = {
    inspectContainer: ['container inspect', /^[a-f0-9]{64}$/],
    inspectService: ['service inspect', /^[a-z0-9]{12}([a-z0-9]{13})?$/],
    inspectImage: ['image inspect', /^sha256:[a-f0-9]{64}$/],
    inspectVolume: ['volume inspect', /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/],
    inspectNetwork: ['network inspect', /^(?:[a-f0-9]{64}|[a-z0-9]{25})$/],
    removeImage: ['image rm --no-prune', /^sha256:[a-f0-9]{64}$/],
    removeVolume: ['volume rm', /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/],
    removeNetwork: ['network rm', /^(?:[a-f0-9]{64}|[a-z0-9]{25})$/],
  } as const;
  if (Object.hasOwn(resources, action)) {
    const [command, pattern] = resources[action as keyof typeof resources];
    if (typeof id !== 'string' || !pattern.test(id)) throw new ValidationError('Identificador Docker inválido.');
    return cli + command + ' -- ' + id;
  }
  if (action === 'scale' || action === 'serviceLogs') {
    if (typeof id !== 'string' || !/^[a-z0-9]{12}([a-z0-9]{13})?$/.test(id)) throw new ValidationError('ID de serviço inválido.');
    if (action === 'serviceLogs') return cli + 'service logs --tail 150 --timestamps ' + id + ' 2>&1';
    if (typeof replicas !== 'number' || !Number.isInteger(replicas) || replicas < 0 || replicas > 1000)
      throw new ValidationError('Informe entre 0 e 1000 réplicas.');
    return cli + 'service update --detach=true --replicas ' + replicas + ' ' + id;
  }
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new ValidationError('ID de container inválido.');
  if (action === 'logs') return cli + 'container logs --tail 150 --timestamps ' + id + ' 2>&1';
  if (action !== 'start' && action !== 'stop' && action !== 'restart') throw new ValidationError('Operação Docker inválida.');
  const check = cli + 'container inspect --format \'{{with .Config.Labels}}{{index . "com.docker.swarm.service.name"}}{{end}}\' ' + id;
  return 'service=$(' + check + ') || exit 1; if [ -n "$service" ]; then exit 42; fi; ' + cli + 'container ' + action + ' ' + id;
}

export function dockerRows(output: string): string[][] {
  if (!output.trim()) return [];
  return output.trim().split('\n').map(line => {
    let row: unknown;
    try { row = JSON.parse(line); } catch { throw new ValidationError('Resposta inválida do Docker.'); }
    if (!Array.isArray(row) || !row.every(value => typeof value === 'string' || typeof value === 'number' || value === null))
      throw new ValidationError('Formato Docker desconhecido.');
    return row.map(value => String(value ?? ''));
  });
}
