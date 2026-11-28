import type { Entity } from '@backstage/catalog-model';
import { CiliumEntityProcessor } from './processor';

const cilium = (name: string, spec: Record<string, unknown>) =>
  ({
    apiVersion: 'specht-labs.de/v1alpha1',
    kind: 'Cilium',
    metadata: { name, namespace: 'default' },
    spec: { owner: 'group:ops', ...spec },
  } as Entity);

describe('CiliumEntityProcessor', () => {
  const processor = new CiliumEntityProcessor();

  it('validates only its own kind', async () => {
    await expect(
      processor.validateEntityKind({
        apiVersion: 'backstage.io/v1alpha1',
        kind: 'Component',
        metadata: { name: 'x' },
      }),
    ).resolves.toBe(false);
    await expect(
      processor.validateEntityKind(
        cilium('cluster', { type: 'policy', cluster: 'resource:k8s' }),
      ),
    ).resolves.toBe(true);
    await expect(
      processor.validateEntityKind(
        cilium('bad', { type: 'rule', target: 'cilium:cluster', from: ['x'] }),
      ),
    ).rejects.toThrow('Invalid Cilium rule: spec.from: x: needs entity:');
  });

  it('relates a rule to its policy, owner and the entities it names', async () => {
    const emitted: any[] = [];
    await processor.postProcessEntity(
      cilium('scrape', {
        type: 'rule',
        target: 'cilium:cluster',
        from: ['component:alloy'],
        to: ['*', 'entity:kube-apiserver'],
      }),
      { type: 'url', target: 'https://example.com/rules.yaml' },
      r => emitted.push(r),
    );
    expect(
      emitted.map(
        r =>
          `${r.relation.source.kind}:${r.relation.source.name} ${r.relation.type} ${r.relation.target.kind}:${r.relation.target.name}`,
      ),
    ).toEqual([
      'Cilium:scrape ownedBy group:ops',
      'group:ops ownerOf Cilium:scrape',
      'Cilium:scrape partOfPolicy cilium:cluster',
      'cilium:cluster hasPolicyPart Cilium:scrape',
      'Cilium:scrape appliesTo component:alloy',
      'component:alloy ciliumAppliedBy Cilium:scrape',
    ]);
  });
});
