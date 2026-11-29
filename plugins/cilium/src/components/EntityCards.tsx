import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { stringifyEntityRef } from '@backstage/catalog-model';
import {
  InfoCard,
  Progress,
  ResponseErrorPanel,
} from '@backstage/core-components';
import { useEntity } from '@backstage/plugin-catalog-react';
import InIcon from '@material-ui/icons/CallReceived';
import OutIcon from '@material-ui/icons/CallMade';
import FlowIcon from '@material-ui/icons/SwapHoriz';
import ArrowIcon from '@material-ui/icons/ArrowForward';
import type { EndpointView, Flow, PolicyView } from '../api';
import {
  Because,
  Empty,
  EntityLink,
  LineLink,
  OpenBadge,
  PeerChip,
  PolicyProvider,
  Ports,
  ReasonBadge,
  SeverityIcon,
  SpecChip,
  named,
  pick,
  plural,
  real,
  shortRef,
  useConsolePath,
  useOverview,
} from './primitives';
import '../cilium.css';

/** How many flows a card lists before it links to the rest. */
const LIMIT = 5;

interface EntityView {
  policy: PolicyView;
  endpoint?: EndpointView;
  ingress: Flow[];
  egress: Flow[];
  /** Flows it is behind without being an end: an API, an external service. */
  through: Flow[];
}

function viewsFor(ref: string, policies: PolicyView[]): EntityView[] {
  return policies.flatMap(policy => {
    const endpoint = policy.endpoints.find(e => e.entityRef === ref);
    const ingress = endpoint ? real(pick(policy, endpoint.ingress)) : [];
    const egress = endpoint ? real(pick(policy, endpoint.egress)) : [];
    const through = endpoint
      ? []
      : policy.flows.filter(
          f => f.reason.via !== 'within' && named(f).includes(ref),
        );
    if (!endpoint && !through.length) return [];
    return [{ policy, endpoint, ingress, egress, through }];
  });
}

function Part(props: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="cl-entity-section">
      <h4>
        {props.icon}
        {props.title}
      </h4>
      {props.children}
    </section>
  );
}

/** A flow in a line or two: the other end, its ports, and why. */
function CompactFlow(props: { flow: Flow; side: 'from' | 'to' | 'both' }) {
  const { flow, side } = props;
  return (
    <div className="cl-compact" data-testid="flow">
      <span className="cl-row" style={{ gap: 6 }}>
        {side === 'both' ? (
          <>
            <PeerChip peer={flow.from} />
            <ArrowIcon
              fontSize="inherit"
              style={{ color: 'var(--bui-fg-secondary)' }}
              aria-label="reaches"
            />
            <PeerChip peer={flow.to} />
          </>
        ) : (
          <PeerChip peer={flow[side]} />
        )}
        <Ports ports={flow.ports} from={flow.portsFrom} />
      </span>
      <span className="cl-because">
        <ReasonBadge via={flow.reason.via} /> <Because flow={flow} />
      </span>
    </div>
  );
}

function Flows(props: {
  flows: Flow[];
  side: 'from' | 'to' | 'both';
  more: string;
  empty: string;
}) {
  if (!props.flows.length) {
    return <div className="cl-small cl-muted">{props.empty}</div>;
  }
  const hidden = props.flows.length - LIMIT;
  return (
    <>
      {props.flows.slice(0, LIMIT).map(f => (
        <CompactFlow key={f.id} flow={f} side={props.side} />
      ))}
      {hidden > 0 ? (
        <RouterLink className="cl-entity-more cl-link" to={props.more}>
          {plural(hidden, 'more flow')}
        </RouterLink>
      ) : null}
    </>
  );
}

function EndpointCardBody(props: { view: EntityView; entityRef: string }) {
  const { policy, endpoint, ingress, egress } = props.view;
  const consolePath = useConsolePath();
  const detail = consolePath({
    policy: policy.name,
    tab: 'endpoints',
    endpoint: props.entityRef,
  });
  if (!endpoint) return null;
  return (
    <div className="cl">
      <div className="cl-entity-top">
        <OpenBadge endpoint={endpoint} />
        <span className="cl-selector" title="The pods its policy selects">
          {endpoint.selectorText}
        </span>
        <span className="cl-spacer" />
        <LineLink lines={endpoint.lines} endpoint={props.entityRef} />
      </div>
      {endpoint.metricsPorts.length ? (
        <div className="cl-row cl-small cl-muted" style={{ marginBottom: 14 }}>
          Metrics on <Ports ports={endpoint.metricsPorts} />
          {policy.metricsScraper ? (
            <>
              for <EntityLink entityRef={policy.metricsScraper} />
            </>
          ) : null}
        </div>
      ) : null}
      <Part
        icon={<InIcon fontSize="inherit" />}
        title={`Reached by ${ingress.length}`}
      >
        <Flows
          flows={ingress}
          side="from"
          more={detail}
          empty={
            endpoint.excluded
              ? 'No flow names it; its namespace is open.'
              : 'Nothing but its own pods.'
          }
        />
      </Part>
      <Part
        icon={<OutIcon fontSize="inherit" />}
        title={`Reaches ${egress.length}`}
      >
        <Flows
          flows={egress}
          side="to"
          more={detail}
          empty="Nothing but its own pods and the cluster DNS."
        />
      </Part>
    </div>
  );
}

