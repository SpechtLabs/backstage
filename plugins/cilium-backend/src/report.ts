import { parseEntityRef } from '@backstage/catalog-model';
import type { PolicyView } from '@spechtlabs/backstage-plugin-cilium-common';
import { shortRef } from './compile';

export function pullRequestTitle(policy: PolicyView) {
  const policies = policy.documents.length;
  return `feat(cilium): render ${shortRef(
    policy.cluster,
  )} network policies (${policies} policies, ${policy.flows.length} flows)`;
}

/** The pull request's description: what is in the file, and from where. */
export function pullRequestBody(policy: PolicyView, baseUrl?: string) {
  const link = (ref: string) => {
    const { kind, namespace, name } = parseEntityRef(ref);
    const text = `\`${shortRef(ref)}\``;
    return baseUrl
      ? `[${text}](${baseUrl}/catalog/${namespace}/${kind.toLocaleLowerCase(
          'en-US',
        )}/${name})`
      : text;
  };
  const count = (via: string) =>
    policy.flows.filter(f => f.reason.via === via).length;
  const lines = [
    `The network policies for ${link(
      policy.cluster,
    )}, as Backstage renders them from ${link(
      policy.entityRef,
    )} and the catalog's relations: a default deny${
      policy.defaultDeny.exclude.length
        ? ` (outside ${policy.defaultDeny.exclude
            .map(n => `\`${n}\``)
            .join(', ')})`
        : ''
    }, and one policy per Component or Resource that allows its flows.`,
    '',
    '| Flows from | Count |',
    '|---|---:|',
    `| consumesApi | ${count('consumesApi')} |`,
    `| dependsOn | ${count('dependsOn')} |`,
    `| specht-labs.de/cilium-allow | ${count('allow')} |`,
    `| metrics scraping | ${count('metrics')} |`,
    `| rule entities | ${count('rule')} |`,
    `| within an endpoint | ${count('within')} |`,
    '',
  ];
  const problems = policy.diagnostics.filter(d => d.severity !== 'info');
  if (problems.length) {
    lines.push('### Problems', '');
    for (const d of problems) {
      lines.push(
        `- ${d.severity === 'error' ? '**Error**' : 'Warning'}: ${
          d.entityRef ? `${link(d.entityRef)}: ` : ''
        }${d.message}`,
      );
    }
    lines.push('');
  }
  lines.push(
    'Change the catalog, not this file: Backstage keeps this pull request up to date.',
  );
  return lines.join('\n');
}
