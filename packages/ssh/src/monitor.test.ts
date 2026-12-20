import { describe, expect, it } from 'vitest';
import { metrics, parseSample } from './monitor';

const first = parseSample('cpu 1000 500\nup 600\nnet eth0 1000 4000')!;
const next = parseSample('hostname Chatwoot-V4-2\ncpu 1400 600\nup 602\nnet eth0 7000 5000\nram 8192 2048\n/ 48\n/boot 15\nuser root\nsessions 2')!;

describe('Monitoramento SSH', () => {
  it('aguarda uma segunda leitura antes de informar taxas', () => {
    expect(metrics(first)).toMatchObject({ hostname: null, cpu: null, down: null, up: null, boot: null });
  });
  it('calcula CPU, memória, RX e TX pelos contadores do servidor', () => {
    expect(metrics(next, first)).toMatchObject({
      hostname: 'Chatwoot-V4-2', cpu: 75, down: 3000, up: 500, nic: 'eth0', memory: { total: 8388608, used: 6291456 },
      root: 48, boot: 15, uptime: 602, user: 'root', sessions: 2,
    });
  });
  it('desconsidera troca de interface, reinício de contadores e pausas longas', () => {
    expect(metrics({ ...next, nic: 'ens160' }, first).down).toBeNull();
    expect(metrics({ ...next, tx: 2 }, first).up).toBeNull();
    expect(metrics({ ...next, uptime: 700 }, first).cpu).toBeNull();
    expect(metrics(first, next).cpu).toBeNull();
  });
  it('tolera dados parciais e rejeita uma resposta inválida', () => {
    expect(parseSample('Permission denied')).toBeNull();
    expect(parseSample('up 10\ncpu 1 2')).toBeNull();
    expect(parseSample('up 10\ncpu 9 2\nram 20 30\n/ 101')).toMatchObject({ root: null, memory: null });
  });
});
