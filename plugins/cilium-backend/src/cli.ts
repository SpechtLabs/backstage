/* eslint-disable no-console */
/**
 * backstage-cilium-render: renders a cluster's network policies from local
 * catalog checkouts, the way Backstage would, so a change can be checked
 * before it is pushed.
 *
 *   backstage-cilium-render [--policy <name>] [--out <file>] [--json <file>] \
 *     [--flows] <catalog dir>...
 *
 * --out writes the manifests, --json what /api/cilium/overview would serve,
 * --flows lists every flow and why it is allowed.
 *
 * Every catalog dir is read in full (git's tracked and untracked files,
 * ignored ones skipped): each YAML document with a backstage.io or
 * specht-labs.de apiVersion is an entity. The relations the catalog adds are
 * rebuilt from the specs. Exits 1 when the policy has errors, 2 on bad
 * arguments.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { stringifyEntityRef, type Entity } from '@backstage/catalog-model';
import yaml from 'yaml';
import { compileAll, describeFlow, describePeer } from './compile';
import { relate } from './relate';

const ENTITY = /^apiVersion:\s*(backstage\.io|specht-labs\.de)\//m;

function usage(message?: string): never {
  if (message) console.error(message);
  console.error(
    'usage: backstage-cilium-render [--policy <name>] [--out <file>] [--json <file>] [--flows] <catalog dir>...',
  );
  process.exit(2);
}

function filesIn(dir: string): string[] {
  const listed = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard'],
    { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return listed
    .split('\n')
    .filter(f => /\.ya?ml$/.test(f))
    .map(f => path.join(dir, f))
    .filter(f => fs.existsSync(f));
}

function load(dirs: string[]): Entity[] {
  const entities = new Map<string, Entity>();
  for (const dir of dirs) {
    for (const file of filesIn(dir)) {
      const text = fs.readFileSync(file, 'utf8');
      if (!ENTITY.test(text)) continue;
      for (const doc of yaml.parseAllDocuments(text)) {
        if (doc.errors.length) {
          console.warn(
            `skipped a document in ${file}: ${doc.errors[0].message}`,
          );
          continue;
        }
        const entity = doc.toJS() as Entity;
        if (!entity?.kind || !entity.metadata?.name) continue;
        if (!/^(backstage\.io|specht-labs\.de)\//.test(entity.apiVersion ?? ''))
          continue;
        if (entity.kind === 'Location') continue;
        entity.metadata.namespace ??= 'default';
        entity.relations = [];
        const ref = stringifyEntityRef(entity);
        if (entities.has(ref)) {
          console.warn(`${ref} is defined twice; keeping the first (${file})`);
          continue;
        }
        entities.set(ref, entity);
      }
    }
  }
  return [...entities.values()];
}

async function main() {
  const args = process.argv.slice(2);
  // yarn workspace runs scripts in the package's directory.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const at = (p: string) => path.resolve(cwd, p);
  let name: string | undefined;
  let out: string | undefined;
  let json: string | undefined;
  let flows = false;
  const dirs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--policy') name = args[++i];
    else if (args[i] === '--out') out = at(args[++i]);
    else if (args[i] === '--json') json = at(args[++i]);
    else if (args[i] === '--flows') flows = true;
    else if (args[i] === '--help' || args[i] === '-h') usage();
    else dirs.push(at(args[i]));
  }
  if (!dirs.length) usage();
  const notDirs = dirs.filter(
    d => !fs.existsSync(d) || !fs.statSync(d).isDirectory(),
  );
  if (notDirs.length) usage(`not a directory: ${notDirs.join(', ')}`);

  const entities = load(dirs);
  relate(entities);
  const overview = compileAll(entities);
  const policy = name
    ? overview.policies.find(p => p.name === name)
    : overview.policies[0];
  if (!policy) {
    usage(
      `no Cilium policy ${name ?? ''} among ${
        overview.policies.map(p => p.name).join(', ') || 'none'
      }`,
    );
  }
  if (out) fs.writeFileSync(out, policy.text);
  if (json) fs.writeFileSync(json, JSON.stringify(overview, null, 2));

  const enforced = policy.endpoints.filter(e => !e.excluded).length;
  console.log(
    `${policy.title ?? policy.name}: ${entities.length} entities, ${
      policy.endpoints.length
    } endpoints (${enforced} under the default deny), ${
      policy.flows.length
    } flows, ${policy.documents.length} policies, ${
      policy.text.split('\n').length - 1
    } lines${out ? ` -> ${out}` : ''}`,
  );
  for (const e of policy.endpoints) {
    console.log(
      `  ${e.excluded ? '(open) ' : ''}${e.entityRef}  ${e.selectorText}  in ${
        e.ingress.length
      } / out ${e.egress.length}`,
    );
  }
  if (flows) {
    console.log('\nflows:');
    for (const f of policy.flows) {
      if (f.reason.via === 'within') continue;
      console.log(
        `  ${describePeer(f.from)} -> ${describePeer(f.to)} [${
          f.ports.join(', ') || '*'
        }]  ${describeFlow(f)}`,
      );
    }
  }
  const problems = [...overview.orphans, ...policy.diagnostics];
  if (problems.length) console.log('\nproblems:');
  for (const d of problems) {
    console.log(
      `  ${d.severity}: ${d.entityRef ? `${d.entityRef}: ` : ''}${d.message}`,
    );
  }
  const errors = problems.filter(d => d.severity === 'error').length;
  process.exit(errors ? 1 : 0);
}

main().catch(error => {
  console.error(error);
  process.exit(2);
});
