import {
  RELATION_API_PROVIDED_BY,
  RELATION_CONSUMES_API,
  RELATION_DEPENDS_ON,
  parseEntityRef,
  stringifyEntityRef,
  type Entity,
} from '@backstage/catalog-model';
import {
  ANNOTATION_CILIUM_ALLOW,
  ANNOTATION_CILIUM_DST,
  ANNOTATION_CILIUM_METRICS_PORTS,
  ANNOTATION_CILIUM_NAMESPACES,
  ANNOTATION_CILIUM_PORTS,
  ANNOTATION_CILIUM_SELECTOR,
  ANNOTATION_KUBERNETES_LABEL_SELECTOR,
  ANNOTATION_KUBERNETES_NAMESPACE,
  ANNOTATION_TAILNET_DST,
  ANNOTATION_TAILNET_PORTS,
  DST_NONE,
  annotationList,
  formatLabelSelector,
  formatPort,
  parseLabelSelector,
  parsePeer,
  parsePort,
  type CiliumEntity,
  type Diagnostic,
  type Flow,
  type FlowReason,
  type LabelSelector,
  type Peer,
  type PeerSpec,
  type PolicySpec,
  type PortRange,
  type RuleSpec,
} from '@spechtlabs/backstage-plugin-cilium-common';

/**
 * Reads a cluster's flows out of the catalog.
 *
 * The endpoints are the Components and Resources that depend on the
 * cluster's Resource and say where their pods are
 * (backstage.io/kubernetes-namespace, -label-selector, or
 * specht-labs.de/cilium-selector). Their flows:
 *
 *   consumesApi   a Component reaches the APIs it consumes: their
 *                 providers' pods if they run on the cluster; otherwise
 *                 the API's specht-labs.de/cilium-dst (or its provider's);
 *                 otherwise, for an API on the tailnet
 *                 (specht-labs.de/tailnet-dst), the Tailscale egress
 *                 proxies (the policy's tailnetEgress).
 *   dependsOn     an endpoint reaches the Resources it depends on: their
 *                 pods, or their cilium-dst outside the cluster. A Gateway
 *                 (a Resource of spec.type gateway) runs the other way: it
 *                 reaches the endpoints that depend on it, the ones it
 *                 exposes. dependsOn between Components says nothing about
 *                 traffic and gives no flow.
 *   allow         specht-labs.de/cilium-allow on an endpoint, or on an API
 *                 its providers run: whoever it names reaches it.
 *   within        an endpoint's own pods reach each other.
 *   rule          a Cilium entity of type rule.
 *   metrics       the policy's metrics scraper (spec.metrics.scraper)
 *                 reaches every endpoint's specht-labs.de/cilium-metrics-ports.
 *
 * Ports are the destination's specht-labs.de/cilium-ports (an API's win
 * over its provider's); a flow without any is allowed on every port.
 */

export interface Endpoint {
  ref: string;
  entity: Entity;
  /** Its pods' namespaces; empty for every namespace. */
  namespaces: string[];
  selector: LabelSelector;
  excluded: boolean;
  gateway: boolean;
  /** specht-labs.de/cilium-ports; undefined if unset. */
  ports?: PortRange[];
  /** specht-labs.de/cilium-metrics-ports. */
  metricsPorts: PortRange[];
}

export interface Graph {
  cluster?: Entity;
  endpoints: Map<string, Endpoint>;
  flows: Flow[];
  /** The flows each rule entity adds. */
  ruleFlows: Map<string, string[]>;
  diagnostics: Diagnostic[];
}

export const DEFAULT_DNS = {
  namespace: 'kube-system',
  selector: 'k8s-app=kube-dns',
};

const NAMESPACE_LABEL = 'io.kubernetes.pod.namespace';

function targets(entity: Entity, type: string): string[] {
  return (entity.relations ?? [])
    .filter(r => r.type === type)
    .map(r => r.targetRef);
}

