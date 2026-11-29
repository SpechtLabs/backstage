/**
 * Ports, as the annotations and rule entities write them: `443`, `tcp:443`,
 * `udp:53`, `tcp:8000-8100`, `*`. A bare port means every protocol (Cilium's
 * ANY); `*` means every port.
 */
export interface PortRange {
  /** TCP, UDP, SCTP, or ANY. */
  protocol: 'TCP' | 'UDP' | 'SCTP' | 'ANY';
  from: number;
  to: number;
}

const PROTOCOLS: Record<string, PortRange['protocol']> = {
  tcp: 'TCP',
  udp: 'UDP',
  sctp: 'SCTP',
  any: 'ANY',
};

export function parsePort(entry: string): PortRange | undefined {
  const match = /^(?:([a-z]+):)?(\*|\d+(?:-\d+)?)$/.exec(entry.trim());
  if (!match) return undefined;
  const protocol = match[1] ? PROTOCOLS[match[1]] : 'ANY';
  if (!protocol) return undefined;
  if (match[2] === '*') return { protocol, from: 0, to: 65535 };
  const [from, to = from] = match[2].split('-').map(Number);
  if (from < 1 || from > to || to > 65535) return undefined;
  return { protocol, from, to };
}

export function isAnyPort(range: PortRange): boolean {
  return range.from === 0 && range.to === 65535;
}

export function formatPort(range: PortRange): string {
  let ports = `${range.from}-${range.to}`;
  if (isAnyPort(range)) ports = '*';
  else if (range.from === range.to) ports = `${range.from}`;
  return range.protocol === 'ANY'
    ? ports
    : `${range.protocol.toLowerCase()}:${ports}`;
}

/** Whether `outer` allows everything `inner` does. */
export function portCovers(outer: PortRange, inner: PortRange): boolean {
  const protocol =
    outer.protocol === 'ANY' || outer.protocol === inner.protocol;
  return protocol && outer.from <= inner.from && outer.to >= inner.to;
}

/**
 * A set of ports, without entries another one covers, sorted. An empty list
 * stands for every port of every protocol, and absorbs everything; every port
 * of one protocol (`udp:*`) stays an entry of its own.
 */
export function mergePorts(sets: PortRange[][]): PortRange[] {
  if (
    sets.some(
      s => !s.length || s.some(p => isAnyPort(p) && p.protocol === 'ANY'),
    )
  )
    return [];
  const all = sets.flat();
  const kept = all.filter(
    (p, i) =>
      !all.some(
        (q, j) =>
          j !== i &&
          portCovers(q, p) &&
          // of two equal ranges keep the first
          (!portCovers(p, q) || j < i),
      ),
  );
  return kept.sort(
    (a, b) => a.from - b.from || a.protocol.localeCompare(b.protocol),
  );
}
