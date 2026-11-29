import { screen } from '@testing-library/react';
import { configApiRef } from '@backstage/frontend-plugin-api';
import { mockApis, renderInTestApp } from '@backstage/frontend-test-utils';
import { githubPullRequestsApiRef } from '@roadiehq/backstage-plugin-github-pull-requests';
import { OpenPullRequests } from './OpenPullRequests';

const pr = {
  id: 1,
  state: 'open',
  draft: true,
  repositoryUrl: 'https://api.github.com/repos/SpechtLabs/backstage',
  pullRequest: { created_at: '2 hours ago' },
  title: 'feat: a widget',
  number: 42,
  user: { login: 'cedi' },
  comments: 0,
  htmlUrl: 'https://github.com/SpechtLabs/backstage/pull/42',
};

function render(found: unknown[]) {
  const searchPullRequest = jest.fn().mockResolvedValue(found);
  const result = renderInTestApp(<OpenPullRequests />, {
    apis: [
      [githubPullRequestsApiRef, { searchPullRequest } as any],
      [
        configApiRef,
        mockApis.config({ data: { organization: { name: 'SpechtLabs' } } }),
      ],
    ],
  });
  return { searchPullRequest, result };
}

describe('OpenPullRequests', () => {
  it("lists the organization's open pull requests", async () => {
    const { searchPullRequest } = render([pr]);

    const link = await screen.findByRole('link', { name: /feat: a widget/ });
    expect(link).toHaveAttribute('href', pr.htmlUrl);
    expect(screen.getByText('SpechtLabs/backstage#42')).toBeInTheDocument();
    expect(screen.getByText('draft')).toBeInTheDocument();
    expect(screen.getByText('cedi, opened 2 hours ago')).toBeInTheDocument();
    expect(searchPullRequest).toHaveBeenCalledWith({
      query: 'is:open is:pr org:SpechtLabs archived:false sort:created-desc',
    });
  });

  it('says so when there are none', async () => {
    render([]);
    expect(
      await screen.findByText('No open pull requests in SpechtLabs.'),
    ).toBeInTheDocument();
  });
});
