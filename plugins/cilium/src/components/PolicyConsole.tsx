import { useMemo, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CodeSnippet,
  Content,
  ContentHeader,
  InfoCard,
  Progress,
  ResponseErrorPanel,
  StructuredMetadataTable,
  SupportButton,
} from '@backstage/core-components';
import { stringifyEntityRef } from '@backstage/catalog-model';
import { useEntity } from '@backstage/plugin-catalog-react';
import {
  Box,
  Button,
  Chip,
  Grid,
  MenuItem,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Typography,
  makeStyles,
} from '@material-ui/core';
import ErrorIcon from '@material-ui/icons/Error';
import WarningIcon from '@material-ui/icons/Warning';
import InfoIcon from '@material-ui/icons/Info';
import DownloadIcon from '@material-ui/icons/GetApp';
import type {
  Diagnostic,
  Flow,
  Overview,
  PolicyView,
  PublishStatus,
} from '../api';
import {
  EntityLink,
  PeerChip,
  Ports,
  Reason,
  matches,
  plural,
  shortRef,
  useOverview,
} from './primitives';

const useStyles = makeStyles(theme => ({
  tabs: { marginBottom: theme.spacing(2) },
  mono: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 },
  muted: { color: theme.palette.text.secondary },
  stat: { fontSize: 28, fontWeight: 600, lineHeight: 1.2 },
  selected: { background: theme.palette.action.selected },
  row: { cursor: 'pointer' },
  flows: { padding: theme.spacing(1, 2, 2) },
}));

const TABS = [
  'overview',
  'endpoints',
  'flows',
  'rules',
  'problems',
  'file',
] as const;
type TabName = (typeof TABS)[number];

export function SeverityIcon(props: { severity: Diagnostic['severity'] }) {
  if (props.severity === 'error')
    return <ErrorIcon color="error" fontSize="small" />;
  if (props.severity === 'warning')
    return <WarningIcon style={{ color: '#b54708' }} fontSize="small" />;
  return <InfoIcon color="disabled" fontSize="small" />;
}

