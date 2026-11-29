import { mergePorts, parsePort, formatPort } from './ports';
import { formatLabelSelector, parseLabelSelector } from './selector';
import { parsePeer } from './peers';
import { validateCiliumSpec } from './model';

describe('ports', () => {
  it('parses what annotations write', () => {
    expect(parsePort('tcp:443')).toEqual({
      protocol: 'TCP',
      from: 443,
      to: 443,
    });
    expect(parsePort('53')).toEqual({ protocol: 'ANY', from: 53, to: 53 });
    expect(parsePort('udp:1000-2000')).toEqual({
      protocol: 'UDP',
      from: 1000,
      to: 2000,
    });
    expect(parsePort('*')).toEqual({ protocol: 'ANY', from: 0, to: 65535 });
    expect(parsePort('icmp:8')).toBeUndefined();
    expect(parsePort('tcp:0')).toBeUndefined();
    expect(parsePort('tcp:70000')).toBeUndefined();
    expect(formatPort(parsePort('udp:1000-2000')!)).toBe('udp:1000-2000');
  });

  it('merges ports, every port absorbing the rest', () => {
    const p = (...e: string[]) => e.map(x => parsePort(x)!);
    expect(
      mergePorts([p('tcp:443', '8080'), p('tcp:8080', 'tcp:443')]).map(
        formatPort,
      ),
    ).toEqual(['tcp:443', '8080']);
    expect(mergePorts([p('tcp:443'), []])).toEqual([]);
    expect(mergePorts([p('tcp:443'), p('*')])).toEqual([]);
    expect(
      mergePorts([p('udp:*'), p('udp:53', 'tcp:443')]).map(formatPort),
    ).toEqual(['udp:*', 'tcp:443']);
  });
});

describe('label selectors', () => {
  it('reads every requirement form', () => {
    const parsed = parseLabelSelector(
      'app=x, tier!=db,env in (a, b),!legacy,ready,zone notin (c)',
    );
    expect(parsed).toEqual({
      selector: {
        matchLabels: { app: 'x' },
        matchExpressions: [
          { key: 'tier', operator: 'NotIn', values: ['db'] },
          { key: 'env', operator: 'In', values: ['a', 'b'] },
          { key: 'legacy', operator: 'DoesNotExist' },
          { key: 'ready', operator: 'Exists' },
          { key: 'zone', operator: 'NotIn', values: ['c'] },
        ],
      },
    });
    expect(formatLabelSelector((parsed as any).selector)).toBe(
      'app=x,tier!=db,env in (a,b),!legacy,ready,zone!=c',
    );
  });

  it('refuses what is not a selector', () => {
    expect(parseLabelSelector('a=1,a=2')).toEqual({
      error: "a can't equal two values",
    });
    expect(parseLabelSelector('a b')).toHaveProperty('error');
  });
});

describe('peers', () => {
  it('reads entities, CIDRs, names and catalog refs', () => {
    expect(parsePeer('entity:kube-apiserver')).toEqual({
      peer: { kind: 'entity', value: 'kube-apiserver' },
    });
    expect(parsePeer('cidr:10.0.0.0/8')).toEqual({
      peer: { kind: 'cidr', value: '10.0.0.0/8' },
    });
    expect(parsePeer('fqdn:*.Grafana.net')).toEqual({
      peer: { kind: 'fqdn', value: '*.grafana.net' },
    });
    expect(parsePeer('component:loki')).toEqual({
      peer: { kind: 'catalog', value: 'component:default/loki' },
    });
    expect(parsePeer('*')).toEqual({ peer: { kind: 'every', value: '*' } });
    expect(parsePeer('entity:internet')).toHaveProperty('error');
    expect(parsePeer('cidr:10.0.0.0')).toHaveProperty('error');
    expect(parsePeer('loki')).toHaveProperty('error');
  });
});

describe('validateCiliumSpec', () => {
  it('checks a policy', () => {
    expect(
      validateCiliumSpec({
        type: 'policy',
        owner: 'group:a',
        cluster: 'resource:k8s',
      }),
    ).toEqual([]);
    expect(
      validateCiliumSpec({
        type: 'policy',
        owner: 'group:a',
        defaultDeny: { exclude: ['Kube System'] },
        tailnetEgress: { namespace: 'tailscale', selector: 'a b' },
        publish: { repo: 'nope', flow: 'merge' },
      }),
    ).toEqual([
      'spec.cluster is required',
      'spec.defaultDeny.exclude must be a list of namespaces',
      'spec.tailnetEgress.selector: not a label requirement: a b',
      'spec.publish.repo must be owner/name',
      'spec.publish.path is required',
      'spec.publish.flow must be pullRequest or push, not merge',
    ]);
  });

  it('checks a rule', () => {
    expect(
      validateCiliumSpec({
        type: 'rule',
        target: 'cilium:k8s',
        owner: 'group:a',
        from: ['fqdn:example.com'],
        to: ['component:x', 'entity:world'],
        ports: ['tcp:443', 'http'],
      }),
    ).toEqual([
      'spec.from: fqdn:example.com: a DNS name can only be a destination',
      'spec.ports: not ports: http',
    ]);
  });
});
