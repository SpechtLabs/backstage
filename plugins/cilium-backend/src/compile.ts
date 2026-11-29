import {
  parseEntityRef,
  stringifyEntityRef,
  type Entity,
} from '@backstage/catalog-model';
import {
  CILIUM_KIND,
  isCiliumOfType,
  formatPort,
  isAnyPort,
  mergePorts,
  parseLabelSelector,
  parsePort,
  type CiliumEntity,
  type CompiledOverview,
  type Diagnostic,
  type DocumentView,
  type EndpointView,
  type Flow,
  type LabelSelector,
  type Lines,
  type Peer,
  type PolicySpec,
  type PolicyView,
  type PortRange,
  type RuleSpec,
  type RuleView,
} from '@spechtlabs/backstage-plugin-cilium-common';
import yaml from 'yaml';
import {
  DEFAULT_DNS,
  buildGraph,
  podSelector,
  selectorText,
  type Endpoint,
  type Graph,
} from './graph';

/** On every rendered policy. */
export const MANAGED_BY_LABEL = { 'app.kubernetes.io/managed-by': 'backstage' };
/** The catalog entity a rendered policy is for. */
export const ANNOTATION_SOURCE = 'specht-labs.de/cilium-source';
/** The Cilium policy entity it was rendered from. */
export const ANNOTATION_POLICY = 'specht-labs.de/cilium-policy';

const NAMESPACE_LABEL = 'io.kubernetes.pod.namespace';
const API_VERSION = 'cilium.io/v2';
const CCNP = 'CiliumClusterwideNetworkPolicy';

/** component:default/loki -> component:loki */
export function shortRef(ref: string): string {
  const { kind, namespace, name } = parseEntityRef(ref);
  const k = kind.toLocaleLowerCase('en-US');
  return namespace === 'default' ? `${k}:${name}` : `${k}:${namespace}/${name}`;
}

/** The CiliumClusterwideNetworkPolicy of an endpoint: allow-component-loki. */
export function policyName(ref: string): string {
  const { kind, namespace, name } = parseEntityRef(ref);
  const parts = [kind, ...(namespace === 'default' ? [] : [namespace]), name];
  return `allow-${parts.join('-')}`
    .toLocaleLowerCase('en-US')
    .replace(/[^a-z0-9.-]+/g, '-')
    .slice(0, 253);
}

export function describeFlow(flow: Flow): string {
  const r = flow.reason;
  switch (r.via) {
    case 'consumesApi':
      return `${shortRef(r.consumer)} consumes ${shortRef(r.api)}`;
    case 'dependsOn':
      return r.gateway
        ? `${shortRef(r.dependent)} is exposed through ${shortRef(
            r.dependency,
          )}`
        : `${shortRef(r.dependent)} depends on ${shortRef(r.dependency)}`;
    case 'allow':
      return `allowed by ${shortRef(r.entity)} (specht-labs.de/cilium-allow)`;
    case 'within':
      return 'between its own pods';
    case 'rule':
      return `rule ${shortRef(r.rule)}`;
    case 'metrics':
      return `${shortRef(
        r.scraper,
      )} scrapes its metrics (specht-labs.de/cilium-metrics-ports)`;
    default:
      return '';
  }
}

export function describePeer(peer: Peer): string {
  switch (peer.kind) {
    case 'endpoint':
      return shortRef(peer.value);
    case 'tailnet':
      return `tailnet ${peer.value}`;
    default:
      return `${peer.kind}:${peer.value}`;
  }
}

type Json = any;

function toPorts(ranges: PortRange[]): Json[] {
  return [
    {
      // Port 0 is every port of the protocol (udp:*).
      ports: ranges.map(r =>
        isAnyPort(r)
          ? { port: '0', protocol: r.protocol }
          : {
              port: String(r.from),
              ...(r.to !== r.from ? { endPort: r.to } : {}),
              protocol: r.protocol,
            },
      ),
    },
  ];
}

/** An endpoint's namespace, if it has exactly one. */
const onlyNamespace = (endpoint: Endpoint) =>
  endpoint.namespaces.length === 1 ? endpoint.namespaces[0] : undefined;

