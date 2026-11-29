import { fireEvent, screen, waitFor } from '@testing-library/react';
import {
  renderInTestApp,
  TestApiProvider,
} from '@backstage/frontend-test-utils';
import {
  EntityProvider,
  entityRouteRef,
} from '@backstage/plugin-catalog-react';
import type { Entity } from '@backstage/catalog-model';
import { ciliumApiRef, type Flow, type Overview } from '../api';
import { rootRouteRef } from '../routes';
import { PolicyConsole } from './PolicyConsole';
import { CiliumRuleCard, EntityNetworkPolicyCard } from './EntityCards';

const web = 'component:default/web';
const store = 'component:default/store';
const flows: Flow[] = [
  {
    id: 'f1',
    from: { kind: 'endpoint', value: web },
    to: { kind: 'endpoint', value: store },
    ports: ['tcp:9000'],
    reason: { via: 'consumesApi', consumer: web, api: 'api:default/store' },
  },
  {
    id: 'f2',
    from: { kind: 'endpoint', value: web },
    to: { kind: 'fqdn', value: 'api.payments.example' },
    ports: ['tcp:443'],
    reason: { via: 'consumesApi', consumer: web, api: 'api:default/payments' },
  },
  {
    id: 'f3',
    from: { kind: 'endpoint', value: web },
    to: { kind: 'endpoint', value: web },
    ports: [],
    reason: { via: 'within', entity: web },
  },
  {
    id: 'f4',
    from: { kind: 'endpoint', value: 'component:default/scraper' },
    to: { kind: 'endpoint', value: store },
    ports: [],
    reason: { via: 'rule', rule: 'cilium:default/scrape' },
  },
];

const text = `apiVersion: cilium.io/v2
kind: CiliumClusterwideNetworkPolicy
metadata:
  name: default-deny
---
apiVersion: cilium.io/v2
kind: CiliumClusterwideNetworkPolicy
metadata:
  name: allow-component-web
`;

const overview: Overview = {
  policies: [
    {
      entityRef: 'cilium:default/k8s',
      name: 'k8s',
      title: 'k8s network policy',
      owner: 'group:ops',
      cluster: 'resource:default/k8s',
      defaultDeny: { exclude: ['kube-system'] },
      endpoints: [
        {
          entityRef: web,
          title: 'Web',
          kind: 'Component',
          namespace: 'web',
          namespaces: ['web'],
          metricsPorts: [],
          selector: { matchLabels: { app: 'web' } },
          selectorText: 'web/app=web',
          excluded: false,
          policyName: 'allow-component-web',
          lines: [6, 9],
          ingress: ['f3'],
          egress: ['f1', 'f2', 'f3'],
        },
        {
          entityRef: store,
          kind: 'Component',
          namespace: 'store',
          namespaces: ['store'],
          metricsPorts: ['tcp:9090'],
          selector: {},
          selectorText: 'store/*',
          excluded: false,
          ingress: ['f1', 'f4'],
          egress: [],
        },
      ],
      flows,
      rules: [
        {
          entityRef: 'cilium:default/scrape',
          title: 'Scrape everything',
          from: ['component:scraper'],
          to: ['*'],
          ports: [],
          flows: ['f4'],
        },
      ],
      diagnostics: [
        {
          severity: 'warning',
          entityRef: web,
          message:
            'consumes api:default/nowhere, which is nowhere: not allowed',
        },
      ],
      documents: [
        {
          name: 'default-deny',
          entityRef: 'cilium:default/k8s',
          lines: [1, 4],
        },
        { name: 'allow-component-web', entityRef: web, lines: [6, 9] },
      ],
      text,
      publish: { repo: 'acme/k8s', path: 'policies.yaml' },
    },
  ],
  orphans: [],
  publish: {
    'cilium:default/k8s': {
      repo: 'acme/k8s',
      path: 'policies.yaml',
      flow: 'pullRequest',
      pullRequestBranch: 'backstage/cilium-k8s',
      problem: "acme/k8s is not in Backstage's cilium.allowedRepos",
    },
  },
};

const api = { getOverview: async () => overview };

