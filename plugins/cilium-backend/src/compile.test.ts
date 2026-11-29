import type { Entity } from '@backstage/catalog-model';
import yaml from 'yaml';
import { compileAll } from './compile';
import { relate } from './relate';

const ns = (namespace: string, selector?: string, extra = {}) => ({
  'backstage.io/kubernetes-namespace': namespace,
  ...(selector ? { 'backstage.io/kubernetes-label-selector': selector } : {}),
  ...extra,
});

const component = (
  name: string,
  annotations: Record<string, string>,
  spec: Record<string, unknown> = {},
): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Component',
  metadata: { name, namespace: 'default', annotations },
  spec: {
    type: 'service',
    owner: 'group:ops',
    dependsOn: ['resource:k8s'],
    ...spec,
  },
});
const api = (
  name: string,
  annotations: Record<string, string> = {},
): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'API',
  metadata: { name, namespace: 'default', annotations },
  spec: { type: 'openapi', owner: 'group:ops' },
});
const resource = (
  name: string,
  type: string,
  annotations: Record<string, string> = {},
  spec: Record<string, unknown> = {},
): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind: 'Resource',
  metadata: { name, namespace: 'default', annotations },
  spec: { type, owner: 'group:ops', ...spec },
});
const cilium = (name: string, spec: Record<string, unknown>): Entity => ({
  apiVersion: 'specht-labs.de/v1alpha1',
  kind: 'Cilium',
  metadata: { name, namespace: 'default' },
  spec: { owner: 'group:ops', ...spec },
});

function catalog(extra: Entity[] = []) {
  const entities = [
    resource('k8s', 'kubernetes-cluster'),
    cilium('k8s', {
      type: 'policy',
      cluster: 'resource:k8s',
      defaultDeny: { exclude: ['kube-system'] },
      tailnetEgress: {
        namespace: 'tailscale',
        selector: 'tailscale.com/parent-resource-type=svc',
        consumerNamespaceLabel: 'tailscale.com/parent-resource-ns',
      },
    }),
    component(
      'web',
      ns('web', 'app=web', { 'specht-labs.de/cilium-ports': 'tcp:8080' }),
      {
        consumesApis: [
          'api:store',
          'api:payments',
          'api:remote',
          'api:nowhere',
        ],
        dependsOn: [
          'resource:k8s',
          'resource:db',
          'resource:edge',
          'component:bucket-host',
        ],
      },
    ),
    component('store', ns('store', 'app in (store,store-worker)'), {
      providesApis: ['api:store'],
    }),
    api('store', { 'specht-labs.de/cilium-ports': 'tcp:9000' }),
    component(
      'payments-provider',
      {},
      { dependsOn: [], providesApis: ['api:payments'] },
    ),
    api('payments', {
      'specht-labs.de/cilium-dst':
        'fqdn:api.payments.example, fqdn:*.cdn.payments.example',
      'specht-labs.de/cilium-ports': 'tcp:443',
    }),
    api('remote', {
      'specht-labs.de/tailnet-dst': 'svc:remote',
      'specht-labs.de/tailnet-ports': 'tcp:443',
    }),
    api('nowhere'),
    resource(
      'db',
      'database',
      ns('web', 'cnpg.io/cluster=db', {
        'specht-labs.de/cilium-ports': 'tcp:5432',
      }),
      {
        dependsOn: ['resource:k8s'],
      },
    ),
    resource(
      'edge',
      'gateway',
      ns('gateways', 'gateway=edge', {
        'specht-labs.de/cilium-ports': 'tcp:10443',
        'specht-labs.de/cilium-allow': 'entity:world',
      }),
      { dependsOn: ['resource:k8s', 'component:web'] },
    ),
    component(
      'bucket-host',
      { 'specht-labs.de/cilium-dst': 'cidr:192.0.2.0/24' },
      { dependsOn: [] },
    ),
    component('dns-thing', ns('kube-system', 'k8s-app=thing')),
    ...extra,
  ];
  relate(entities);
  return entities;
}

const flowsOf = (policy: ReturnType<typeof compileAll>['policies'][0]) =>
  policy.flows
    .filter(f => f.reason.via !== 'within')
    .map(
      f =>
        `${f.from.kind}:${f.from.value} > ${f.to.kind}:${f.to.value} [${
          f.ports.join(',') || '*'
        }] ${f.reason.via}`,
    );