export function Problems(props: { diagnostics: Diagnostic[] }) {
  if (!props.diagnostics.length) {
    return <Typography>No problems: every relation became a flow.</Typography>;
  }
  return (
    <Table size="small">
      <TableBody>
        {props.diagnostics.map((d, i) => (
          <TableRow key={i}>
            <TableCell padding="checkbox">
              <SeverityIcon severity={d.severity} />
            </TableCell>
            <TableCell>
              {d.entityRef ? <EntityLink entityRef={d.entityRef} /> : null}
            </TableCell>
            <TableCell>{d.message}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Flows as rows: the other end, its ports, and why. */
export function FlowTable(props: {
  flows: Flow[];
  /** Show only the other end, from this endpoint's view. */
  side?: 'from' | 'to';
  empty?: ReactNode;
}) {
  const classes = useStyles();
  const flows = props.flows.filter(f => f.reason.via !== 'within');
  if (!flows.length) {
    return (
      <Typography className={classes.muted}>
        {props.empty ?? 'None.'}
      </Typography>
    );
  }
  return (
    <Table size="small">
      <TableHead>
        <TableRow>
          {props.side ? (
            <TableCell>{props.side === 'from' ? 'From' : 'To'}</TableCell>
          ) : (
            <>
              <TableCell>From</TableCell>
              <TableCell>To</TableCell>
            </>
          )}
          <TableCell>Ports</TableCell>
          <TableCell>Because</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {flows.map(flow => (
          <TableRow key={flow.id}>
            {props.side ? (
              <TableCell>
                <PeerChip peer={flow[props.side]} />
              </TableCell>
            ) : (
              <>
                <TableCell>
                  <PeerChip peer={flow.from} />
                </TableCell>
                <TableCell>
                  <PeerChip peer={flow.to} />
                </TableCell>
              </>
            )}
            <TableCell>
              <Ports ports={flow.ports} />
            </TableCell>
            <TableCell>
              <Reason flow={flow} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function PublishCard(props: { status?: PublishStatus }) {
  const { status } = props;
  if (!status) {
    return (
      <InfoCard title="Publishing">
        <Typography>
          Not published: the policy has no <code>spec.publish</code>.
        </Typography>
      </InfoCard>
    );
  }
  const last = status.last;
  return (
    <InfoCard title="Publishing">
      <StructuredMetadataTable
        metadata={{
          repository: status.repo,
          path: status.path,
          flow:
            status.flow === 'pullRequest'
              ? `pull request from ${status.pullRequestBranch}`
              : `push to ${status.branch ?? 'the default branch'}`,
          ...(status.problem ? { 'not published': status.problem } : {}),
          'last run': last
            ? `${new Date(last.at).toLocaleString()}: ${last.outcome}${
                last.error ? ` (${last.error})` : ''
              }`
            : 'not yet (every hour, task cilium-publish)',
          ...(last?.url
            ? {
                link: (
                  <a href={last.url} target="_blank" rel="noreferrer">
                    {last.url}
                  </a>
                ),
              }
            : {}),
        }}
      />
    </InfoCard>
  );
}

function Stat(props: { value: number; label: string }) {
  const classes = useStyles();
  return (
    <Grid item xs={6} md={2}>
      <Paper variant="outlined">
        <Box p={2}>
          <div className={classes.stat}>{props.value}</div>
          <Typography variant="body2" className={classes.muted}>
            {props.label}
          </Typography>
        </Box>
      </Paper>
    </Grid>
  );
}

function OverviewTab(props: { policy: PolicyView; status?: PublishStatus }) {
  const { policy } = props;
  const count = (via: Flow['reason']['via']) =>
    policy.flows.filter(f => f.reason.via === via).length;
  const enforced = policy.endpoints.filter(e => !e.excluded).length;
  const problems = policy.diagnostics.filter(d => d.severity !== 'info');
  return (
    <Grid container spacing={2}>
      <Stat
        value={policy.endpoints.length}
        label={`endpoints (${enforced} under the default deny)`}
      />
      <Stat
        value={policy.flows.filter(f => f.reason.via !== 'within').length}
        label="flows between them"
      />
      <Stat value={policy.documents.length} label="rendered policies" />
      <Stat value={policy.rules.length} label="rule entities" />
      <Stat value={problems.length} label="errors and warnings" />
      <Grid item xs={12} md={6}>
        <InfoCard title="The policy">
          <StructuredMetadataTable
            metadata={{
              entity: <EntityLink entityRef={policy.entityRef} />,
              cluster: <EntityLink entityRef={policy.cluster} />,
              owner: policy.owner,
              'default deny': policy.defaultDeny.exclude.length
                ? `every pod outside ${policy.defaultDeny.exclude.join(', ')}`
                : 'every pod',
              'flows from': [
                `consumesApi: ${count('consumesApi')}`,
                `dependsOn: ${count('dependsOn')}`,
                `cilium-allow: ${count('allow')}`,
                `rule entities: ${count('rule')}`,
              ],
            }}
          />
        </InfoCard>
      </Grid>
      <Grid item xs={12} md={6}>
        <PublishCard status={props.status} />
      </Grid>
      {problems.length ? (
        <Grid item xs={12}>
          <InfoCard title="Problems">
            <Problems diagnostics={problems} />
          </InfoCard>
        </Grid>
      ) : null}
    </Grid>
  );
}

function EndpointsTab(props: {
  policy: PolicyView;
  selected?: string;
  onSelect: (ref?: string) => void;
  onShowFile: (ref: string) => void;
}) {
  const classes = useStyles();
  const { policy } = props;
  const byId = useMemo(
    () => new Map(policy.flows.map(f => [f.id, f])),
    [policy.flows],
  );
  const flows = (ids: string[]) => ids.map(id => byId.get(id)!).filter(Boolean);
  const real = (ids: string[]) =>
    flows(ids).filter(f => f.reason.via !== 'within').length;
  return (
    <Paper variant="outlined">
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>Entity</TableCell>
            <TableCell>Pods</TableCell>
            <TableCell>Default deny</TableCell>
            <TableCell align="right">In</TableCell>
            <TableCell align="right">Out</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {policy.endpoints.map(endpoint => {
            const open = endpoint.entityRef === props.selected;
            return [
              <TableRow
                key={endpoint.entityRef}
                hover
                className={`${classes.row} ${open ? classes.selected : ''}`}
                onClick={() =>
                  props.onSelect(open ? undefined : endpoint.entityRef)
                }
              >
                <TableCell>
                  <EntityLink entityRef={endpoint.entityRef}>
                    {endpoint.title ?? shortRef(endpoint.entityRef)}
                  </EntityLink>
                </TableCell>
                <TableCell className={classes.mono}>
                  {endpoint.selectorText}
                </TableCell>
                <TableCell>
                  {endpoint.excluded ? (
                    <Chip size="small" label="open namespace" />
                  ) : (
                    <Chip
                      size="small"
                      color="primary"
                      variant="outlined"
                      label="enforced"
                    />
                  )}
                </TableCell>
                <TableCell align="right">{real(endpoint.ingress)}</TableCell>
                <TableCell align="right">{real(endpoint.egress)}</TableCell>
              </TableRow>,
              open ? (
                <TableRow key={`${endpoint.entityRef}-flows`}>
                  <TableCell colSpan={5} className={classes.flows}>
                    <Typography variant="subtitle2">What reaches it</Typography>
                    <FlowTable
                      flows={flows(endpoint.ingress)}
                      side="from"
                      empty="Nothing but its own pods."
                    />
                    <Box mt={2}>
                      <Typography variant="subtitle2">
                        What it reaches
                      </Typography>
                      <FlowTable
                        flows={flows(endpoint.egress)}
                        side="to"
                        empty="Nothing but its own pods and the cluster DNS."
                      />
                    </Box>
                    {endpoint.policyName ? (
                      <Box mt={2}>
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={() => props.onShowFile(endpoint.entityRef)}
                        >
                          {endpoint.policyName} in the file
                        </Button>
                      </Box>
                    ) : null}
                  </TableCell>
                </TableRow>
              ) : null,
            ];
          })}
        </TableBody>
      </Table>
    </Paper>
  );
}

const VIA: Record<string, string> = {
  consumesApi: 'consumesApi',
  dependsOn: 'dependsOn',
  allow: 'cilium-allow',
  rule: 'rule entities',
};

function FlowsTab(props: {
  policy: PolicyView;
  query: string;
  via?: string;
  onChange: (params: { q?: string; via?: string }) => void;
}) {
  const flows = props.policy.flows.filter(
    f =>
      f.reason.via !== 'within' &&
      (!props.via || f.reason.via === props.via) &&
      matches(props.query, f.from, f.to, f.ports, f.reason),
  );
  return (
    <Paper variant="outlined">
      <Box p={2} display="flex" style={{ gap: 16 }}>
        <TextField
          label="Search"
          placeholder="loki, fqdn, tcp:443"
          size="small"
          variant="outlined"
          value={props.query}
          onChange={e => props.onChange({ q: e.target.value, via: props.via })}
        />
        <TextField
          select
          label="From"
          size="small"
          variant="outlined"
          style={{ minWidth: 180 }}
          value={props.via ?? ''}
          onChange={e =>
            props.onChange({ q: props.query, via: e.target.value || undefined })
          }
        >
          <MenuItem value="">every source</MenuItem>
          {Object.entries(VIA).map(([v, label]) => (
            <MenuItem key={v} value={v}>
              {label}
            </MenuItem>
          ))}
        </TextField>
        <Typography style={{ alignSelf: 'center' }} color="textSecondary">
          {plural(flows.length, 'flow')}
        </Typography>
      </Box>
      <FlowTable flows={flows} empty="No flow matches." />
    </Paper>
  );
}

function RulesTab(props: { policy: PolicyView }) {
  const { policy } = props;
  if (!policy.rules.length) {
    return (
      <Typography>
        No rule entities: every flow comes from the catalog's relations.
      </Typography>
    );
  }
  return (
    <Grid container spacing={2}>
      {policy.rules.map(rule => (
        <Grid item xs={12} md={6} key={rule.entityRef}>
          <InfoCard
            title={rule.title ?? shortRef(rule.entityRef)}
            subheader={rule.description}
          >
            <StructuredMetadataTable
              metadata={{
                entity: <EntityLink entityRef={rule.entityRef} />,
                from: rule.from,
                to: rule.to,
                ports: rule.ports.length ? rule.ports : 'every port',
                flows: plural(rule.flows.length, 'flow'),
              }}
            />
          </InfoCard>
        </Grid>
      ))}
    </Grid>
  );
}

function FileTab(props: { policy: PolicyView; highlight?: string }) {
  const { policy } = props;
  const doc = policy.documents.find(d => d.entityRef === props.highlight);
  const highlighted = doc
    ? Array.from(
        { length: doc.lines[1] - doc.lines[0] + 1 },
        (_, i) => doc.lines[0] + i,
      )
    : [];
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([policy.text], { type: 'text/yaml' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = `${policy.name}.yaml`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <>
      <Box mb={1} display="flex" alignItems="center" style={{ gap: 16 }}>
        <Button
          size="small"
          variant="outlined"
          startIcon={<DownloadIcon />}
          onClick={download}
        >
          {policy.name}.yaml
        </Button>
        <Typography variant="body2" color="textSecondary">
          {plural(
            policy.documents.length,
            'CiliumClusterwideNetworkPolicy',
            'CiliumClusterwideNetworkPolicies',
          )}
          {doc
            ? `; ${doc.name} highlighted (lines ${doc.lines[0]}–${doc.lines[1]})`
            : ''}
        </Typography>
      </Box>
      <CodeSnippet
        text={policy.text}
        language="yaml"
        showLineNumbers
        showCopyCodeButton
        highlightedNumbers={highlighted}
      />
    </>
  );
}

/** Every section of one policy; the URL keeps the tab, the selection, the search. */
export function PolicyConsole(props: {
  overview: Overview;
  policyRef?: string;
}) {
  const classes = useStyles();
  const [params, setParams] = useSearchParams();
  const { overview } = props;
  const policy =
    overview.policies.find(p => p.entityRef === props.policyRef) ??
    overview.policies.find(p => p.name === params.get('policy')) ??
    overview.policies[0];
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '')
    ? (params.get('tab') as TabName)
    : 'overview';
  const update = (next: Record<string, string | undefined>) => {
    const merged = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) merged.set(k, v);
      else merged.delete(k);
    }
    setParams(merged, { replace: true });
  };

  if (!policy) {
    return (
      <>
        <Typography paragraph>
          No Cilium policy in the catalog. A policy is an entity of kind Cilium:
        </Typography>
        <CodeSnippet
          language="yaml"
          text={`apiVersion: specht-labs.de/v1alpha1
kind: Cilium
metadata:
  name: my-cluster
spec:
  type: policy
  owner: group:platform
  cluster: resource:my-cluster`}
        />
        <Problems diagnostics={overview.orphans} />
      </>
    );
  }
  const errors = policy.diagnostics.filter(d => d.severity === 'error').length;
  const warnings = policy.diagnostics.filter(
    d => d.severity === 'warning',
  ).length;
  return (
    <>
      {!props.policyRef ? (
        <ContentHeader
          title={policy.title ?? policy.name}
          description={policy.description}
        >
          {overview.policies.length > 1 ? (
            <TextField
              select
              size="small"
              variant="outlined"
              value={policy.name}
              onChange={e =>
                update({ policy: e.target.value, endpoint: undefined })
              }
            >
              {overview.policies.map(p => (
                <MenuItem key={p.name} value={p.name}>
                  {p.title ?? p.name}
                </MenuItem>
              ))}
            </TextField>
          ) : null}
          <SupportButton>
            The cluster's network policy, rendered from the catalog: a default
            deny, and an allow for each flow its relations say there is.
          </SupportButton>
        </ContentHeader>
      ) : null}
      <Tabs
        className={classes.tabs}
        value={tab}
        onChange={(_, value) =>
          update({ tab: value === 'overview' ? undefined : value })
        }
        indicatorColor="primary"
        variant="scrollable"
      >
        <Tab value="overview" label="Overview" />
        <Tab
          value="endpoints"
          label={`Endpoints (${policy.endpoints.length})`}
        />
        <Tab value="flows" label="Flows" />
        <Tab value="rules" label={`Rules (${policy.rules.length})`} />
        <Tab
          value="problems"
          label={`Problems${
            errors + warnings ? ` (${errors + warnings})` : ''
          }`}
        />
        <Tab value="file" label="Rendered file" />
      </Tabs>
      {tab === 'overview' ? (
        <OverviewTab
          policy={policy}
          status={overview.publish[policy.entityRef]}
        />
      ) : null}
      {tab === 'endpoints' ? (
        <EndpointsTab
          policy={policy}
          selected={params.get('endpoint') ?? undefined}
          onSelect={ref => update({ endpoint: ref })}
          onShowFile={ref => update({ tab: 'file', endpoint: ref })}
        />
      ) : null}
      {tab === 'flows' ? (
        <FlowsTab
          policy={policy}
          query={params.get('q') ?? ''}
          via={params.get('via') ?? undefined}
          onChange={next => update(next)}
        />
      ) : null}
      {tab === 'rules' ? <RulesTab policy={policy} /> : null}
      {tab === 'problems' ? (
        <Paper variant="outlined">
          <Problems
            diagnostics={[...overview.orphans, ...policy.diagnostics]}
          />
        </Paper>
      ) : null}
      {tab === 'file' ? (
        <FileTab
          policy={policy}
          highlight={params.get('endpoint') ?? undefined}
        />
      ) : null}
    </>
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