const render = (element: JSX.Element, route = '/cilium') =>
  renderInTestApp(
    <TestApiProvider apis={[[ciliumApiRef, api]]}>{element}</TestApiProvider>,
    {
      initialRouteEntries: [route],
      mountedRoutes: {
        '/catalog/:namespace/:kind/:name': entityRouteRef,
        '/cilium': rootRouteRef,
      },
    },
  );

const entity = (kind: string, name: string, spec = {}): Entity => ({
  apiVersion: 'backstage.io/v1alpha1',
  kind,
  metadata: { name, namespace: 'default' },
  spec,
});

describe('PolicyConsole', () => {
  it('opens on the overview: counts, publishing and problems', async () => {
    await render(<PolicyConsole overview={overview} />);
    expect(screen.getByText('k8s network policy')).toBeInTheDocument();
    expect(
      screen.getByText('endpoints (2 under the default deny)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('every pod outside kube-system'),
    ).toBeInTheDocument();
    expect(
      screen.getByText("acme/k8s is not in Backstage's cilium.allowedRepos"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/which is nowhere: not allowed/),
    ).toBeInTheDocument();
  });

  it("lists the endpoints, and an endpoint's flows with why", async () => {
    await render(
      <PolicyConsole overview={overview} />,
      '/cilium?tab=endpoints',
    );
    expect(screen.getByText('web/app=web')).toBeInTheDocument();
    fireEvent.click(screen.getByText('web/app=web'));
    expect(screen.getByText('What it reaches')).toBeInTheDocument();
    expect(screen.getByText('fqdn:api.payments.example')).toBeInTheDocument();
    expect(screen.getByText('tcp:9000')).toBeInTheDocument();
    expect(screen.getByText('api:payments')).toBeInTheDocument();
    expect(
      screen.getByText('allow-component-web in the file'),
    ).toBeInTheDocument();
  });

  it('searches the flows', async () => {
    await render(
      <PolicyConsole overview={overview} />,
      '/cilium?tab=flows&q=payments',
    );
    expect(screen.getByText('1 flow')).toBeInTheDocument();
    expect(screen.getByText('fqdn:api.payments.example')).toBeInTheDocument();
    expect(screen.queryByText('tcp:9000')).not.toBeInTheDocument();
  });

  it('shows the rendered file', async () => {
    await render(
      <PolicyConsole overview={overview} />,
      `/cilium?tab=file&endpoint=${web}`,
    );
    expect(
      screen.getByText(/allow-component-web highlighted \(lines 6–9\)/),
    ).toBeInTheDocument();
  });
});

describe('entity cards', () => {
  it("shows a component's flows", async () => {
    await render(
      <EntityProvider entity={entity('Component', 'store')}>
        <EntityNetworkPolicyCard />
      </EntityProvider>,
    );
    expect(await screen.findByText('What reaches it')).toBeInTheDocument();
    expect(screen.getByText('store/*')).toBeInTheDocument();
    expect(screen.getByText('component:scraper')).toBeInTheDocument();
  });

  it('shows the flows an API is behind', async () => {
    await render(
      <EntityProvider entity={entity('API', 'payments')}>
        <EntityNetworkPolicyCard />
      </EntityProvider>,
    );
    expect(await screen.findByText(/these flows are/)).toBeInTheDocument();
    expect(screen.getByText('fqdn:api.payments.example')).toBeInTheDocument();
  });

  it('renders nothing for an entity no policy concerns', async () => {
    const { container } = await render(
      <EntityProvider entity={entity('Component', 'elsewhere')}>
        <EntityNetworkPolicyCard />
      </EntityProvider>,
    );
    // Its loading card first, then nothing.
    await waitFor(() => expect(container.textContent).toBe(''));
  });

  it("shows a rule's flows", async () => {
    await render(
      <EntityProvider
        entity={{
          ...entity('Cilium', 'scrape'),
          apiVersion: 'specht-labs.de/v1alpha1',
        }}
      >
        <CiliumRuleCard />
      </EntityProvider>,
    );
    expect(
      await screen.findByText('In k8s network policy'),
    ).toBeInTheDocument();
    expect(screen.getByText('component:scraper')).toBeInTheDocument();
  });
});
