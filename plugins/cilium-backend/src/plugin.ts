import {
  coreServices,
  createBackendPlugin,
} from '@backstage/backend-plugin-api';
import { stringifyEntityRef, type Entity } from '@backstage/catalog-model';
import {
  DefaultGithubCredentialsProvider,
  ScmIntegrations,
} from '@backstage/integration';
import { catalogServiceRef } from '@backstage/plugin-catalog-node';
import {
  CILIUM_KIND,
  type CompiledOverview,
  type Overview,
  type PublishStatus,
} from '@spechtlabs/backstage-plugin-cilium-common';
import Router from 'express-promise-router';
import { compileAll } from './compile';
import { publishFile } from './publish';
import { pullRequestBody, pullRequestTitle } from './report';

/** What the plugin reads from catalog entities; nothing else is fetched. */
export const CATALOG_FIELDS = [
  'apiVersion',
  'kind',
  'metadata.name',
  'metadata.namespace',
  'metadata.title',
  'metadata.description',
  'metadata.annotations',
  'spec',
  'relations',
];

/**
 * Cilium network policies from the catalog: kind Cilium entities, and the
 * relations and specht-labs.de/cilium-* annotations of Components, APIs and
 * Resources (graph.ts).
 *
 *   GET /api/cilium/overview                          every policy
 *   GET /api/cilium/policies/:namespace/:name/file    one policy's manifests
 *
 * A policy with spec.publish is written to its repository every hour, as a
 * pull request or a push, if cilium.allowedRepos lists the repository.
 */
export const ciliumPlugin = createBackendPlugin({
  pluginId: 'cilium',
  register(env) {
    env.registerInit({
      deps: {
        config: coreServices.rootConfig,
        logger: coreServices.logger,
        auth: coreServices.auth,
        scheduler: coreServices.scheduler,
        httpRouter: coreServices.httpRouter,
        catalog: catalogServiceRef,
      },
      async init({ config, logger, auth, scheduler, httpRouter, catalog }) {
        const baseUrl = config.getOptionalString('app.baseUrl');
        const settings = config.getOptionalConfig('cilium');

        const load = async () => {
          const credentials = await auth.getOwnServiceCredentials();
          const { items } = await catalog.getEntities(
            {
              filter: [
                { kind: CILIUM_KIND },
                { kind: 'Component' },
                { kind: 'API' },
                { kind: 'Resource' },
              ],
              fields: CATALOG_FIELDS,
            },
            { credentials },
          );
          return compileAll(items as Entity[]);
        };

        // The page and the entity cards read this; keep the catalog out of
        // every request.
        let cached:
          | { at: number; compiled: Promise<CompiledOverview> }
          | undefined;
        const current = (maxAgeMs = 60 * 1000) => {
          if (!cached || Date.now() - cached.at > maxAgeMs) {
            const compiled = load();
            cached = { at: Date.now(), compiled };
            compiled.catch(() => {
              if (cached?.compiled === compiled) cached = undefined;
            });
          }
          return cached.compiled;
        };

        // The catalog says where each policy goes (spec.publish); this says
        // which repositories Backstage may write to at all.
        const allowedRepos = new Set(
          (settings?.getOptionalStringArray('allowedRepos') ?? []).map(r =>
            r.toLocaleLowerCase('en-US'),
          ),
        );
        const lastPublish = new Map<string, PublishStatus['last']>();
        const publishing = (compiled: CompiledOverview) =>
          new Map(
            compiled.policies
              .filter(p => p.publish)
              .map((p): [string, PublishStatus] => {
                const spec = p.publish!;
                const status: PublishStatus = {
                  repo: spec.repo,
                  path: spec.path,
                  flow: spec.flow ?? 'pullRequest',
                  branch: spec.branch,
                  pullRequestBranch:
                    spec.pullRequestBranch ?? `backstage/cilium-${p.name}`,
                  last: lastPublish.get(p.entityRef),
                };
                if (!allowedRepos.has(spec.repo.toLocaleLowerCase('en-US'))) {
                  status.problem = `${spec.repo} is not in Backstage's cilium.allowedRepos`;
                } else if (p.diagnostics.some(d => d.severity === 'error')) {
                  status.problem = 'the policy has errors';
                }
                return [p.entityRef, status];
              }),
          );

        const router = Router();
        router.get('/overview', async (_req, res) => {
          const compiled = await current();
          const body: Overview = {
            ...compiled,
            publish: Object.fromEntries(publishing(compiled)),
          };
          res.json(body);
        });
        router.get('/policies/:namespace/:name/file', async (req, res) => {
          const compiled = await current();
          const ref = stringifyEntityRef({
            kind: CILIUM_KIND,
            namespace: req.params.namespace,
            name: req.params.name,
          });
          const policy = compiled.policies.find(p => p.entityRef === ref);
          if (!policy) {
            res.status(404).json({ error: `No Cilium policy ${ref}` });
            return;
          }
          res
            .type('text/yaml')
            .setHeader(
              'content-disposition',
              `inline; filename="${policy.name}.yaml"`,
            )
            .send(policy.text);
        });
        httpRouter.use(router);

        const github = DefaultGithubCredentialsProvider.fromIntegrations(
          ScmIntegrations.fromConfig(config),
        );

        await scheduler.scheduleTask({
          id: 'cilium-publish',
          frequency: { minutes: 60 },
          timeout: { minutes: 5 },
          // Let the catalog settle after a restart before reading it.
          initialDelay: { minutes: 3 },
          fn: async () => {
            const compiled = await current(0);
            for (const [ref, target] of publishing(compiled)) {
              const policy = compiled.policies.find(p => p.entityRef === ref)!;
              if (target.problem) {
                logger.warn(`cilium: not publishing ${ref}: ${target.problem}`);
                continue;
              }
              try {
                const result = await publishFile(
                  github,
                  target,
                  {
                    fileText: policy.text,
                    title: pullRequestTitle(policy),
                    body: pullRequestBody(policy, baseUrl),
                  },
                  logger,
                );
                lastPublish.set(ref, {
                  at: new Date().toISOString(),
                  outcome: result.outcome,
                  url: 'url' in result ? result.url : undefined,
                });
                logger.info(
                  `cilium: ${ref} ${result.outcome}${
                    'url' in result ? ` ${result.url}` : ''
                  }`,
                );
              } catch (error) {
                lastPublish.set(ref, {
                  at: new Date().toISOString(),
                  outcome: 'failed',
                  error: String(error),
                });
                logger.error(
                  `cilium: publishing ${ref} failed`,
                  error as Error,
                );
              }
            }
          },
        });
      },
    });
  },
});