describe('compileAll', () => {
  const [policy] = compileAll(catalog()).policies;

  it('finds the endpoints on the cluster', () => {
    expect(
      policy.endpoints.map(e => [e.entityRef, e.selectorText, e.excluded]),
    ).toEqual([
      ['component:default/dns-thing', 'kube-system/k8s-app=thing', true],
      ['component:default/store', 'store/app in (store,store-worker)', false],
      ['component:default/web', 'web/app=web', false],
      ['resource:default/db', 'web/cnpg.io/cluster=db', false],
      ['resource:default/edge', 'gateways/gateway=edge', false],
    ]);
  });

  it('turns relations into flows', () => {
    expect(flowsOf(policy)).toEqual([
      'endpoint:component:default/web > endpoint:component:default/store [tcp:9000] consumesApi',
      'endpoint:component:default/web > fqdn:api.payments.example [tcp:443] consumesApi',
      'endpoint:component:default/web > fqdn:*.cdn.payments.example [tcp:443] consumesApi',
      'endpoint:component:default/web > tailnet:svc:remote [tcp:443] consumesApi',
      'endpoint:component:default/web > endpoint:resource:default/db [tcp:5432] dependsOn',
      // a Gateway reaches what it exposes, not the other way around
      'endpoint:resource:default/edge > endpoint:component:default/web [tcp:8080] dependsOn',
      'endpoint:component:default/web > cidr:192.0.2.0/24 [*] dependsOn',
      'entity:world > endpoint:resource:default/edge [tcp:10443] allow',
    ]);
  });

  it('says what it could not allow', () => {
    expect(
      policy.diagnostics.map(d => `${d.severity} ${d.entityRef}: ${d.message}`),
    ).toEqual([
      "warning component:default/web: consumes api:default/nowhere, which doesn't run on resource:default/k8s and has no specht-labs.de/cilium-dst: not allowed",
    ]);
  });

  it('renders a default deny and one allow per endpoint', () => {
    const docs = yaml.parseAllDocuments(policy.text).map(d => d.toJS());
    expect(docs.map(d => d.metadata.name)).toEqual([
      'default-deny',
      'allow-component-dns-thing',
      'allow-component-store',
      'allow-component-web',
      'allow-resource-db',
      'allow-resource-edge',
      'allow-tailnet-egress-web',
    ]);
    const [deny] = docs;
    expect(deny.spec.endpointSelector).toEqual({
      matchExpressions: [
        {
          key: 'io.kubernetes.pod.namespace',
          operator: 'NotIn',
          values: ['kube-system'],
        },
      ],
    });
    expect(deny.spec.enableDefaultDeny).toEqual({
      ingress: true,
      egress: true,
    });
    expect(deny.spec.ingress).toEqual([{}]);

    const web = docs.find(d => d.metadata.name === 'allow-component-web');
    expect(web.spec.enableDefaultDeny).toEqual({
      ingress: false,
      egress: false,
    });
    expect(web.spec.ingress).toEqual([
      {
        fromEndpoints: [
          {
            matchLabels: {
              'io.kubernetes.pod.namespace': 'gateways',
              gateway: 'edge',
            },
          },
        ],
        toPorts: [{ ports: [{ port: '8080', protocol: 'TCP' }] }],
      },
      {
        fromEndpoints: [
          { matchLabels: { 'io.kubernetes.pod.namespace': 'web', app: 'web' } },
        ],
      },
    ]);
    expect(web.spec.egress).toContainEqual({
      toEndpoints: [
        {
          matchLabels: { 'io.kubernetes.pod.namespace': 'store' },
          matchExpressions: [
            { key: 'app', operator: 'In', values: ['store', 'store-worker'] },
          ],
        },
      ],
      toPorts: [{ ports: [{ port: '9000', protocol: 'TCP' }] }],
    });
    expect(web.spec.egress).toContainEqual({
      toFQDNs: [{ matchPattern: '*.cdn.payments.example' }],
      toPorts: [{ ports: [{ port: '443', protocol: 'TCP' }] }],
    });
    expect(web.spec.egress).toContainEqual({
      toEndpoints: [
        {
          matchLabels: {
            'io.kubernetes.pod.namespace': 'tailscale',
            'tailscale.com/parent-resource-type': 'svc',
            'tailscale.com/parent-resource-ns': 'web',
          },
        },
      ],
      toPorts: [{ ports: [{ port: '443', protocol: 'TCP' }] }],
    });

    const proxies = docs.find(
      d => d.metadata.name === 'allow-tailnet-egress-web',
    );
    expect(proxies.spec.ingress).toEqual([
      {
        fromEndpoints: [
          { matchLabels: { 'io.kubernetes.pod.namespace': 'web', app: 'web' } },
        ],
        toPorts: [{ ports: [{ port: '443', protocol: 'TCP' }] }],
      },
    ]);
  });

  it('keeps every port of one protocol to that protocol', () => {
    const [withVpn] = compileAll(
      catalog([
        component(
          'vpn',
          ns('vpn', 'app=vpn', {
            'specht-labs.de/cilium-allow': 'entity:world',
            'specht-labs.de/cilium-ports': 'udp:*',
          }),
        ),
      ]),
    ).policies;
    const vpn = yaml
      .parseAllDocuments(withVpn.text)
      .map(d => d.toJS())
      .find(d => d.metadata.name === 'allow-component-vpn');
    expect(vpn.spec.ingress).toContainEqual({
      fromEntities: ['world'],
      toPorts: [{ ports: [{ port: '0', protocol: 'UDP' }] }],
    });
  });

  it('allows DNS names as the world without an L7 proxy', () => {
    const entities = catalog();
    (entities.find(e => e.kind === 'Cilium')!.spec as any).l7Proxy = false;
    const [noL7] = compileAll(entities).policies;
    expect(noL7.l7Proxy).toBe(false);
    const docs = yaml.parseAllDocuments(noL7.text).map(d => d.toJS());
    expect(docs[0].spec.egress[0].toPorts[0].rules).toBeUndefined();
    const web = docs.find(d => d.metadata.name === 'allow-component-web');
    expect(web.spec.egress.filter((r: any) => r.toFQDNs)).toEqual([]);
    expect(web.spec.egress).toContainEqual({
      toEntities: ['world'],
      toPorts: [{ ports: [{ port: '443', protocol: 'TCP' }] }],
    });
    expect(noL7.text).toContain('no L7 proxy on this cluster, so the world');
    expect(noL7.diagnostics).toEqual(
      compileAll(catalog()).policies[0].diagnostics,
    );
  });

  it('says where each rule comes from, and where each document is', () => {
    expect(policy.text).toContain(
      '# to component:store\n    #   component:web consumes api:store\n',
    );
    const doc = policy.documents.find(d => d.name === 'allow-component-web')!;
    const lines = policy.text.split('\n');
    expect(lines[doc.lines[0] - 1]).toBe('apiVersion: cilium.io/v2');
    expect(lines[doc.lines[1]]).toBe('---');
    expect(
      policy.endpoints.find(e => e.entityRef === 'component:default/web')!
        .lines,
    ).toEqual(doc.lines);
  });

  it('adds what rule entities allow, and checks what they name', () => {
    const [withRules] = compileAll(
      catalog([
        cilium('scrape', {
          type: 'rule',
          target: 'cilium:k8s',
          from: ['component:web'],
          to: ['*'],
          ports: ['tcp:9090'],
        }),
        cilium('broken', {
          type: 'rule',
          target: 'cilium:k8s',
          from: ['component:ghost'],
          to: ['entity:world'],
        }),
        cilium('outside', {
          type: 'rule',
          target: 'cilium:k8s',
          from: ['entity:world'],
          to: ['fqdn:example.com'],
        }),
        cilium('lost', {
          type: 'rule',
          target: 'cilium:elsewhere',
          from: ['*'],
          to: ['*'],
        }),
      ]),
    ).policies;
    const scrape = withRules.rules.find(
      r => r.entityRef === 'cilium:default/scrape',
    )!;
    expect(
      scrape.flows.map(id => withRules.flows.find(f => f.id === id)!.to.value),
    ).toEqual([
      'component:default/store',
      'resource:default/db',
      'resource:default/edge',
      'component:default/dns-thing',
    ]);
    expect(
      withRules.diagnostics
        .filter(d => d.severity === 'error')
        .map(d => d.message),
    ).toEqual([
      'spec.from: no component:default/ghost in the catalog',
      'entity:world to fqdn:example.com: one end must be pods on resource:default/k8s',
    ]);
    expect(
      compileAll(
        catalog([
          cilium('lost', {
            type: 'rule',
            target: 'cilium:elsewhere',
            from: ['*'],
            to: ['*'],
          }),
        ]),
      ).orphans,
    ).toEqual([
      {
        severity: 'error',
        entityRef: 'cilium:default/lost',
        message: 'spec.target: no Cilium policy cilium:elsewhere',
      },
    ]);
  });

  it('selects pods in several namespaces, skips what is not reached over the network, and scrapes metrics', () => {
    const entities = catalog([
      component(
        'operators',
        {
          'specht-labs.de/cilium-namespaces': 'capi-system, caph-system',
          'backstage.io/kubernetes-label-selector':
            'control-plane=controller-manager',
          'specht-labs.de/cilium-metrics-ports': 'tcp:8443',
        },
        { dependsOn: ['resource:k8s', 'resource:zone'] },
      ),
      resource('zone', 'dns-zone', { 'specht-labs.de/cilium-dst': 'none' }),
      component('scraper', ns('monitoring', 'app=alloy')),
    ]);
    const policyEntity = entities.find(e => e.kind === 'Cilium')!;
    (policyEntity.spec as any).metrics = { scraper: 'component:scraper' };
    const [compiled] = compileAll(entities).policies;
    const operators = compiled.endpoints.find(
      e => e.entityRef === 'component:default/operators',
    )!;
    expect(operators.selectorText).toBe(
      '{capi-system,caph-system}/control-plane=controller-manager',
    );
    expect(operators.namespaces).toEqual(['capi-system', 'caph-system']);
    expect(operators.namespace).toBeUndefined();
    expect(operators.metricsPorts).toEqual(['tcp:8443']);
    expect(compiled.metricsScraper).toBe('component:default/scraper');
    expect(flowsOf(compiled)).toContain(
      'endpoint:component:default/scraper > endpoint:component:default/operators [tcp:8443] metrics',
    );
    // no flow and no note for the zone
    expect(
      compiled.diagnostics.filter(
        d => d.entityRef === 'component:default/operators',
      ),
    ).toEqual([]);
    const doc = yaml
      .parseAllDocuments(compiled.text)
      .map(d => d.toJS())
      .find(d => d.metadata.name === 'allow-component-operators');
    expect(doc.spec.endpointSelector).toEqual({
      matchLabels: { 'control-plane': 'controller-manager' },
      matchExpressions: [
        {
          key: 'io.kubernetes.pod.namespace',
          operator: 'In',
          values: ['capi-system', 'caph-system'],
        },
      ],
    });
    expect(doc.spec.ingress).toContainEqual({
      fromEndpoints: [
        {
          matchLabels: {
            'io.kubernetes.pod.namespace': 'monitoring',
            app: 'alloy',
          },
        },
      ],
      toPorts: [{ ports: [{ port: '8443', protocol: 'TCP' }] }],
    });
  });

  it('refuses a metrics scraper that has no pods on the cluster', () => {
    const entities = catalog();
    (entities.find(e => e.kind === 'Cilium')!.spec as any).metrics = {
      scraper: 'component:ghost',
    };
    const [compiled] = compileAll(entities).policies;
    expect(compiled.diagnostics).toContainEqual({
      severity: 'error',
      entityRef: 'cilium:default/k8s',
      message:
        'spec.metrics.scraper: component:default/ghost has no pods on resource:default/k8s',
    });
  });

  it('reports a cluster the catalog does not have', () => {
    const [missing] = compileAll([
      cilium('x', { type: 'policy', cluster: 'resource:gone' }),
    ]).policies;
    expect(missing.diagnostics).toEqual([
      {
        severity: 'error',
        entityRef: 'cilium:default/x',
        message: 'spec.cluster: no resource:default/gone in the catalog',
      },
    ]);
    expect(missing.text).toBe('');
  });
});