/**
 * The selector for an endpoint's pods, namespaces included: one namespace as
 * a label, several as an In expression, none for every namespace.
 */
export function podSelector(
  namespaces: string | string[] | undefined,
  selector: LabelSelector,
): LabelSelector {
  const list = (Array.isArray(namespaces) ? namespaces : [namespaces]).filter(
    (n): n is string => !!n,
  );
  const out: LabelSelector = {};
  const labels = {
    ...(list.length === 1 ? { [NAMESPACE_LABEL]: list[0] } : {}),
    ...selector.matchLabels,
  };
  if (Object.keys(labels).length) out.matchLabels = labels;
  const expressions = [
    ...(list.length > 1
      ? [{ key: NAMESPACE_LABEL, operator: 'In' as const, values: list }]
      : []),
    ...(selector.matchExpressions ?? []),
  ];
  if (expressions.length) out.matchExpressions = expressions;
  return out;
}

export function selectorText(endpoint: {
  namespaces: string[];
  selector: LabelSelector;
}) {
  const labels = formatLabelSelector(endpoint.selector);
  const { namespaces } = endpoint;
  let ns = '*';
  if (namespaces.length === 1) ns = namespaces[0];
  else if (namespaces.length > 1) ns = `{${namespaces.join(',')}}`;
  return `${ns}/${labels || '*'}`;
}

