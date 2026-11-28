import { parseEntityRef, stringifyEntityRef } from '@backstage/catalog-model';

/**
 * Who or what is on the other end of a flow, as annotations and rule
 * entities write it:
 *
 *   entity:<name>       a Cilium entity: world, cluster, host, remote-node,
 *                       kube-apiserver, ingress, health, all
 *   cidr:<cidr>         addresses: 10.0.0.0/8, 2001:db8::/32
 *   fqdn:<name>         a DNS name (egress only): api.github.com,
 *                       *.grafana.net
 *   <kind>:<name>       a catalog entity: its pods (Component, Resource),
 *                       or its providers' pods (API)
 *   *                   every endpoint of the policy (rule entities only)
 */
export const CILIUM_ENTITIES = [
  'all',
  'world',
  'world-ipv4',
  'world-ipv6',
  'cluster',
  'host',
  'remote-node',
  'kube-apiserver',
  'ingress',
  'health',
  'init',
  'unmanaged',
] as const;

export type PeerSpec =
  | { kind: 'entity'; value: string }
  | { kind: 'cidr'; value: string }
  | { kind: 'fqdn'; value: string }
  | { kind: 'catalog'; value: string }
  | { kind: 'every'; value: '*' };

const CIDR4 = /^(\d{1,3}\.){3}\d{1,3}\/(\d|[12]\d|3[0-2])$/;
const CIDR6 = /^[0-9a-fA-F:]+\/(\d|[1-9]\d|1[01]\d|12[0-8])$/;
const FQDN = /^(\*\.)?([a-zA-Z0-9]([-a-zA-Z0-9]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;

/** The peer, or what is wrong with it. */
export function parsePeer(
  text: string,
  { defaultNamespace = 'default' }: { defaultNamespace?: string } = {},
): { peer: PeerSpec } | { error: string } {
  const value = text.trim();
  if (value === '*') return { peer: { kind: 'every', value: '*' } };
  const [prefix, ...rest] = value.split(':');
  const body = rest.join(':');
  switch (prefix) {
    case 'entity':
      return (CILIUM_ENTITIES as readonly string[]).includes(body)
        ? { peer: { kind: 'entity', value: body } }
        : {
            error: `${value}: not a Cilium entity (${CILIUM_ENTITIES.join(
              ', ',
            )})`,
          };
    case 'cidr':
      return CIDR4.test(body) || CIDR6.test(body)
        ? { peer: { kind: 'cidr', value: body } }
        : { error: `${value}: not a CIDR` };
    case 'fqdn':
      return FQDN.test(body) || body === '*'
        ? { peer: { kind: 'fqdn', value: body.toLowerCase() } }
        : { error: `${value}: not a DNS name or *.pattern` };
    default:
      if (!body) {
        return {
          error: `${value}: needs entity:, cidr:, fqdn: or a catalog ref (component:name)`,
        };
      }
      try {
        const ref = parseEntityRef(value, { defaultNamespace });
        return { peer: { kind: 'catalog', value: stringifyEntityRef(ref) } };
      } catch {
        return { error: `${value}: not an entity ref` };
      }
  }
}
