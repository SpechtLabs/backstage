/**
 * Kubernetes label selectors, as backstage.io/kubernetes-label-selector
 * writes them (`app=x,tier!=db,env in (a,b),!legacy`), and as Cilium's
 * endpointSelector has them (matchLabels, matchExpressions).
 */
export interface LabelSelector {
  matchLabels?: Record<string, string>;
  matchExpressions?: Array<{
    key: string;
    operator: 'In' | 'NotIn' | 'Exists' | 'DoesNotExist';
    values?: string[];
  }>;
}

const KEY =
  /^([a-z0-9]([-a-z0-9.]*[a-z0-9])?\/)?[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/;
const VALUE = /^([A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?)?$/;

/** Splits on the commas that are not inside `in (…)`. */
function requirements(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) {
      out.push(current);
      current = '';
    } else current += char;
  }
  out.push(current);
  return out.map(s => s.trim()).filter(Boolean);
}

/** The selector, or what is wrong with it. */
export function parseLabelSelector(
  text: string,
): { selector: LabelSelector } | { error: string } {
  const selector: LabelSelector = {};
  const labels: Record<string, string> = {};
  const expressions: NonNullable<LabelSelector['matchExpressions']> = [];
  for (const requirement of requirements(text)) {
    let match = /^(\S+)\s+(in|notin)\s+\((.*)\)$/.exec(requirement);
    if (match) {
      const values = match[3]
        .split(',')
        .map(v => v.trim())
        .filter(Boolean);
      if (!KEY.test(match[1]) || !values.every(v => VALUE.test(v))) {
        return { error: `not a label requirement: ${requirement}` };
      }
      expressions.push({
        key: match[1],
        operator: match[2] === 'in' ? 'In' : 'NotIn',
        values,
      });
      continue;
    }
    match = /^(\S+?)\s*(==|!=|=)\s*(\S*)$/.exec(requirement);
    if (match) {
      if (!KEY.test(match[1]) || !VALUE.test(match[3])) {
        return { error: `not a label requirement: ${requirement}` };
      }
      if (match[2] === '!=') {
        expressions.push({
          key: match[1],
          operator: 'NotIn',
          values: [match[3]],
        });
      } else if (match[1] in labels && labels[match[1]] !== match[3]) {
        return { error: `${match[1]} can't equal two values` };
      } else labels[match[1]] = match[3];
      continue;
    }
    match = /^(!?)(\S+)$/.exec(requirement);
    if (match && KEY.test(match[2])) {
      expressions.push({
        key: match[2],
        operator: match[1] ? 'DoesNotExist' : 'Exists',
      });
      continue;
    }
    return { error: `not a label requirement: ${requirement}` };
  }
  if (Object.keys(labels).length) selector.matchLabels = labels;
  if (expressions.length) selector.matchExpressions = expressions;
  return { selector };
}

/** Back to the string form, for display. */
export function formatLabelSelector(selector: LabelSelector): string {
  const parts = Object.entries(selector.matchLabels ?? {}).map(
    ([k, v]) => `${k}=${v}`,
  );
  for (const e of selector.matchExpressions ?? []) {
    if (e.operator === 'Exists') parts.push(e.key);
    else if (e.operator === 'DoesNotExist') parts.push(`!${e.key}`);
    else if (e.operator === 'NotIn' && e.values?.length === 1)
      parts.push(`${e.key}!=${e.values[0]}`);
    else
      parts.push(
        `${e.key} ${e.operator === 'In' ? 'in' : 'notin'} (${(
          e.values ?? []
        ).join(',')})`,
      );
  }
  return parts.join(',');
}
