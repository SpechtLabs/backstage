import { fireEvent, screen, waitFor, within } from '@testing-library/react';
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
import { tokenize } from './CodeView';
import { domainOf } from './FlowMap';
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
      l7Proxy: true,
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
  it('opens on the overview: default deny, flows by reason, publishing, problems', async () => {
    await render(<PolicyConsole overview={overview} />);
    expect(
      screen.getByRole('heading', { name: 'k8s network policy' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('2 of 2 endpoints under the default deny'),
    ).toBeInTheDocument();
    expect(screen.getByText('3 flows')).toBeInTheDocument();
    expect(
      screen.getAllByText(/acme\/k8s is not in Backstage's cilium.allowedRepos/)
        .length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByText(/which is nowhere: not allowed/),
    ).toBeInTheDocument();
  });

  it('says so when there are no problems', async () => {
    const healthy = {
      ...overview,
      policies: [{ ...overview.policies[0], diagnostics: [] }],
    };
    await render(<PolicyConsole overview={healthy} />, '/cilium?tab=problems');
    expect(screen.getByText('No problems')).toBeInTheDocument();
  });

  it('links to the pull request when there is one', async () => {
    const published: Overview = {
      ...overview,
      publish: {
        'cilium:default/k8s': {
          ...overview.publish['cilium:default/k8s'],
          problem: undefined,
          last: {
            at: new Date().toISOString(),
            outcome: 'opened',
            url: 'https://github.com/acme/k8s/pull/7',
          },
        },
      },
    };
    await render(<PolicyConsole overview={published} />);
    expect(
      screen.getByRole('link', { name: /Open the pull request/ }),
    ).toHaveAttribute('href', 'https://github.com/acme/k8s/pull/7');
  });

  it('lists the endpoints by namespace, and opens one', async () => {
    await render(
      <PolicyConsole overview={overview} />,
      '/cilium?tab=endpoints',
    );
    expect(screen.getByText('app=web')).toBeInTheDocument();
    expect(screen.getByText('every pod')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Web' }));
    expect(await screen.findByText('What it reaches')).toBeInTheDocument();
    expect(screen.getByText('What reaches it')).toBeInTheDocument();
    expect(screen.getByText('api.payments.example')).toBeInTheDocument();
    expect(screen.getByText('tcp:9000')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'payments' })).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Lines 6 to 9 of the rendered file' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Its own pods reach each other on every port.'),
    ).toBeInTheDocument();
  });

  it('filters the endpoints by default deny', async () => {
    await render(
      <PolicyConsole overview={overview} />,
      '/cilium?tab=endpoints&deny=open',
    );
    expect(screen.getByText('No endpoint matches.')).toBeInTheDocument();
  });

  it('searches the flows, grouped by source', async () => {
    await render(
      <PolicyConsole overview={overview} />,
      '/cilium?tab=flows&q=payments',
    );
    expect(screen.getByText('1 of 3 flows')).toBeInTheDocument();
    expect(screen.getByText('api.payments.example')).toBeInTheDocument();
    expect(screen.queryByText('tcp:9000')).not.toBeInTheDocument();
    expect(screen.getByText('reaches 1 destination')).toBeInTheDocument();
  });

  it('filters the flows by reason', async () => {
    await render(
      <PolicyConsole overview={overview} />,
      '/cilium?tab=flows&via=rule',
    );
    expect(screen.getByText('1 of 3 flows')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Scrape everything' }),
    ).toBeInTheDocument();
  });

  it('maps the endpoints and what they reach, and shows a selection', async () => {
    await render(
      <PolicyConsole overview={overview} />,
      `/cilium?tab=map&endpoint=${web}`,
    );
    const nodes = screen.getAllByTestId('map-node');
    expect(nodes.map(n => n.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Web, web: reaches 2, reached by 0/),
        expect.stringMatching(/^api\.payments\.example, DNS name/),
      ]),
    );
    const panel = screen.getByRole('button', { name: /Open the endpoint/ })
      .parentElement!.parentElement!;
    expect(within(panel).getByText('Reaches')).toBeInTheDocument();
    expect(within(panel).getByText('api.payments.example')).toBeInTheDocument();
  });

  it('lists the rules', async () => {
    await render(<PolicyConsole overview={overview} />, '/cilium?tab=rules');
    expect(
      screen.getByText('Scrape everything', { selector: '.cl-rule-title' }),
    ).toBeInTheDocument();
    expect(screen.getByText('every endpoint')).toBeInTheDocument();
    expect(screen.getByText('The flow it adds')).toBeInTheDocument();
  });

  it("shows the rendered file, an endpoint's policy highlighted", async () => {
    const { container } = await render(
      <PolicyConsole overview={overview} />,
      `/cilium?tab=file&endpoint=${web}`,
    );
    expect(
      screen.getByText('allow-component-web, lines 6 to 9'),
    ).toBeInTheDocument();
    expect(container.querySelectorAll('.cl-code-line-on')).toHaveLength(4);
    expect(screen.getAllByRole('button', { name: /Download/ })).toHaveLength(2);
  });

  it('explains what to add when there is no policy', async () => {
    await render(
      <PolicyConsole overview={{ policies: [], orphans: [], publish: {} }} />,
    );
    expect(
      screen.getByText(/No Cilium policy in the catalog yet/),
    ).toBeInTheDocument();
  });
});

describe('the YAML view', () => {
  it('tells keys, strings, numbers and refs apart', () => {
    expect(tokenize('  name: "web" # why')).toEqual([
      { text: '  ' },
      { text: 'name', className: 'cl-t-key' },
      { text: ':', className: 'cl-t-punct' },
      { text: ' ' },
      { text: '"web" # why', className: undefined },
    ]);
    expect(tokenize('    - port: 443').map(t => t.className)).toEqual([
      undefined,
      'cl-t-punct',
      'cl-t-key',
      'cl-t-punct',
      undefined,
      'cl-t-number',
    ]);
    expect(
      tokenize('  a: component:default/web').find(
        t => t.className === 'cl-t-ref',
      )?.text,
    ).toBe('component:default/web');
    expect(tokenize('# a comment')[0].className).toBe('cl-t-comment');
  });

  it('folds DNS names by domain', () => {
    expect(domainOf('*.c.lencr.org')).toBe('lencr.org');
    expect(domainOf('api.github.com')).toBe('github.com');
  });
});

describe('entity cards', () => {
  it("shows a component's flows", async () => {
    await render(
      <EntityProvider entity={entity('Component', 'store')}>
        <EntityNetworkPolicyCard />
      </EntityProvider>,
    );
    expect(await screen.findByText('Reached by 2')).toBeInTheDocument();
    expect(screen.getByText('Reaches 0')).toBeInTheDocument();
    expect(screen.getByText('store/*')).toBeInTheDocument();
    expect(screen.getByText('component:scraper')).toBeInTheDocument();
    expect(screen.getByText('Enforced')).toBeInTheDocument();
  });

  it('shows the flows an API is behind', async () => {
    await render(
      <EntityProvider entity={entity('API', 'payments')}>
        <EntityNetworkPolicyCard />
      </EntityProvider>,
    );
    expect(
      await screen.findByText(/1 flow is allowed because of it/),
    ).toBeInTheDocument();
    expect(screen.getByText('api.payments.example')).toBeInTheDocument();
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
    expect(screen.getByText('Adds 1 flow')).toBeInTheDocument();
    expect(screen.getAllByText('component:scraper').length).toBeGreaterThan(0);
    expect(screen.getByText('every endpoint')).toBeInTheDocument();
  });
});