function tailnetSelector(
  spec: PolicySpec,
  consumer: Endpoint,
): LabelSelector | undefined {
  const egress = spec.tailnetEgress;
  if (!egress) return undefined;
  const parsed = egress.selector
    ? parseLabelSelector(egress.selector)
    : undefined;
  const base = parsed && 'selector' in parsed ? parsed.selector : {};
  const labels = { ...base.matchLabels };
  const namespace = onlyNamespace(consumer);
  if (egress.consumerNamespaceLabel && namespace) {
    labels[egress.consumerNamespaceLabel] = namespace;
  }
  return podSelector(egress.namespace, {
    matchLabels: labels,
    matchExpressions: base.matchExpressions,
  });
}

interface Group {
  peer: Peer;
  flows: Flow[];
  ports: PortRange[];
}

/**
 * One rule per peer, its flows' ports merged. Without an L7 proxy a DNS name
 * can't be matched: it is the world, on the same ports.
 */
function groupByPeer(
  flows: Flow[],
  side: 'from' | 'to',
  l7Proxy = true,
): Group[] {
  const groups = new Map<string, Group>();
  for (const flow of flows) {
    const peer: Peer =
      !l7Proxy && flow[side].kind === 'fqdn'
        ? { kind: 'entity', value: 'world' }
        : flow[side];
    const key = `${peer.kind}:${peer.value}`;
    const group = groups.get(key) ?? { peer, flows: [], ports: [] };
    group.flows.push(flow);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    group.ports = mergePorts(
      group.flows.map(f =>
        f.ports.map(parsePort).filter((p): p is PortRange => !!p),
      ),
    );
  }
  return [...groups.values()];
}

function renderRule(
  group: Group,
  direction: 'ingress' | 'egress',
  self: Endpoint,
  graph: Graph,
  spec: PolicySpec,
): Json | undefined {
  const { peer } = group;
  const out: Json = {};
  const ingress = direction === 'ingress';
  switch (peer.kind) {
    case 'endpoint': {
      const other = graph.endpoints.get(peer.value)!;
      out[ingress ? 'fromEndpoints' : 'toEndpoints'] = [
        podSelector(other.namespaces, other.selector),
      ];
      break;
    }
    case 'entity':
      out[ingress ? 'fromEntities' : 'toEntities'] = [peer.value];
      break;
    case 'cidr':
      out[ingress ? 'fromCIDR' : 'toCIDR'] = [peer.value];
      break;
    case 'fqdn':
      if (ingress) return undefined;
      out.toFQDNs = [
        peer.value.includes('*')
          ? { matchPattern: peer.value }
          : { matchName: peer.value },
      ];
      break;
    case 'tailnet': {
      if (ingress) return undefined;
      const selector = tailnetSelector(spec, self);
      if (!selector) return undefined;
      out.toEndpoints = [selector];
      break;
    }
    default:
      return undefined;
  }
  if (group.ports.length) out.toPorts = toPorts(group.ports);
  return out;
}

function comment(group: Group, direction: 'ingress' | 'egress'): string {
  const peer = describePeer(group.peer);
  const head =
    group.peer.kind === 'endpoint' &&
    group.flows.every(f => f.reason.via === 'within')
      ? 'its own pods'
      : `${direction === 'ingress' ? 'from' : 'to'} ${peer}`;
  const reasons = [
    ...new Set(
      group.flows.map(f =>
        f.to.kind === 'fqdn' && group.peer.kind === 'entity'
          ? `${describeFlow(f)} (${
              f.to.value
            }: no L7 proxy on this cluster, so the world)`
          : describeFlow(f),
      ),
    ),
  ];
  const lines = [head];
  if (!(reasons.length === 1 && reasons[0] === 'between its own pods')) {
    lines.push(...reasons.map(r => `  ${r}`));
  }
  if (!group.ports.length && !group.flows.every(f => f.reason.via === 'within'))
    lines.push('  every port: no specht-labs.de/cilium-ports');
  return lines.map(l => ` ${l}`).join('\n');
}

