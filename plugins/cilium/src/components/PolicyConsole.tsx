import { useMemo, useState, type ReactNode } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import {
  Content,
  Progress,
  ResponseErrorPanel,
} from '@backstage/core-components';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { useEntity } from '@backstage/plugin-catalog-react';
import ShieldIcon from '@material-ui/icons/Security';
import OverviewIcon from '@material-ui/icons/Dashboard';
import MapIcon from '@material-ui/icons/Share';
import PodsIcon from '@material-ui/icons/Widgets';
import FlowIcon from '@material-ui/icons/SwapHoriz';
import RuleIcon from '@material-ui/icons/Gavel';
import ProblemIcon from '@material-ui/icons/ReportProblem';
import FileIcon from '@material-ui/icons/Description';
import SearchIcon from '@material-ui/icons/Search';
import DownloadIcon from '@material-ui/icons/GetApp';
import CopyIcon from '@material-ui/icons/FileCopy';
import HealthyIcon from '@material-ui/icons/VerifiedUser';
import PullRequestIcon from '@material-ui/icons/CallSplit';
import PushIcon from '@material-ui/icons/Publish';
import WarningIcon from '@material-ui/icons/Warning';
import OwnerIcon from '@material-ui/icons/Group';
import ClusterIcon from '@material-ui/icons/Storage';
import LockIcon from '@material-ui/icons/Lock';
import OutsideIcon from '@material-ui/icons/Public';
import ChevronIcon from '@material-ui/icons/ChevronRight';
import ArrowIcon from '@material-ui/icons/ArrowForward';
import CloseIcon from '@material-ui/icons/Close';
import type {
  Diagnostic,
  Flow,
  Overview,
  PolicyView,
  PublishStatus,
  RuleView,
} from '../api';
import { CodeView, download } from './CodeView';
import {
  EndpointDetail,
  EndpointTable,
  namespaceOf,
  type DenyFilter,
} from './Endpoints';
import { FlowList, GroupedFlows } from './flows';
import { FlowMap, flowsOf, layout } from './FlowMap';
import {
  Empty,
  EntityLink,
  PeerChip,
  PolicyProvider,
  Ports,
  REASONS,
  ReasonBadge,
  SeverityIcon,
  SpecChip,
  entityName,
  matches,
  pick,
  plural,
  real,
  shortRef,
  since,
  useOverview,
  type Via,
} from './primitives';
import '../cilium.css';

export const TABS = [
  'overview',
  'map',
  'endpoints',
  'flows',
  'rules',
  'problems',
  'file',
] as const;
export type TabName = (typeof TABS)[number];

/** The search parameters a tab owns; leaving it clears them. */
const STATE = ['endpoint', 'peer', 'q', 'via', 'scope', 'deny', 'ns', 'lines'];

type Scope = 'inside' | 'egress' | 'ingress';
const SCOPES: Array<{ id: Scope; label: string }> = [
  { id: 'inside', label: 'Inside the cluster' },
  { id: 'egress', label: 'To outside the cluster' },
  { id: 'ingress', label: 'From outside the cluster' },
];
const inScope = (f: Flow, scope?: string) => {
  const a = f.from.kind === 'endpoint';
  const b = f.to.kind === 'endpoint';
  if (scope === 'inside') return a && b;
  if (scope === 'egress') return a && !b;
  if (scope === 'ingress') return !a;
  return true;
};

// --- header -----------------------------------------------------------------

function PublishMeta(props: { status: PublishStatus }) {
  const s = props.status;
  const where = `${s.repo}: ${s.path}`;
  if (s.problem) {
    return (
      <span title={where} style={{ color: 'var(--cl-warning)' }}>
        <WarningIcon fontSize="inherit" />
        Not published: {s.problem}
      </span>
    );
  }
  const verb = s.flow === 'push' ? 'Pushes to' : 'Pull request in';
  return (
    <span
      title={`${where}${
        s.last ? `; last run ${since(s.last.at)}: ${s.last.outcome}` : ''
      }`}
    >
      {s.flow === 'push' ? (
        <PushIcon fontSize="inherit" />
      ) : (
        <PullRequestIcon fontSize="inherit" />
      )}
      {s.last?.url ? (
        <a href={s.last.url} target="_blank" rel="noreferrer">
          {verb} {s.repo}
        </a>
      ) : (
        <>
          {verb} {s.repo}
        </>
      )}
    </span>
  );
}