/**
 * On a Component, Resource or API page: what reaches its pods and what they
 * reach, or, for an API or something outside the cluster, the flows it is
 * behind. Nothing for an entity no policy concerns.
 */
export function EntityNetworkPolicyCard() {
  const { entity } = useEntity();
  const ref = stringifyEntityRef(entity);
  const { value, error, loading } = useOverview();
  const consolePath = useConsolePath();
  if (loading && !value)
    return (
      <InfoCard title="Network policy">
        <Progress />
      </InfoCard>
    );
  if (error) return <ResponseErrorPanel error={error} />;
  const views = value ? viewsFor(ref, value.policies) : [];
  if (!views.length) return null;
  return (
    <>
      {views.map(view => {
        const { policy, endpoint, through } = view;
        return (
          <PolicyProvider key={policy.entityRef} policy={policy}>
            <InfoCard
              title="Network policy"
              subheader={`${policy.title ?? policy.name}, on ${shortRef(
                policy.cluster,
              )}`}
              deepLink={{
                title: endpoint ? 'Open the endpoint' : 'Open its flows',
                link: consolePath({
                  policy: policy.name,
                  tab: endpoint ? 'endpoints' : 'flows',
                  ...(endpoint
                    ? { endpoint: ref }
                    : { q: entity.metadata.name }),
                }),
              }}
            >
              {endpoint ? (
                <EndpointCardBody view={view} entityRef={ref} />
              ) : (
                <div className="cl">
                  <p
                    className="cl-small cl-muted"
                    style={{ margin: '0 0 8px' }}
                  >
                    It has no pods on {shortRef(policy.cluster)}.{' '}
                    {plural(through.length, 'flow is', 'flows are')} allowed
                    because of it.
                  </p>
                  <Flows
                    flows={through}
                    side="both"
                    more={consolePath({
                      policy: policy.name,
                      tab: 'flows',
                      q: entity.metadata.name,
                    })}
                    empty="No flow."
                  />
                </div>
              )}
            </InfoCard>
          </PolicyProvider>
        );
      })}
    </>
  );
}

/** On a Cilium rule entity's page: what it allows, and the flows it adds. */
export function CiliumRuleCard() {
  const { entity } = useEntity();
  const ref = stringifyEntityRef(entity);
  const { value, error, loading } = useOverview();
  const consolePath = useConsolePath();
  if (loading && !value)
    return (
      <InfoCard title="Network policy rule">
        <Progress />
      </InfoCard>
    );
  if (error) return <ResponseErrorPanel error={error} />;
  const policy = value?.policies.find(p =>
    p.rules.some(r => r.entityRef === ref),
  );
  const rule = policy?.rules.find(r => r.entityRef === ref);
  if (!policy || !rule) {
    const orphan = value?.orphans.find(d => d.entityRef === ref);
    return (
      <InfoCard title="Network policy rule">
        <div className="cl">
          <Empty icon={<FlowIcon />}>
            {orphan?.message ?? 'Not part of any policy.'}
          </Empty>
        </div>
      </InfoCard>
    );
  }
  const flows = pick(policy, rule.flows);
  const problems = policy.diagnostics.filter(d => d.entityRef === ref);
  return (
    <PolicyProvider policy={policy}>
      <InfoCard
        title="Network policy rule"
        subheader={`In ${policy.title ?? policy.name}`}
        deepLink={{
          title: 'Open the rules',
          link: consolePath({
            policy: policy.name,
            tab: 'rules',
            q: entity.metadata.name,
          }),
        }}
      >
        <div className="cl">
          {problems.map((d, i) => (
            <div
              key={i}
              className={`cl-problem cl-problem-${d.severity}`}
              style={{ padding: '0 0 12px' }}
            >
              <SeverityIcon severity={d.severity} />
              <div>{d.message}</div>
            </div>
          ))}
          <dl className="cl-kv" style={{ marginBottom: 16 }}>
            <dt>From</dt>
            <dd>
              <span className="cl-chips">
                {rule.from.map(v => (
                  <SpecChip key={v} value={v} />
                ))}
              </span>
            </dd>
            <dt>To</dt>
            <dd>
              <span className="cl-chips">
                {rule.to.map(v => (
                  <SpecChip key={v} value={v} />
                ))}
              </span>
            </dd>
            <dt>Ports</dt>
            <dd>
              <Ports ports={rule.ports} from="the rule sets no ports" />
            </dd>
          </dl>
          <Part
            icon={<FlowIcon fontSize="inherit" />}
            title={`Adds ${plural(flows.length, 'flow')}`}
          >
            <Flows
              flows={flows}
              side="both"
              more={consolePath({
                policy: policy.name,
                tab: 'flows',
                via: 'rule',
                q: entity.metadata.name,
              })}
              empty="It adds no flow: what it names isn't on the cluster."
            />
          </Part>
        </div>
      </InfoCard>
    </PolicyProvider>
  );
}