/** A YAML document, comments on the rules. */
function renderDocument(
  body: Json,
  comments: { ingress: string[]; egress: string[] },
  header?: string,
): string {
  const doc = new yaml.Document(body, { aliasDuplicateObjects: false });
  for (const direction of ['ingress', 'egress'] as const) {
    comments[direction].forEach((text, i) => {
      const node = doc.getIn(['spec', direction, i], true) as
        | yaml.Node
        | undefined;
      if (node && text) node.commentBefore = text;
    });
  }
  if (header) doc.commentBefore = header;
  return doc.toString({ lineWidth: 0 });
}

function baseline(policy: CiliumEntity<PolicySpec>, cluster: string): Json {
  const spec = policy.spec;
  const l7Proxy = spec.l7Proxy !== false;
  const exclude = spec.defaultDeny?.exclude ?? [];
  const dns = spec.dns ?? DEFAULT_DNS;
  const parsed = dns.selector ? parseLabelSelector(dns.selector) : undefined;
  const dnsSelector = parsed && 'selector' in parsed ? parsed.selector : {};
  return {
    apiVersion: API_VERSION,
    kind: CCNP,
    metadata: {
      name: 'default-deny',
      labels: MANAGED_BY_LABEL,
      annotations: { [ANNOTATION_POLICY]: stringifyEntityRef(policy) },
    },
    spec: {
      description: `Default deny on ${shortRef(cluster)}${
        exclude.length ? `, outside ${exclude.join(', ')}` : ''
      }: nothing reaches a pod, and a pod reaches nothing but the cluster DNS, unless a policy below allows it.`,
      endpointSelector: exclude.length
        ? {
            matchExpressions: [
              { key: NAMESPACE_LABEL, operator: 'NotIn', values: exclude },
            ],
          }
        : {},
      enableDefaultDeny: { ingress: true, egress: true },
      ingress: [{}],
      egress: [
        {
          toEndpoints: [podSelector(dns.namespace, dnsSelector)],
          toPorts: [
            {
              ports: [
                { port: '53', protocol: 'UDP' },
                { port: '53', protocol: 'TCP' },
              ],
              // Through Cilium's DNS proxy, which is how toFQDNs learns
              // the addresses behind a name (if there is one).
              ...(l7Proxy ? { rules: { dns: [{ matchPattern: '*' }] } } : {}),
            },
          ],
        },
      ],
    },
  };
}

const lineCount = (text: string) => text.split('\n').length - 1;