function Hero(props: {
  overview: Overview;
  policy: PolicyView;
  onPolicy: (name: string) => void;
}) {
  const { policy, overview } = props;
  const status = overview.publish[policy.entityRef];
  const [copied, setCopied] = useState(false);
  const owner = policy.owner.includes(':')
    ? policy.owner
    : `group:${policy.owner}`;
  return (
    <header className="cl-hero">
      <div className="cl-hero-main">
        <span className="cl-hero-mark" aria-hidden>
          <ShieldIcon />
        </span>
        <div>
          <h1>{policy.title ?? policy.name}</h1>
          {policy.description ? (
            <p className="cl-muted">{policy.description}</p>
          ) : null}
          <div className="cl-meta">
            <span>
              <ClusterIcon fontSize="inherit" />
              <EntityLink entityRef={policy.cluster} />
            </span>
            <span>
              <OwnerIcon fontSize="inherit" />
              <EntityLink entityRef={owner} />
            </span>
            <span>
              <ShieldIcon fontSize="inherit" />
              <EntityLink entityRef={policy.entityRef}>
                {shortRef(policy.entityRef)}
              </EntityLink>
            </span>
            {status ? <PublishMeta status={status} /> : null}
          </div>
        </div>
      </div>
      <div className="cl-row">
        {overview.policies.length > 1 ? (
          <select
            className="cl-select"
            aria-label="Policy"
            value={policy.name}
            onChange={e => props.onPolicy(e.target.value)}
          >
            {overview.policies.map(p => (
              <option key={p.entityRef} value={p.name}>
                {p.title ?? p.name}
              </option>
            ))}
          </select>
        ) : null}
        <button
          type="button"
          className="cl-button"
          onClick={() =>
            navigator.clipboard?.writeText(policy.text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          <CopyIcon fontSize="inherit" />
          {copied ? 'Copied' : 'Copy YAML'}
        </button>
        <button
          type="button"
          className="cl-button cl-button-primary"
          onClick={() => download(`${policy.name}.yaml`, policy.text)}
        >
          <DownloadIcon fontSize="inherit" />
          Download
        </button>
      </div>
    </header>
  );
}

function SectionHeader(props: {
  title: string;
  lede?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="cl-section-header">
        <div>
          <h2 className="cl-section-title">{props.title}</h2>
          {props.lede ? <p className="cl-section-lede">{props.lede}</p> : null}
        </div>
      </div>
      {props.children ? (
        <div className="cl-toolbar">{props.children}</div>
      ) : null}
    </>
  );
}

function Search(props: {
  value: string;
  onChange: (q: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <label className="cl-search">
      <SearchIcon fontSize="inherit" />
      <input
        type="search"
        value={props.value}
        placeholder={props.placeholder}
        onChange={e => props.onChange(e.target.value)}
        aria-label={props.label}
      />
    </label>
  );
}

/** Buttons that pick one of several values, or none. */
function Segments<T extends string>(props: {
  label: string;
  options: Array<{ id: T; label: string; count?: number; colour?: string }>;
  value?: T;
  onChange: (value?: T) => void;
  all?: string;
}) {
  return (
    <div className="cl-segments" role="group" aria-label={props.label}>
      {props.all ? (
        <button
          type="button"
          className="cl-segment"
          aria-pressed={!props.value}
          onClick={() => props.onChange(undefined)}
        >
          {props.all}
        </button>
      ) : null}
      {props.options.map(o => (
        <button
          key={o.id}
          type="button"
          className="cl-segment"
          aria-pressed={props.value === o.id}
          style={o.colour ? ({ '--c': o.colour } as any) : undefined}
          onClick={() =>
            props.onChange(props.value === o.id ? undefined : o.id)
          }
        >
          {o.colour ? <span className="cl-segment-swatch" /> : null}
          {o.label}
          {o.count !== undefined ? (
            <span className="cl-count">{o.count}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

const REASON_COLOUR: Record<Via, string> = {
  consumesApi: 'var(--cl-consumes)',
  dependsOn: 'var(--cl-depends)',
  allow: 'var(--cl-allow)',
  rule: 'var(--cl-rule)',
  metrics: 'var(--cl-metrics)',
  within: 'var(--cl-within)',
};

// --- problems ---------------------------------------------------------------

export function Problems(props: {
  diagnostics: Diagnostic[];
  limit?: number;
  more?: ReactNode;
}) {
  if (!props.diagnostics.length) {
    return (
      <div className="cl-healthy">
        <HealthyIcon fontSize="inherit" />
        <div>
          <strong>No problems</strong>
          <span className="cl-small cl-muted">
            Every relation and rule became a flow, and every entity they name is
            in the catalog.
          </span>
        </div>
      </div>
    );
  }
  const order = { error: 0, warning: 1, info: 2 };
  const sorted = [...props.diagnostics].sort(
    (a, b) => order[a.severity] - order[b.severity],
  );
  const shown = props.limit ? sorted.slice(0, props.limit) : sorted;
  return (
    <div>
      {shown.map((d, i) => (
        <div key={i} className={`cl-problem cl-problem-${d.severity}`}>
          <span role="img" aria-label={d.severity}>
            <SeverityIcon severity={d.severity} />
          </span>
          <div>
            {d.entityRef ? (
              <div className="cl-small">
                <EntityLink entityRef={d.entityRef} className="cl-link">
                  {shortRef(d.entityRef)}
                </EntityLink>
              </div>
            ) : null}
            <div>{d.message}</div>
          </div>
        </div>
      ))}
      {shown.length < sorted.length && props.more ? (
        <div className="cl-more">{props.more}</div>
      ) : null}
    </div>
  );
}

// --- overview ---------------------------------------------------------------

function PublishCard(props: { status?: PublishStatus }) {
  const s = props.status;
  return (
    <div className="cl-card">
      <div className="cl-card-head">
        <PullRequestIcon fontSize="inherit" />
        <div>
          <h3>Publishing</h3>
          <p>Where the rendered file goes, for Argo CD to apply it.</p>
        </div>
      </div>
      {!s ? (
        <div className="cl-card-body cl-muted">
          Not published: the policy has no spec.publish. Download the file and
          commit it yourself.
        </div>
      ) : (
        <div className="cl-card-body">
          {s.problem ? (
            <div className="cl-callout" style={{ marginBottom: 14 }}>
              <WarningIcon
                fontSize="inherit"
                style={{ color: 'var(--cl-warning)' }}
              />
              <div>
                <strong>Not published.</strong> {s.problem}.
              </div>
            </div>
          ) : null}
          <dl className="cl-kv">
            <dt>Repository</dt>
            <dd>
              <a
                className="cl-link"
                href={`https://github.com/${s.repo}`}
                target="_blank"
                rel="noreferrer"
              >
                {s.repo}
              </a>
            </dd>
            <dt>File</dt>
            <dd className="cl-mono">{s.path}</dd>
            <dt>How</dt>
            <dd>
              {s.flow === 'pullRequest' ? (
                <>
                  A pull request from{' '}
                  <span className="cl-mono">{s.pullRequestBranch}</span>
                  {s.branch ? (
                    <>
                      {' '}
                      into <span className="cl-mono">{s.branch}</span>
                    </>
                  ) : null}
                  , kept up to date
                </>
              ) : (
                <>
                  Commits to{' '}
                  <span className="cl-mono">
                    {s.branch ?? 'the default branch'}
                  </span>
                </>
              )}
            </dd>
            <dt>Last run</dt>
            <dd>
              {s.last ? (
                <span className="cl-row" style={{ gap: 8 }}>
                  <span
                    className={`cl-badge ${
                      s.last.outcome === 'failed'
                        ? 'cl-badge-error'
                        : 'cl-badge-good'
                    }`}
                  >
                    {s.last.outcome}
                  </span>
                  <span title={new Date(s.last.at).toLocaleString()}>
                    {since(s.last.at)}
                  </span>
                  {s.last.error ? (
                    <span className="cl-small cl-muted">{s.last.error}</span>
                  ) : null}
                </span>
              ) : (
                <span className="cl-muted">
                  Not yet. Backstage publishes every hour (task cilium-publish).
                </span>
              )}
            </dd>
          </dl>
          {s.last?.url ? (
            <div style={{ marginTop: 14 }}>
              <a
                className="cl-button cl-button-primary"
                href={s.last.url}
                target="_blank"
                rel="noreferrer"
              >
                <PullRequestIcon fontSize="inherit" />
                {s.flow === 'pullRequest'
                  ? 'Open the pull request'
                  : 'Open the commit'}
              </a>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function DefaultDenyCard(props: {
  policy: PolicyView;
  go: (tab: TabName, extra?: Record<string, string>) => void;
}) {
  const { policy, go } = props;
  const total = policy.endpoints.length;
  const open = policy.endpoints.filter(e => e.excluded);
  const enforced = total - open.length;
  return (
    <div className="cl-card">
      <div className="cl-card-head">
        <LockIcon fontSize="inherit" />
        <div>
          <h3>Default deny</h3>
          <p>
            Every pod is denied both ways, but for the cluster DNS, unless a
            flow allows it.
          </p>
        </div>
      </div>
      <div className="cl-card-body">
        <p className="cl-lead">
          {enforced} of {plural(total, 'endpoint')} under the default deny
        </p>
        <div
          className="cl-bar"
          role="img"
          aria-label={`${enforced} enforced, ${open.length} open`}
        >
          {enforced ? (
            <span
              className="cl-bar-enforced"
              style={{ width: `${(enforced / Math.max(1, total)) * 100}%` }}
            />
          ) : null}
          {open.length ? (
            <span
              className="cl-bar-open"
              style={{ width: `${(open.length / Math.max(1, total)) * 100}%` }}
            />
          ) : null}
        </div>
        <div className="cl-legend">
          <button
            type="button"
            className="cl-legend-row"
            onClick={() => go('endpoints', { deny: 'enforced' })}
          >
            <span className="cl-badge cl-badge-enforced">Enforced</span>
            <span className="cl-small cl-muted">
              Only the flows the catalog gives reach them, or leave them.
            </span>
            <span className="cl-legend-count">{enforced}</span>
          </button>
          <button
            type="button"
            className="cl-legend-row"
            onClick={() => go('endpoints', { deny: 'open' })}
          >
            <span className="cl-badge cl-badge-open">Open namespace</span>
            <span className="cl-small cl-muted">
              {policy.defaultDeny.exclude.length ? (
                <>
                  In {policy.defaultDeny.exclude.join(', ')}: they accept and
                  reach anything. Their flows are allowed on the other end.
                </>
              ) : (
                'No namespace is left out.'
              )}
            </span>
            <span className="cl-legend-count">{open.length}</span>
          </button>
        </div>
        {open.length ? (
          <div className="cl-chips" style={{ marginTop: 10 }}>
            {open.map(e => (
              <PeerChip
                key={e.entityRef}
                peer={{ kind: 'endpoint', value: e.entityRef, title: e.title }}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ReasonsCard(props: {
  policy: PolicyView;
  go: (tab: TabName, extra?: Record<string, string>) => void;
}) {
  const flows = real(props.policy.flows);
  const counts = REASONS.filter(r => r.via !== 'within').map(r => ({
    ...r,
    count: flows.filter(f => f.reason.via === r.via).length,
  }));
  return (
    <div className="cl-card">
      <div className="cl-card-head">
        <FlowIcon fontSize="inherit" />
        <div>
          <h3>Where the flows come from</h3>
          <p>
            Each flow is allowed by one catalog fact. Pick one to see its flows.
          </p>
        </div>
      </div>
      <div className="cl-card-body">
        <p className="cl-lead">{plural(flows.length, 'flow')}</p>
        <div className="cl-bar" role="img" aria-label="Flows by reason">
          {counts
            .filter(c => c.count)
            .map(c => (
              <span
                key={c.via}
                style={{
                  width: `${(c.count / Math.max(1, flows.length)) * 100}%`,
                  background: REASON_COLOUR[c.via],
                }}
              />
            ))}
        </div>
        <div className="cl-legend">
          {counts.map(c => (
            <button
              key={c.via}
              type="button"
              className="cl-legend-row"
              onClick={() => props.go('flows', { via: c.via })}
            >
              <ReasonBadge via={c.via} />
              <span className="cl-small cl-muted">{c.hint}</span>
              <span className="cl-legend-count">{c.count}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function OverviewSection(props: {
  policy: PolicyView;
  status?: PublishStatus;
  problems: Diagnostic[];
  go: (tab: TabName, extra?: Record<string, string>) => void;
}) {
  const { policy, go, problems } = props;
  const flows = real(policy.flows);
  const outside = new Set(
    flows
      .flatMap(f => [f.from, f.to])
      .filter(p => p.kind !== 'endpoint')
      .map(p => `${p.kind}:${p.value}`),
  );
  const bad = problems.filter(d => d.severity !== 'info');
  const stats: Array<{
    tab: TabName;
    value: number;
    label: string;
    icon: ReactNode;
    extra?: Record<string, string>;
    tone?: 'good' | 'bad';
  }> = [
    {
      tab: 'endpoints',
      value: policy.endpoints.length,
      label: 'Endpoints',
      icon: <PodsIcon fontSize="inherit" />,
    },
    {
      tab: 'flows',
      value: flows.length,
      label: 'Flows',
      icon: <FlowIcon fontSize="inherit" />,
    },
    {
      tab: 'flows',
      value: outside.size,
      label: 'Peers outside',
      icon: <OutsideIcon fontSize="inherit" />,
      extra: { scope: 'egress' },
    },
    {
      tab: 'rules',
      value: policy.rules.length,
      label: 'Rule entities',
      icon: <RuleIcon fontSize="inherit" />,
    },
    {
      tab: 'problems',
      value: bad.length,
      label: bad.length ? 'Problems' : 'No problems',
      icon: bad.length ? (
        <ProblemIcon fontSize="inherit" />
      ) : (
        <HealthyIcon fontSize="inherit" />
      ),
      tone: bad.length ? 'bad' : 'good',
    },
  ];
  return (
    <>
      <div className="cl-stats">
        {stats.map(s => (
          <button
            key={s.label}
            type="button"
            className={`cl-stat${s.tone ? ` cl-stat-${s.tone}` : ''}`}
            onClick={() => go(s.tab, s.extra)}
          >
            <div className="cl-stat-value">{s.value}</div>
            <div className="cl-stat-label">
              {s.icon}
              {s.label}
            </div>
          </button>
        ))}
      </div>
      <div className="cl-grid-2">
        <DefaultDenyCard policy={policy} go={go} />
        <PublishCard status={props.status} />
      </div>
      <ReasonsCard policy={policy} go={go} />
      <div className="cl-card">
        <div className="cl-card-head">
          <ProblemIcon fontSize="inherit" />
          <div>
            <h3>Problems</h3>
            <p>What the catalog says that the policy can’t use.</p>
          </div>
          <span className="cl-spacer" />
          {bad.length ? (
            <span className="cl-badge cl-badge-error">
              {plural(bad.length, 'problem')}
            </span>
          ) : null}
        </div>
        <Problems
          diagnostics={problems}
          limit={5}
          more={
            <button
              type="button"
              className="cl-text-button"
              onClick={() => go('problems')}
            >
              See all {problems.length}
            </button>
          }
        />
      </div>
    </>
  );
}

// --- map --------------------------------------------------------------------

/** A list of flows under the map, cut short with a link to the rest. */
function PanelFlows(props: {
  title?: string;
  flows: Flow[];
  side: 'from' | 'to' | 'both';
  more: () => void;
}) {
  return (
    <>
      {props.title ? (
        <div className="cl-panel-title">
          {props.title}
          <span className="cl-muted">{props.flows.length}</span>
        </div>
      ) : null}
      <FlowList
        flows={props.flows}
        side={props.side}
        empty="No flow with the reasons shown."
        limit={8}
        more={hidden => (
          <button type="button" className="cl-text-button" onClick={props.more}>
            {plural(hidden, 'more flow')}
          </button>
        )}
      />
    </>
  );
}

function MapSection(props: {
  policy: PolicyView;
  selected?: string;
  namespace?: string;
  query: string;
  update: (next: Record<string, string | undefined>) => void;
  go: (tab: TabName, extra?: Record<string, string>) => void;
}) {
  const { policy, update } = props;
  const [hidden, setHidden] = useState<Set<Via>>(() => new Set());
  const [fold, setFold] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const all = real(policy.flows);
  const namespaces = [...new Set(policy.endpoints.map(namespaceOf))].sort();
  const focus = useMemo(
    () =>
      props.namespace
        ? new Set(
            policy.endpoints
              .filter(e => namespaceOf(e) === props.namespace)
              .map(e => `endpoint:${e.entityRef}`),
          )
        : undefined,
    [policy.endpoints, props.namespace],
  );
  const { keyOf, flows } = useMemo(
    () => layout(policy, { hidden, fold, expanded }),
    [policy, hidden, fold, expanded],
  );
  const select = (key?: string) => {
    if (!key) update({ endpoint: undefined, peer: undefined });
    else if (key.startsWith('endpoint:'))
      update({ endpoint: key.slice('endpoint:'.length), peer: undefined });
    else update({ endpoint: undefined, peer: key });
  };
  const toggle = (via: Via) =>
    setHidden(h => {
      const next = new Set(h);
      if (next.has(via)) next.delete(via);
      else next.add(via);
      return next;
    });

  const selected = props.selected;
  const selectedFlows = selected ? flowsOf(selected, flows, keyOf) : [];
  const endpoint = selected?.startsWith('endpoint:')
    ? policy.endpoints.find(e => `endpoint:${e.entityRef}` === selected)
    : undefined;
  const domain = selected?.startsWith('domain:')
    ? selected.slice('domain:'.length)
    : undefined;
  const peerValue = selected?.replace(/^[a-z]+:/, '');
  let subtitle = plural(selectedFlows.length, 'flow');
  if (endpoint) {
    subtitle = `${namespaceOf(endpoint)}: reaches ${
      real(pick(policy, endpoint.egress)).length
    }, reached by ${real(pick(policy, endpoint.ingress)).length}`;
  } else if (domain) {
    subtitle = `DNS names under ${domain}`;
  }

  return (
    <>
      <SectionHeader
        title="Map"
        lede="Who reaches whom. Endpoints are grouped by namespace; arcs on the left stay inside the cluster, lines on the right cross its boundary. Arrows point at the destination; the colour says why the flow is allowed."
      />
      <div className="cl-toolbar">
        <div className="cl-segments" role="group" aria-label="Show flows from">
          {REASONS.filter(r => r.via !== 'within').map(r => (
            <button
              key={r.via}
              type="button"
              className="cl-segment"
              aria-pressed={!hidden.has(r.via)}
              style={{ '--c': REASON_COLOUR[r.via] } as any}
              onClick={() => toggle(r.via)}
              title={r.hint}
            >
              <span className="cl-segment-swatch" />
              {r.label}
              <span className="cl-count">
                {all.filter(f => f.reason.via === r.via).length}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="cl-toolbar">
        <Search
          value={props.query}
          onChange={q => update({ q })}
          placeholder="Find: loki, github.com"
          label="Find on the map"
        />
        <select
          className="cl-select"
          aria-label="Namespace"
          value={props.namespace ?? ''}
          onChange={e => update({ ns: e.target.value || undefined })}
        >
          <option value="">Every namespace</option>
          {namespaces.map(n => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <label
          className="cl-row cl-small"
          style={{ gap: 6, cursor: 'pointer' }}
        >
          <input
            type="checkbox"
            checked={fold}
            onChange={e => setFold(e.target.checked)}
          />
          Fold DNS names by domain
        </label>
        <span className="cl-spacer" />
        <span className="cl-small cl-muted cl-row" style={{ gap: 6 }}>
          <svg width="24" height="12" aria-hidden>
            <rect
              x="1"
              y="1"
              width="22"
              height="10"
              rx="3"
              style={{
                fill: 'none',
                stroke: 'var(--cl-open)',
                strokeDasharray: '3 2',
              }}
            />
          </svg>
          Open namespace
        </span>
      </div>
      <div className="cl-card">
        <div className="cl-card-body" style={{ padding: '14px 16px' }}>
          <FlowMap
            policy={policy}
            hidden={hidden}
            fold={fold}
            expanded={expanded}
            selected={selected}
            onSelect={select}
            focus={focus}
            query={props.query}
          />
        </div>
      </div>
      {selected ? (
        <div className="cl-card cl-map-panel" aria-live="polite">
          <div className="cl-card-head">
            <div style={{ minWidth: 0 }}>
              <h3>
                {endpoint
                  ? endpoint.title ?? entityName(endpoint.entityRef)
                  : domain ?? peerValue}
              </h3>
              <p>{subtitle}</p>
            </div>
            <span className="cl-spacer" />
            {endpoint ? (
              <button
                type="button"
                className="cl-button cl-button-small"
                onClick={() =>
                  props.go('endpoints', { endpoint: endpoint.entityRef })
                }
              >
                Open the endpoint
                <ChevronIcon fontSize="inherit" />
              </button>
            ) : null}
            {domain ? (
              <button
                type="button"
                className="cl-button cl-button-small"
                onClick={() => {
                  setExpanded(x => new Set(x).add(domain));
                  select(undefined);
                }}
              >
                Unfold
              </button>
            ) : null}
            {!endpoint && peerValue ? (
              <button
                type="button"
                className="cl-button cl-button-small"
                onClick={() => props.go('flows', { q: peerValue })}
              >
                Show in flows
                <ChevronIcon fontSize="inherit" />
              </button>
            ) : null}
            <button
              type="button"
              className="cl-button cl-button-small"
              aria-label="Clear the selection"
              onClick={() => select(undefined)}
            >
              <CloseIcon fontSize="inherit" />
            </button>
          </div>
          {endpoint ? (
            <>
              <PanelFlows
                title="Reaches"
                flows={selectedFlows.filter(f => keyOf(f.from) === selected)}
                side="to"
                more={() =>
                  props.go('endpoints', { endpoint: endpoint.entityRef })
                }
              />
              <PanelFlows
                title="Reached by"
                flows={selectedFlows.filter(f => keyOf(f.to) === selected)}
                side="from"
                more={() =>
                  props.go('endpoints', { endpoint: endpoint.entityRef })
                }
              />
            </>
          ) : (
            <PanelFlows
              flows={selectedFlows}
              side="both"
              more={() => props.go('flows', { q: peerValue ?? '' })}
            />
          )}
        </div>
      ) : null}
    </>
  );
}

// --- rules ------------------------------------------------------------------

function RuleRow(props: {
  rule: RuleView;
  policy: PolicyView;
  problems: Diagnostic[];
}) {
  const { rule, policy } = props;
  const flows = pick(policy, rule.flows);
  return (
    <div className="cl-rule" data-testid="rule">
      <div>
        <div className="cl-rule-title">
          {rule.title ?? entityName(rule.entityRef)}
        </div>
        {rule.description ? (
          <div className="cl-rule-description">{rule.description}</div>
        ) : null}
      </div>
      <div className="cl-rule-side">
        {flows.length ? (
          <span className="cl-badge">{plural(flows.length, 'flow')}</span>
        ) : (
          <span className="cl-badge cl-badge-warning">Adds no flow</span>
        )}
        <EntityLink
          entityRef={rule.entityRef}
          className="cl-line-link"
          title="The rule entity"
        >
          {entityName(rule.entityRef)}
        </EntityLink>
      </div>
      <div className="cl-rule-flow">
        <div>
          <div className="cl-label">From</div>
          <span className="cl-chips">
            {rule.from.map(v => (
              <SpecChip key={v} value={v} />
            ))}
          </span>
        </div>
        <div className="cl-flow-arrow" aria-hidden>
          <ArrowIcon fontSize="inherit" />
        </div>
        <div>
          <div className="cl-label">To</div>
          <span className="cl-chips">
            {rule.to.map(v => (
              <SpecChip key={v} value={v} />
            ))}
          </span>
        </div>
        <div>
          <div className="cl-label">Ports</div>
          <Ports ports={rule.ports} from="the rule sets no ports" />
        </div>
      </div>
      {props.problems.length ? (
        <div className="cl-rule-extra">
          {props.problems.map((d, i) => (
            <div
              key={i}
              className={`cl-small cl-problem-${d.severity}`}
              style={{
                display: 'flex',
                gap: 6,
                alignItems: 'center',
                color:
                  d.severity === 'error'
                    ? 'var(--cl-error)'
                    : 'var(--cl-warning)',
              }}
            >
              <SeverityIcon severity={d.severity} />
              {d.message}
            </div>
          ))}
        </div>
      ) : null}
      {flows.length ? (
        <details className="cl-details cl-rule-extra">
          <summary>
            <ChevronIcon fontSize="inherit" />
            {flows.length === 1
              ? 'The flow it adds'
              : `The ${flows.length} flows it adds`}
          </summary>
          <div className="cl-flows">
            <FlowList flows={flows} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

// --- file -------------------------------------------------------------------

function FileSection(props: {
  policy: PolicyView;
  focus?: string;
  lines?: string;
  onFocus: (ref?: string) => void;
}) {
  const { policy } = props;
  const [copied, setCopied] = useState(false);
  const doc = policy.documents.find(d => d.entityRef === props.focus);
  const highlight = useMemo((): Array<[number, number]> => {
    if (doc) return [doc.lines];
    const m = /^(\d+)(?:-(\d+))?$/.exec(props.lines ?? '');
    return m ? [[Number(m[1]), Number(m[2] ?? m[1])]] : [];
  }, [doc, props.lines]);
  const lineCount = policy.text.replace(/\n$/, '').split('\n').length;
  const base = policy.documents.filter(d => d.entityRef === policy.entityRef);
  const allows = policy.documents.filter(d => d.entityRef !== policy.entityRef);
  const titleOf = (ref?: string) =>
    policy.endpoints.find(e => e.entityRef === ref)?.title;
  const outlineButton = (d: PolicyView['documents'][0]) => (
    <button
      key={d.name}
      type="button"
      aria-pressed={!!d.entityRef && props.focus === d.entityRef}
      onClick={() =>
        props.onFocus(props.focus === d.entityRef ? undefined : d.entityRef)
      }
      title={d.name}
    >
      <span className="cl-ellipsis" style={{ flex: 1 }}>
        {titleOf(d.entityRef) ?? d.name}
      </span>
      <span className="cl-mono cl-muted" style={{ fontSize: 11 }}>
        L{d.lines[0]}
      </span>
    </button>
  );
  return (
    <>
      <SectionHeader
        title="Rendered file"
        lede={`${plural(
          policy.documents.length,
          'CiliumClusterwideNetworkPolicy',
          'CiliumClusterwideNetworkPolicies',
        )} in ${lineCount} lines, as Argo CD applies them. Change the catalog, not this file. Pick an endpoint to find its policy.`}
      />
      <div className="cl-file">
        <div className="cl-card">
          <div className="cl-card-head">
            <FileIcon fontSize="inherit" />
            <span className="cl-mono">{policy.name}.yaml</span>
            {doc ? (
              <span className="cl-small cl-muted">
                {doc.name}, lines {doc.lines[0]} to {doc.lines[1]}
              </span>
            ) : null}
            <span className="cl-spacer" />
            {doc ? (
              <button
                type="button"
                className="cl-button cl-button-small"
                onClick={() => props.onFocus(undefined)}
              >
                Clear
              </button>
            ) : null}
            <button
              type="button"
              className="cl-button cl-button-small"
              onClick={() =>
                navigator.clipboard?.writeText(policy.text).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                })
              }
            >
              <CopyIcon fontSize="inherit" />
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button
              type="button"
              className="cl-button cl-button-small"
              onClick={() => download(`${policy.name}.yaml`, policy.text)}
            >
              <DownloadIcon fontSize="inherit" />
              Download
            </button>
          </div>
          <CodeView
            text={policy.text}
            highlight={highlight}
            size="full"
            lineHref={n => `?tab=file&policy=${policy.name}&lines=${n}`}
          />
        </div>
        <nav className="cl-card cl-outline" aria-label="Policies in the file">
          {base.length ? (
            <>
              <h4>Default deny</h4>
              {base.map(outlineButton)}
            </>
          ) : null}
          <h4>Endpoints</h4>
          {allows.map(outlineButton)}
        </nav>
      </div>
    </>
  );
}

// --- the console ------------------------------------------------------------

const NAV: Array<{
  heading?: string;
  id: TabName;
  label: string;
  icon: ReactNode;
}> = [
  {
    id: 'overview',
    label: 'Overview',
    icon: <OverviewIcon fontSize="inherit" />,
  },
  { id: 'map', label: 'Map', icon: <MapIcon fontSize="inherit" /> },
  {
    heading: 'Policy',
    id: 'endpoints',
    label: 'Endpoints',
    icon: <PodsIcon fontSize="inherit" />,
  },
  { id: 'flows', label: 'Flows', icon: <FlowIcon fontSize="inherit" /> },
  { id: 'rules', label: 'Rules', icon: <RuleIcon fontSize="inherit" /> },
  {
    heading: 'Check',
    id: 'problems',
    label: 'Problems',
    icon: <ProblemIcon fontSize="inherit" />,
  },
  { id: 'file', label: 'Rendered file', icon: <FileIcon fontSize="inherit" /> },
];

/** One policy, section by section; the URL keeps the tab, the selection, the search. */
export function PolicyConsole(props: {
  overview: Overview;
  policyRef?: string;
}) {
  const [params, setParams] = useSearchParams();
  const { overview } = props;
  const policy =
    overview.policies.find(p => p.entityRef === props.policyRef) ??
    overview.policies.find(p => p.name === params.get('policy')) ??
    overview.policies[0];
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '')
    ? (params.get('tab') as TabName)
    : 'overview';
  const q = params.get('q') ?? '';

  const update = (next: Record<string, string | undefined>, push = false) => {
    const merged = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) merged.set(k, v);
      else merged.delete(k);
    }
    setParams(merged, { replace: !push });
  };
  const go = (t: TabName, extra: Record<string, string> = {}) => {
    const reset = Object.fromEntries(STATE.map(k => [k, undefined]));
    update({ ...reset, tab: t === 'overview' ? undefined : t, ...extra }, true);
  };

  if (!policy) {
    return (
      <div className="cl">
        <div className="cl-card">
          <Empty icon={<ShieldIcon />}>
            <p style={{ margin: '0 0 12px' }}>
              No Cilium policy in the catalog yet. A policy is an entity of kind
              Cilium, with spec.type policy and the cluster it is for:
            </p>
            <CodeView
              label="An example policy entity"
              text={`apiVersion: specht-labs.de/v1alpha1
kind: Cilium
metadata:
  name: my-cluster
spec:
  type: policy
  owner: group:platform
  cluster: resource:my-cluster`}
            />
          </Empty>
          {overview.orphans.length ? (
            <Problems diagnostics={overview.orphans} />
          ) : null}
        </div>
      </div>
    );
  }

  const problems = [...policy.diagnostics, ...overview.orphans];
  const bad = problems.filter(d => d.severity !== 'info').length;
  const searchBox = (placeholder: string, label: string) => (
    <Search
      value={q}
      onChange={value => update({ q: value })}
      placeholder={placeholder}
      label={label}
    />
  );
  const count: Partial<Record<TabName, number>> = {
    endpoints: policy.endpoints.length,
    flows: real(policy.flows).length,
    rules: policy.rules.length,
  };

  let body: ReactNode;
  switch (tab) {
    case 'map': {
      const endpoint = params.get('endpoint');
      body = (
        <MapSection
          policy={policy}
          selected={
            endpoint ? `endpoint:${endpoint}` : params.get('peer') ?? undefined
          }
          namespace={params.get('ns') ?? undefined}
          query={q}
          update={update}
          go={go}
        />
      );
      break;
    }
    case 'endpoints': {
      const ref = params.get('endpoint');
      const endpoint = policy.endpoints.find(e => e.entityRef === ref);
      const deny = (params.get('deny') ?? undefined) as DenyFilter;
      body = endpoint ? (
        <EndpointDetail
          policy={policy}
          endpoint={endpoint}
          onBack={() => update({ endpoint: undefined }, true)}
        />
      ) : (
        <>
          <SectionHeader
            title="Endpoints"
            lede="Each Component or Resource with pods on the cluster, and the pods its policy selects. Pick one to see what reaches it and what it reaches."
          >
            <Segments<'enforced' | 'open'>
              label="Default deny"
              all="All"
              value={deny}
              onChange={v => update({ deny: v })}
              options={[
                {
                  id: 'enforced',
                  label: 'Enforced',
                  count: policy.endpoints.filter(e => !e.excluded).length,
                },
                {
                  id: 'open',
                  label: 'Open',
                  count: policy.endpoints.filter(e => e.excluded).length,
                },
              ]}
            />
            {searchBox(
              'Filter: loki, lgtm, app.kubernetes.io',
              'Filter endpoints',
            )}
          </SectionHeader>
          <EndpointTable
            policy={policy}
            query={q}
            deny={deny}
            onOpen={r => update({ endpoint: r }, true)}
          />
        </>
      );
      break;
    }
    case 'flows': {
      const via = params.get('via') ?? undefined;
      const scope = params.get('scope') ?? undefined;
      const base = policy.flows.filter(
        f =>
          (via === 'within' || f.reason.via !== 'within') && inScope(f, scope),
      );
      const flows = base
        .filter(
          f =>
            (!via || f.reason.via === via) &&
            matches(q, f.from, f.to, f.ports, f.reason, f.portsFrom),
        )
        .sort(
          (a, b) =>
            (a.from.title ?? a.from.value).localeCompare(
              b.from.title ?? b.from.value,
            ) ||
            (a.to.title ?? a.to.value).localeCompare(b.to.title ?? b.to.value),
        );
      body = (
        <>
          <SectionHeader
            title="Flows"
            lede="Every connection the policy allows, its ports, and the catalog fact it comes from. What isn't here is denied."
          >
            <select
              className="cl-select"
              aria-label="Where"
              value={scope ?? ''}
              onChange={e => update({ scope: e.target.value || undefined })}
            >
              <option value="">Everywhere</option>
              {SCOPES.map(s => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
            {searchBox('Filter: loki, github.com, tcp:443', 'Filter flows')}
          </SectionHeader>
          <div className="cl-toolbar">
            <Segments<Via>
              label="Because of"
              all="Every reason"
              value={via as Via | undefined}
              onChange={v => update({ via: v })}
              options={REASONS.map(r => ({
                id: r.via,
                label: r.label,
                colour: REASON_COLOUR[r.via],
                count: policy.flows.filter(
                  f => f.reason.via === r.via && inScope(f, scope),
                ).length,
              }))}
            />
            <span className="cl-spacer" />
            <span className="cl-small cl-muted" aria-live="polite">
              {flows.length === real(base).length && !via && !q
                ? plural(flows.length, 'flow')
                : `${flows.length} of ${plural(real(base).length, 'flow')}`}
            </span>
          </div>
          <div className="cl-card">
            <GroupedFlows flows={flows} empty="No flow matches." />
          </div>
        </>
      );
      break;
    }
    case 'rules': {
      const rules = policy.rules.filter(r => matches(q, r));
      body = (
        <>
          <SectionHeader
            title="Rules"
            lede="Allows the catalog's relations can't express: a scraper, a probe, an operator managing its instances. Each is a Cilium entity of spec.type rule."
          >
            {searchBox('Filter: scrape, fqdn, tcp:443', 'Filter rules')}
          </SectionHeader>
          <div className="cl-card">
            {rules.length ? (
              rules.map(r => (
                <RuleRow
                  key={r.entityRef}
                  rule={r}
                  policy={policy}
                  problems={problems.filter(d => d.entityRef === r.entityRef)}
                />
              ))
            ) : (
              <Empty icon={<RuleIcon />}>
                {policy.rules.length
                  ? 'No rule matches.'
                  : 'No rule entities: every flow comes from the catalog’s relations and annotations.'}
              </Empty>
            )}
          </div>
        </>
      );
      break;
    }
    case 'problems':
      body = (
        <>
          <SectionHeader
            title="Problems"
            lede="Relations, annotations and rules the policy can't turn into flows. A flow that is missing here is denied on the cluster."
          />
          <div className="cl-card">
            <Problems diagnostics={problems} />
          </div>
        </>
      );
      break;
    case 'file':
      body = (
        <FileSection
          policy={policy}
          focus={params.get('endpoint') ?? undefined}
          lines={params.get('lines') ?? undefined}
          onFocus={ref => update({ endpoint: ref, lines: undefined })}
        />
      );
      break;
    default:
      body = (
        <OverviewSection
          policy={policy}
          status={overview.publish[policy.entityRef]}
          problems={problems}
          go={go}
        />
      );
  }

  return (
    <PolicyProvider policy={policy} inConsole>
      <div className="cl">
        <Hero
          overview={overview}
          policy={policy}
          onPolicy={p =>
            update(
              {
                policy: p,
                ...Object.fromEntries(STATE.map(k => [k, undefined])),
              },
              true,
            )
          }
        />
        <div className="cl-shell">
          <nav className="cl-nav" aria-label="Policy sections">
            {NAV.map(s => (
              <div key={s.id} style={{ display: 'contents' }}>
                {s.heading ? (
                  <div className="cl-nav-heading">{s.heading}</div>
                ) : null}
                <RouterLink
                  className="cl-nav-item"
                  aria-current={tab === s.id ? 'page' : undefined}
                  to={`?${new URLSearchParams({
                    ...(params.get('policy')
                      ? { policy: params.get('policy')! }
                      : {}),
                    ...(s.id === 'overview' ? {} : { tab: s.id }),
                  })}`}
                >
                  {s.icon}
                  {s.label}
                  {s.id === 'problems' && bad ? (
                    <span className="cl-nav-count cl-nav-count-bad">{bad}</span>
                  ) : null}
                  {count[s.id] !== undefined ? (
                    <span className="cl-nav-count">{count[s.id]}</span>
                  ) : null}
                </RouterLink>
              </div>
            ))}
          </nav>
          <main>{body}</main>
        </div>
      </div>
    </PolicyProvider>
  );
}

/** /cilium */
export function CiliumPage() {
  const { value, error, loading } = useOverview();
  return (
    <Content>
      {loading && !value ? <Progress /> : null}
      {error ? <ResponseErrorPanel error={error} /> : null}
      {value ? <PolicyConsole overview={value} /> : null}
    </Content>
  );
}

/** The policy entity's own tab. */
export function PolicyTab() {
  const { entity } = useEntity();
  const { value, error, loading } = useOverview();
  if (loading && !value) return <Progress />;
  if (error) return <ResponseErrorPanel error={error} />;
  return value ? (
    <PolicyConsole overview={value} policyRef={stringifyEntityRef(entity)} />
  ) : null;
}