export function buildGraph(
  policy: CiliumEntity<PolicySpec>,
  rules: CiliumEntity<RuleSpec>[],
  entities: Entity[],
): Graph {
  const spec = policy.spec;
  const policyRef = stringifyEntityRef(policy);
  const byRef = new Map(entities.map(e => [stringifyEntityRef(e), e]));
  const diagnostics: Diagnostic[] = [];
  const problem = (
    severity: Diagnostic['severity'],
    entityRef: string | undefined,
    message: string,
  ) => diagnostics.push({ severity, entityRef, message });

  const clusterRef = stringifyEntityRef(
    parseEntityRef(spec.cluster, {
      defaultKind: 'Resource',
      defaultNamespace: policy.metadata.namespace,
    }),
  );
  const cluster = byRef.get(clusterRef);
  const graph: Graph = {
    cluster,
    endpoints: new Map(),
    flows: [],
    ruleFlows: new Map(),
    diagnostics,
  };
  if (!cluster) {
    problem(
      'error',
      policyRef,
      `spec.cluster: no ${clusterRef} in the catalog`,
    );
    return graph;
  }
  const excluded = new Set(spec.defaultDeny?.exclude ?? []);

  const ports = (
    entity: Entity,
    annotation = ANNOTATION_CILIUM_PORTS,
  ): PortRange[] | undefined => {
    const entries = annotationList(entity.metadata.annotations?.[annotation]);
    if (!entries.length) return undefined;
    const parsed = entries.map(parsePort);
    const bad = entries.filter((_, i) => !parsed[i]);
    if (bad.length) {
      problem(
        'error',
        stringifyEntityRef(entity),
        `${annotation}: not ports: ${bad.join(', ')}`,
      );
      return undefined;
    }
    return parsed as PortRange[];
  };

  // --- endpoints ------------------------------------------------------------
  for (const entity of entities) {
    if (entity.kind !== 'Component' && entity.kind !== 'Resource') continue;
    const ref = stringifyEntityRef(entity);
    if (ref === clusterRef) continue;
    if (!targets(entity, RELATION_DEPENDS_ON).includes(clusterRef)) continue;
    const annotations = entity.metadata.annotations ?? {};
    const listed = annotationList(annotations[ANNOTATION_CILIUM_NAMESPACES]);
    const single = annotations[ANNOTATION_KUBERNETES_NAMESPACE]?.trim();
    let namespaces: string[] = [];
    if (listed.length) namespaces = listed;
    else if (single) namespaces = [single];
    const override = annotations[ANNOTATION_CILIUM_SELECTOR]?.trim();
    const labels =
      override ?? annotations[ANNOTATION_KUBERNETES_LABEL_SELECTOR]?.trim();
    if (!namespaces.length && !labels) continue; // no pods, as far as the catalog says
    const badNamespaces = namespaces.filter(
      n => !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(n),
    );
    if (badNamespaces.length) {
      problem('error', ref, `not namespaces: ${badNamespaces.join(', ')}`);
      continue;
    }
    let selector: LabelSelector = {};
    if (labels && labels !== '*') {
      const parsed = parseLabelSelector(labels);
      if ('error' in parsed) {
        const from = override
          ? ANNOTATION_CILIUM_SELECTOR
          : ANNOTATION_KUBERNETES_LABEL_SELECTOR;
        problem('error', ref, `${from}: ${parsed.error}`);
        continue;
      }
      selector = parsed.selector;
    }
    if (!namespaces.length) {
      problem(
        'warning',
        ref,
        `no ${ANNOTATION_KUBERNETES_NAMESPACE} or ${ANNOTATION_CILIUM_NAMESPACES}: its policy selects ${labels} in every namespace`,
      );
    }
    const partly = namespaces.filter(n => excluded.has(n));
    if (partly.length && partly.length < namespaces.length) {
      problem(
        'warning',
        ref,
        `only some of its namespaces are left out of the default deny (${partly.join(
          ', ',
        )})`,
      );
    }
    graph.endpoints.set(ref, {
      ref,
      entity,
      namespaces,
      selector,
      excluded: !!namespaces.length && namespaces.every(n => excluded.has(n)),
      gateway: entity.kind === 'Resource' && entity.spec?.type === 'gateway',
      ports: ports(entity),
      metricsPorts: ports(entity, ANNOTATION_CILIUM_METRICS_PORTS) ?? [],
    });
  }

  // --- flows ----------------------------------------------------------------
  const seen = new Set<string>();
  const endpointPeer = (ref: string): Peer => ({
    kind: 'endpoint',
    value: ref,
    title: byRef.get(ref)?.metadata.title,
  });
  const reasonKey = (r: FlowReason) => JSON.stringify(r);
  const add = (
    from: Peer,
    to: Peer,
    portRanges: PortRange[] | undefined,
    reason: FlowReason,
    portsFrom?: string,
  ) => {
    if (from.kind === 'fqdn') return undefined;
    if (from.kind !== 'endpoint' && to.kind !== 'endpoint') return undefined;
    const portList = (portRanges ?? []).map(formatPort);
    const key = `${from.kind}:${from.value}>${to.kind}:${
      to.value
    }|${portList}|${reasonKey(reason)}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const flow: Flow = {
      id: `f${graph.flows.length + 1}`,
      from,
      to,
      ports: portList,
      reason,
      portsFrom,
    };
    graph.flows.push(flow);
    return flow;
  };

  /** Non-catalog peers from an annotation or rule (entity:, cidr:, fqdn:). */
  const externalPeer = (peer: PeerSpec): Peer => ({
    kind: peer.kind as Peer['kind'],
    value: peer.value,
  });

  /** Where something outside the cluster is reached: its cilium-dst. */
  const destinations = (entity: Entity): Peer[] | undefined => {
    const ref = stringifyEntityRef(entity);
    const entries = annotationList(
      entity.metadata.annotations?.[ANNOTATION_CILIUM_DST],
    );
    if (!entries.length) return undefined;
    // Not a network destination at all.
    if (entries.length === 1 && entries[0] === DST_NONE) return [];
    const out: Peer[] = [];
    for (const entry of entries) {
      const parsed = parsePeer(entry);
      if ('error' in parsed) {
        problem('error', ref, `${ANNOTATION_CILIUM_DST}: ${parsed.error}`);
      } else if (
        parsed.peer.kind === 'catalog' ||
        parsed.peer.kind === 'every'
      ) {
        problem(
          'error',
          ref,
          `${ANNOTATION_CILIUM_DST}: ${entry}: only entity:, cidr: and fqdn: say where something outside the cluster is`,
        );
      } else out.push(externalPeer(parsed.peer));
    }
    return out;
  };

  const providersOf = (apiRef: string) => {
    const api = byRef.get(apiRef);
    return api ? targets(api, RELATION_API_PROVIDED_BY) : [];
  };

  /** Ports of a flow to `endpoint`, through `api` if any. */
  const portsTo = (
    endpoint: Endpoint | undefined,
    api?: Entity,
  ): { ports?: PortRange[]; from?: string } => {
    const apiPorts = api && ports(api);
    if (apiPorts) return { ports: apiPorts, from: stringifyEntityRef(api!) };
    if (endpoint?.ports) return { ports: endpoint.ports, from: endpoint.ref };
    return {};
  };

  const tailnet = spec.tailnetEgress;
  const catalogRules = spec.catalogRules !== false;

  if (catalogRules) {
    for (const endpoint of graph.endpoints.values()) {
      const { entity, ref } = endpoint;

      // consumesApi
      for (const apiRef of targets(entity, RELATION_CONSUMES_API)) {
        const api = byRef.get(apiRef);
        if (!api) {
          problem(
            'warning',
            ref,
            `consumes ${apiRef}, which isn't in the catalog`,
          );
          continue;
        }
        const reason: FlowReason = {
          via: 'consumesApi',
          consumer: ref,
          api: apiRef,
        };
        const providers = providersOf(apiRef);
        const inCluster = providers.filter(p => graph.endpoints.has(p));
        if (inCluster.length) {
          for (const provider of inCluster) {
            if (provider === ref) continue;
            const p = portsTo(graph.endpoints.get(provider), api);
            add(
              endpointPeer(ref),
              endpointPeer(provider),
              p.ports,
              reason,
              p.from,
            );
          }
          continue;
        }
        const apiPorts = ports(api);
        const dst = destinations(api);
        if (dst) {
          for (const to of dst)
            add(endpointPeer(ref), to, apiPorts, reason, apiPorts && apiRef);
          continue;
        }
        const providerDst = providers.flatMap(p => {
          const provider = byRef.get(p);
          const d = provider && destinations(provider);
          return d ? d.map(to => ({ to, provider })) : [];
        });
        if (providerDst.length) {
          for (const { to, provider } of providerDst) {
            const pp = apiPorts ?? ports(provider!);
            const from = apiPorts
              ? apiRef
              : pp && stringifyEntityRef(provider!);
            add(endpointPeer(ref), to, pp, reason, from);
          }
          continue;
        }
        const tailnetDst = api.metadata.annotations?.[ANNOTATION_TAILNET_DST];
        if (tailnetDst && tailnet) {
          const tailnetPorts = annotationList(
            api.metadata.annotations?.[ANNOTATION_TAILNET_PORTS],
          )
            .map(parsePort)
            .filter((x): x is PortRange => !!x);
          add(
            endpointPeer(ref),
            { kind: 'tailnet', value: tailnetDst },
            tailnetPorts.length ? tailnetPorts : undefined,
            reason,
            tailnetPorts.length ? apiRef : undefined,
          );
          continue;
        }
        problem(
          'warning',
          ref,
          `consumes ${apiRef}, which doesn't run on ${clusterRef} and has no ${ANNOTATION_CILIUM_DST}${
            tailnetDst
              ? ' (it is on the tailnet, but the policy has no tailnetEgress)'
              : ''
          }: not allowed`,
        );
      }

      // dependsOn. A Gateway's own dependencies (its controller, its load
      // balancer, the network it is exposed on) are what it is made of, not
      // what it reaches.
      const dependencies = endpoint.gateway
        ? []
        : targets(entity, RELATION_DEPENDS_ON);
      for (const dependency of dependencies) {
        if (dependency === clusterRef || dependency === ref) continue;
        const target = graph.endpoints.get(dependency);
        const reason = (gateway: boolean): FlowReason => ({
          via: 'dependsOn',
          dependent: ref,
          dependency,
          gateway,
        });
        if (target) {
          if (target.gateway) {
            const p = portsTo(endpoint);
            add(
              endpointPeer(dependency),
              endpointPeer(ref),
              p.ports,
              reason(true),
              p.from,
            );
          } else if (target.entity.kind === 'Resource') {
            const p = portsTo(target);
            add(
              endpointPeer(ref),
              endpointPeer(dependency),
              p.ports,
              reason(false),
              p.from,
            );
          }
          continue;
        }
        const other = byRef.get(dependency);
        if (!other) continue;
        const dst = destinations(other);
        if (dst) {
          const pp = ports(other);
          for (const to of dst)
            add(endpointPeer(ref), to, pp, reason(false), pp && dependency);
          continue;
        }
        if (other.metadata.annotations?.[ANNOTATION_KUBERNETES_NAMESPACE]) {
          problem(
            'warning',
            ref,
            `depends on ${dependency}, which has pods (${ANNOTATION_KUBERNETES_NAMESPACE}) but doesn't depend on ${clusterRef}: no flow`,
          );
        } else if (other.kind === 'Resource' || other.kind === 'Component') {
          problem(
            'info',
            ref,
            `depends on ${dependency}, outside ${clusterRef}: if it is reached over the network, give it ${ANNOTATION_CILIUM_DST}`,
          );
        }
      }

      // allow, on the endpoint itself
      allowInto(entity, [endpoint], undefined);
    }

    // allow, on APIs the cluster's endpoints provide
    for (const api of entities.filter(e => e.kind === 'API')) {
      if (!api.metadata.annotations?.[ANNOTATION_CILIUM_ALLOW]) continue;
      const providers = providersOf(stringifyEntityRef(api))
        .map(p => graph.endpoints.get(p))
        .filter((e): e is Endpoint => !!e);
      if (providers.length) allowInto(api, providers, api);
    }
  }

  function allowInto(
    entity: Entity,
    into: Endpoint[],
    api: Entity | undefined,
  ) {
    const ref = stringifyEntityRef(entity);
    for (const entry of annotationList(
      entity.metadata.annotations?.[ANNOTATION_CILIUM_ALLOW],
    )) {
      const parsed = parsePeer(entry, {
        defaultNamespace: entity.metadata.namespace,
      });
      if ('error' in parsed) {
        problem('error', ref, `${ANNOTATION_CILIUM_ALLOW}: ${parsed.error}`);
        continue;
      }
      const sources = peersFor(
        parsed.peer,
        ref,
        ANNOTATION_CILIUM_ALLOW,
        'from',
      );
      for (const target of into) {
        const p = portsTo(target, api);
        for (const from of sources) {
          if (from.kind === 'endpoint' && from.value === target.ref) continue;
          add(
            from,
            endpointPeer(target.ref),
            p.ports,
            { via: 'allow', entity: ref },
            p.from,
          );
        }
      }
    }
  }

  /** A peer as flow ends: a catalog ref is its pods, an API its providers'. */
  function peersFor(
    peer: PeerSpec,
    at: string,
    field: string,
    side: 'from' | 'to',
  ): Peer[] {
    if (peer.kind === 'every')
      return [...graph.endpoints.keys()].map(endpointPeer);
    if (peer.kind === 'fqdn' && side === 'from') {
      problem(
        'error',
        at,
        `${field}: fqdn:${peer.value} can only be a destination`,
      );
      return [];
    }
    if (peer.kind !== 'catalog') return [externalPeer(peer)];
    const named = byRef.get(peer.value);
    if (!named) {
      problem('error', at, `${field}: no ${peer.value} in the catalog`);
      return [];
    }
    if (graph.endpoints.has(peer.value)) return [endpointPeer(peer.value)];
    if (named.kind === 'API') {
      const providers = providersOf(peer.value).filter(p =>
        graph.endpoints.has(p),
      );
      if (providers.length) return providers.map(endpointPeer);
    }
    if (side === 'to') {
      const dst = destinations(named);
      if (dst) return dst;
    }
    problem(
      'warning',
      at,
      `${field}: ${peer.value} has no pods on ${clusterRef}${
        side === 'to' ? ` and no ${ANNOTATION_CILIUM_DST}` : ''
      }`,
    );
    return [];
  }

  // metrics
  const scraperRef = spec.metrics?.scraper
    ? stringifyEntityRef(
        parseEntityRef(spec.metrics.scraper, {
          defaultKind: 'Component',
          defaultNamespace: policy.metadata.namespace,
        }),
      )
    : undefined;
  if (scraperRef && catalogRules) {
    if (!graph.endpoints.has(scraperRef)) {
      problem(
        'error',
        policyRef,
        `spec.metrics.scraper: ${scraperRef} has no pods on ${clusterRef}`,
      );
    } else {
      for (const endpoint of graph.endpoints.values()) {
        if (endpoint.ref === scraperRef || !endpoint.metricsPorts.length)
          continue;
        add(
          endpointPeer(scraperRef),
          endpointPeer(endpoint.ref),
          endpoint.metricsPorts,
          { via: 'metrics', scraper: scraperRef, entity: endpoint.ref },
          endpoint.ref,
        );
      }
    }
  }

  // within
  if (spec.allowWithin !== false) {
    for (const endpoint of graph.endpoints.values()) {
      add(endpointPeer(endpoint.ref), endpointPeer(endpoint.ref), undefined, {
        via: 'within',
        entity: endpoint.ref,
      });
    }
  }

  // rules
  for (const rule of rules) {
    const ruleRef = stringifyEntityRef(rule);
    const ns = rule.metadata.namespace;
    const resolve = (side: 'from' | 'to') =>
      rule.spec[side].flatMap(entry => {
        const parsed = parsePeer(entry, { defaultNamespace: ns });
        if ('error' in parsed) {
          problem('error', ruleRef, `spec.${side}: ${parsed.error}`);
          return [];
        }
        return peersFor(parsed.peer, ruleRef, `spec.${side}`, side);
      });
    const from = resolve('from');
    const to = resolve('to');
    const rulePorts = (rule.spec.ports ?? [])
      .map(parsePort)
      .filter((x): x is PortRange => !!x);
    const added: string[] = [];
    for (const f of from) {
      for (const t of to) {
        if (f.kind !== 'endpoint' && t.kind !== 'endpoint') {
          problem(
            'error',
            ruleRef,
            `${f.kind}:${f.value} to ${t.kind}:${t.value}: one end must be pods on ${clusterRef}`,
          );
          continue;
        }
        if (
          f.kind === 'endpoint' &&
          t.kind === 'endpoint' &&
          f.value === t.value
        )
          continue;
        const flow = add(
          f,
          t,
          rulePorts.length ? rulePorts : undefined,
          { via: 'rule', rule: ruleRef },
          rulePorts.length ? ruleRef : undefined,
        );
        if (flow) added.push(flow.id);
      }
    }
    graph.ruleFlows.set(ruleRef, added);
  }

  // Destinations on the cluster reached on every port, for want of ports.
  const open = new Map<string, number>();
  for (const flow of graph.flows) {
    if (flow.to.kind !== 'endpoint' || flow.ports.length) continue;
    if (flow.reason.via === 'within' || flow.reason.via === 'rule') continue;
    open.set(flow.to.value, (open.get(flow.to.value) ?? 0) + 1);
  }
  for (const [ref, count] of open) {
    problem(
      'warning',
      ref,
      `reached on every port by ${count} flow${
        count === 1 ? '' : 's'
      }: give it (or the APIs it provides) ${ANNOTATION_CILIUM_PORTS}`,
    );
  }

  return graph;
}

export { selectorText as endpointSelectorText };