function dedupe(diagnostics: Diagnostic[]): Diagnostic[] {
  const order = { error: 0, warning: 1, info: 2 };
  const seen = new Set<string>();
  return diagnostics
    .filter(d => {
      const key = `${d.severity}|${d.entityRef}|${d.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        order[a.severity] - order[b.severity] ||
        (a.entityRef ?? '').localeCompare(b.entityRef ?? ''),
    );
}

export function compilePolicy(
  policy: CiliumEntity<PolicySpec>,
  rules: CiliumEntity<RuleSpec>[],
  entities: Entity[],
): PolicyView {
  const policyRef = stringifyEntityRef(policy);
  const spec = policy.spec;
  const graph = buildGraph(policy, rules, entities);
  const clusterRef = graph.cluster
    ? stringifyEntityRef(graph.cluster)
    : spec.cluster;
  const byId = new Map(graph.flows.map(f => [f.id, f]));

  const header = [
    ` Network policies for ${shortRef(clusterRef)}, rendered by Backstage from`,
    ` ${shortRef(
      policyRef,
    )} and the catalog's relations. Change the catalog, not`,
    ' this file: each rule says which catalog fact it comes from.',
  ].join('\n');

  const chunks: string[] = [];
  const documents: DocumentView[] = [];
  let line = 1;
  const push = (text: string, name: string, entityRef?: string) => {
    const start = line;
    if (chunks.length) {
      chunks.push('---\n');
      line += 1;
    }
    chunks.push(text);
    line += lineCount(text);
    documents.push({
      name,
      entityRef,
      lines: [chunks.length > 1 ? start + 1 : start, line - 1] as Lines,
    });
  };

  const endpoints: EndpointView[] = [];
  if (graph.cluster) {
    push(
      renderDocument(
        baseline(policy, clusterRef),
        { ingress: [], egress: [] },
        header,
      ),
      'default-deny',
      policyRef,
    );
    const sorted = [...graph.endpoints.values()].sort((a, b) =>
      policyName(a.ref).localeCompare(policyName(b.ref)),
    );
    for (const endpoint of sorted) {
      const ingressFlows = graph.flows.filter(
        f => f.to.kind === 'endpoint' && f.to.value === endpoint.ref,
      );
      const egressFlows = graph.flows.filter(
        f => f.from.kind === 'endpoint' && f.from.value === endpoint.ref,
      );
      const view: EndpointView = {
        entityRef: endpoint.ref,
        title: endpoint.entity.metadata.title,
        kind: endpoint.entity.kind,
        namespace: onlyNamespace(endpoint),
        namespaces: endpoint.namespaces,
        selector: endpoint.selector,
        selectorText: selectorText(endpoint),
        excluded: endpoint.excluded,
        metricsPorts: endpoint.metricsPorts.map(formatPort),
        ingress: ingressFlows.map(f => f.id),
        egress: egressFlows.map(f => f.id),
      };
      endpoints.push(view);
      if (!ingressFlows.length && !egressFlows.length) continue;

      const comments = { ingress: [] as string[], egress: [] as string[] };
      const body: Json = {
        apiVersion: API_VERSION,
        kind: CCNP,
        metadata: {
          name: policyName(endpoint.ref),
          labels: MANAGED_BY_LABEL,
          annotations: {
            [ANNOTATION_SOURCE]: endpoint.ref,
            [ANNOTATION_POLICY]: policyRef,
          },
        },
        spec: {
          description: `${
            endpoint.entity.metadata.title ?? endpoint.entity.metadata.name
          } (${shortRef(endpoint.ref)}): what reaches it, and what it reaches.${
            endpoint.excluded
              ? ` Its namespace is left out of the default deny: this only allows.`
              : ''
          }`,
          endpointSelector: podSelector(endpoint.namespaces, endpoint.selector),
          // Only allows: the default-deny policy decides what is enforced.
          enableDefaultDeny: { ingress: false, egress: false },
        },
      };
      for (const [direction, flows, side] of [
        ['ingress', ingressFlows, 'from'],
        ['egress', egressFlows, 'to'],
      ] as const) {
        const rendered: Json[] = [];
        for (const group of groupByPeer(flows, side, spec.l7Proxy !== false)) {
          const rule = renderRule(group, direction, endpoint, graph, spec);
          if (!rule) continue;
          rendered.push(rule);
          comments[direction].push(comment(group, direction));
        }
        if (
          direction === 'egress' &&
          endpoint.excluded &&
          spec.l7Proxy !== false &&
          flows.some(f => f.to.kind === 'fqdn')
        ) {
          // Outside the default deny there is no DNS rule to learn names by.
          const dns = baseline(policy, clusterRef).spec.egress[0];
          rendered.push(dns);
          comments.egress.push(
            ' the cluster DNS, through the DNS proxy (for toFQDNs)',
          );
        }
        if (rendered.length) body.spec[direction] = rendered;
      }
      if (!body.spec.ingress && !body.spec.egress) continue;
      view.policyName = body.metadata.name;
      push(renderDocument(body, comments), view.policyName!, endpoint.ref);
      view.lines = documents[documents.length - 1].lines;
    }
  }

  // The egress proxies are pods too, under the default deny: they need an
  // allow in from their consumers. One policy per consumer namespace, since
  // that is what tells the proxies apart.
  const tailnetFlows = graph.flows.filter(f => f.to.kind === 'tailnet');
  const byNamespace = new Map<
    string,
    { consumer: Endpoint; flows: Flow[] }[]
  >();
  for (const flow of tailnetFlows) {
    const consumer = graph.endpoints.get(flow.from.value);
    const namespace = consumer && onlyNamespace(consumer);
    if (!consumer || !namespace || !spec.tailnetEgress) continue;
    const list = byNamespace.get(namespace) ?? [];
    const entry = list.find(e => e.consumer.ref === consumer.ref);
    if (entry) entry.flows.push(flow);
    else list.push({ consumer, flows: [flow] });
    byNamespace.set(namespace, list);
  }
  for (const [namespace, consumers] of [...byNamespace].sort()) {
    const selector = tailnetSelector(spec, consumers[0].consumer)!;
    const comments = { ingress: [] as string[], egress: [] as string[] };
    const ingress = consumers.map(({ consumer, flows }) => {
      const group: Group = {
        peer: { kind: 'endpoint', value: consumer.ref },
        flows,
        ports: mergePorts(
          flows.map(f =>
            f.ports.map(parsePort).filter((x): x is PortRange => !!x),
          ),
        ),
      };
      comments.ingress.push(
        [
          ` from ${shortRef(consumer.ref)}, toward the tailnet`,
          ...[
            ...new Set(flows.map(f => `   ${describeFlow(f)} (${f.to.value})`)),
          ],
        ].join('\n'),
      );
      return {
        fromEndpoints: [podSelector(consumer.namespaces, consumer.selector)],
        ...(group.ports.length ? { toPorts: toPorts(group.ports) } : {}),
      };
    });
    const name = `allow-tailnet-egress-${namespace}`;
    push(
      renderDocument(
        {
          apiVersion: API_VERSION,
          kind: CCNP,
          metadata: {
            name,
            labels: MANAGED_BY_LABEL,
            annotations: { [ANNOTATION_POLICY]: policyRef },
          },
          spec: {
            description: `The Tailscale egress proxies of Services in ${namespace}: their consumers reach them on the way to the tailnet.`,
            endpointSelector: selector,
            enableDefaultDeny: { ingress: false, egress: false },
            ingress,
          },
        },
        comments,
      ),
      name,
    );
  }

  const ruleViews: RuleView[] = rules.map(rule => ({
    entityRef: stringifyEntityRef(rule),
    title: rule.metadata.title,
    description: rule.metadata.description,
    from: rule.spec.from,
    to: rule.spec.to,
    ports: rule.spec.ports ?? [],
    flows: graph.ruleFlows.get(stringifyEntityRef(rule)) ?? [],
  }));

  return {
    entityRef: policyRef,
    name: policy.metadata.name,
    title: policy.metadata.title,
    description: policy.metadata.description,
    owner: spec.owner,
    cluster: clusterRef,
    defaultDeny: { exclude: spec.defaultDeny?.exclude ?? [] },
    l7Proxy: spec.l7Proxy !== false,
    metricsScraper: spec.metrics?.scraper
      ? stringifyEntityRef(
          parseEntityRef(spec.metrics.scraper, {
            defaultKind: 'Component',
            defaultNamespace: policy.metadata.namespace,
          }),
        )
      : undefined,
    endpoints,
    flows: [...byId.values()],
    rules: ruleViews,
    diagnostics: dedupe(graph.diagnostics),
    documents,
    text: chunks.join(''),
    publish: spec.publish,
  };
}

/** Every Cilium policy in the catalog, each with its rules. */
export function compileAll(entities: Entity[]): CompiledOverview {
  const policies = entities.filter((e): e is CiliumEntity<PolicySpec> =>
    isCiliumOfType(e, 'policy'),
  );
  const rules = entities.filter((e): e is CiliumEntity<RuleSpec> =>
    isCiliumOfType(e, 'rule'),
  );
  const policyRefs = new Set(policies.map(p => stringifyEntityRef(p)));
  const targetOf = (rule: CiliumEntity<RuleSpec>) =>
    stringifyEntityRef(
      parseEntityRef(rule.spec.target!, {
        defaultKind: CILIUM_KIND,
        defaultNamespace: rule.metadata.namespace,
      }),
    );
  const orphans: Diagnostic[] = rules
    .filter(r => !policyRefs.has(targetOf(r)))
    .map(r => ({
      severity: 'error' as const,
      entityRef: stringifyEntityRef(r),
      message: `spec.target: no Cilium policy ${r.spec.target}`,
    }));
  return {
    policies: policies
      .map(p =>
        compilePolicy(
          p,
          rules.filter(r => targetOf(r) === stringifyEntityRef(p)),
          entities,
        ),
      )
      .sort((a, b) => a.name.localeCompare(b.name)),
    orphans,
  };
}
