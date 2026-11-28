/**
 * The Cilium backend plugin: renders a cluster's network policies from the
 * catalog, serves them under /api/cilium, and publishes them to GitHub.
 *
 * @packageDocumentation
 */
export { ciliumPlugin as default } from './plugin';
export { compileAll, compilePolicy } from './compile';
export { buildGraph } from './graph';
export { relate } from './relate';
