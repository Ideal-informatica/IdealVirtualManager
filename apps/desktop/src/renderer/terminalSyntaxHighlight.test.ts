import { describe, expect, it } from 'vitest';
import { getTerminalSyntaxHighlightSpans } from './terminalSyntaxHighlight';

const highlightedParts = (line: string) => getTerminalSyntaxHighlightSpans(line).map((span) => ({
  text: line.slice(span.start, span.end),
  color: span.color,
}));

describe('realce de sintaxe do terminal SSH', () => {
  it('diferencia docker, compose e up no comando Docker Compose', () => {
    expect(highlightedParts('root@host:~# docker compose up -d')).toEqual([
      { text: 'docker', color: '#36FFFF' },
      { text: 'compose', color: '#FF80FF' },
      { text: 'up', color: '#60FF60' },
    ]);
  });

  it('diferencia a ação down e o comando de consulta ps', () => {
    expect(highlightedParts('docker compose down')).toEqual([
      { text: 'docker', color: '#36FFFF' },
      { text: 'compose', color: '#FF80FF' },
      { text: 'down', color: '#FF6060' },
    ]);
    expect(highlightedParts('docker ps -a')).toEqual([
      { text: 'docker', color: '#36FFFF' },
      { text: 'ps', color: '#FFFF80' },
    ]);
  });

  it('reconhece a sintaxe legada docker-compose', () => {
    expect(highlightedParts('docker-compose up -d')).toEqual([
      { text: 'docker-compose', color: '#36FFFF' },
      { text: 'up', color: '#60FF60' },
    ]);
  });

  it('colore os estados exibidos pelo docker ps', () => {
    const result = highlightedParts(
      'Up 8 minutes (healthy) | Exited (1) 2 minutes ago | Restarting (2) | unhealthy | Created',
    );

    expect(result).toEqual([
      { text: 'Up', color: '#60FF60' },
      { text: 'healthy', color: '#60FF60' },
      { text: 'Exited', color: '#FF6060' },
      { text: 'Restarting', color: '#FFFF36' },
      { text: 'unhealthy', color: '#FF6060' },
      { text: 'Created', color: '#FFFF36' },
    ]);
  });

  it('mantém o realce existente para endereços IP e URLs', () => {
    expect(highlightedParts('IP: 192.168.1.16 URL: https://help.ubuntu.com')).toEqual([
      { text: '192.168.1.16', color: '#FF36FF' },
      { text: 'https://help.ubuntu.com', color: '#36FFFF' },
    ]);
  });
});
