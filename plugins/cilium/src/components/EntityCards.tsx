import { stringifyEntityRef } from '@backstage/catalog-model';
import {
  InfoCard,
  Progress,
  ResponseErrorPanel,
  StructuredMetadataTable,
} from '@backstage/core-components';
import { useEntity } from '@backstage/plugin-catalog-react';
import { Box, Chip, Typography } from '@material-ui/core';
import type { Flow, PolicyView } from '../api';
import { FlowTable } from './PolicyConsole';
import { shortRef, useConsolePath, useOverview } from './primitives';

/** The catalog entities a flow's reason names. */
function named(flow: Flow): string[] {
  const r = flow.reason;
  switch (r.via) {
    case 'consumesApi':
      return [r.consumer, r.api];
    case 'dependsOn':
      return [r.dependent, r.dependency];
    case 'allow':
    case 'within':
      return [r.entity];
    case 'rule':
      return [r.rule];
    case 'metrics':
      return [r.scraper, r.entity];
    default:
      return [];
  }
}

interface EntityView {
  policy: PolicyView;
  endpoint?: PolicyView['endpoints'][0];
  ingress: Flow[];
  egress: Flow[];
  /** Flows it is behind without being an end: an API, an external service. */
  through: Flow[];
}

function viewsFor(ref: string, policies: PolicyView[]): EntityView[] {
  return policies.flatMap(policy => {
    const byId = new Map(policy.flows.map(f => [f.id, f]));
    const endpoint = policy.endpoints.find(e => e.entityRef === ref);
    const pick = (ids: string[]) =>
      ids.map(id => byId.get(id)!).filter(Boolean);
    const ingress = endpoint ? pick(endpoint.ingress) : [];
    const egress = endpoint ? pick(endpoint.egress) : [];
    const through = endpoint
      ? []
      : policy.flows.filter(
          f => f.reason.via !== 'within' && named(f).includes(ref),
        );
    if (!endpoint && !through.length) return [];
    return [{ policy, endpoint, ingress, egress, through }];
  });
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
      {views.map(({ policy, endpoint, ingress, egress, through }) => (
        <InfoCard
          key={policy.entityRef}
          title="Network policy"
          subheader={`${policy.title ?? policy.name}, on ${shortRef(
            policy.cluster,
          )}`}
          deepLink={{
            title: 'Open the policy',
            link: consolePath({
              policy: policy.name,
              tab: endpoint ? 'endpoints' : 'flows',
              ...(endpoint ? { endpoint: ref } : { q: ref.split('/').pop() }),
            }),
          }}
        >
          {endpoint ? (
            <>
              <StructuredMetadataTable
                metadata={{
                  pods: endpoint.selectorText,
                  'default deny': endpoint.excluded ? (
                    <Chip size="small" label="open namespace" />
                  ) : (
                    <Chip
                      size="small"
                      color="primary"
                      variant="outlined"
                      label="enforced"
                    />
                  ),
                  policy: endpoint.policyName ?? 'none',
                }}
              />
              <Box mt={2}>
                <Typography variant="subtitle2">What reaches it</Typography>
                <FlowTable
                  flows={ingress}
                  side="from"
                  empty="Nothing but its own pods."
                />
              </Box>
              <Box mt={2}>
                <Typography variant="subtitle2">What it reaches</Typography>
                <FlowTable
                  flows={egress}
                  side="to"
                  empty="Nothing but its own pods and the cluster DNS."
                />
              </Box>
            </>
          ) : (
            <>
              <Typography variant="body2" color="textSecondary" paragraph>
                It has no pods on {shortRef(policy.cluster)}; these flows are
                allowed because of it.
              </Typography>
              <FlowTable flows={through} />
            </>
          )}
        </InfoCard>
      ))}
    </>
  );
}

/** On a Cilium rule entity's page: the flows it adds. */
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
        <Typography>{orphan?.message ?? 'Not part of any policy.'}</Typography>
      </InfoCard>
    );
  }
  const byId = new Map(policy.flows.map(f => [f.id, f]));
  const problems = policy.diagnostics.filter(d => d.entityRef === ref);
  return (
    <InfoCard
      title="Network policy rule"
      subheader={`In ${policy.title ?? policy.name}`}
      deepLink={{
        title: 'Open the policy',
        link: consolePath({ policy: policy.name, tab: 'rules' }),
      }}
    >
      {problems.map((d, i) => (
        <Typography
          key={i}
          color={d.severity === 'error' ? 'error' : 'textSecondary'}
          paragraph
        >
          {d.message}
        </Typography>
      ))}
      <FlowTable
        flows={rule.flows.map(id => byId.get(id)!).filter(Boolean)}
        empty="It adds no flow."
      />
    </InfoCard>
  );
}
