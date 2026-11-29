import { useEffect, useState } from 'react';
import { configApiRef, useApi } from '@backstage/frontend-plugin-api';
import { Link, Progress, ResponseErrorPanel } from '@backstage/core-components';
import {
  githubPullRequestsApiRef,
  type GithubPullRequestsApi,
} from '@roadiehq/backstage-plugin-github-pull-requests';
import {
  Chip,
  List,
  ListItem,
  ListItemText,
  Typography,
  makeStyles,
} from '@material-ui/core';

type GithubSearchPullRequestsDataItem = Awaited<
  ReturnType<GithubPullRequestsApi['searchPullRequest']>
>[number];

const useStyles = makeStyles(theme => ({
  list: { paddingTop: 0 },
  item: { paddingLeft: 0, paddingRight: 0 },
  repo: { color: theme.palette.text.secondary, marginRight: theme.spacing(1) },
  draft: { marginLeft: theme.spacing(1), height: 20 },
}));

/** owner/name from the API's repository URL (…/repos/<owner>/<name>). */
function repoName(item: GithubSearchPullRequestsDataItem): string {
  return item.repositoryUrl.split('/repos/')[1] ?? item.repositoryUrl;
}

/**
 * Open pull requests in the GitHub organization (organization.name in the
 * app config), through the GitHub pull requests plugin's search, with the
 * signed-in user's GitHub token: private repositories show if the user can
 * see them.
 */
export function OpenPullRequests() {
  const classes = useStyles();
  const config = useApi(configApiRef);
  const github = useApi(githubPullRequestsApiRef);
  const org = config.getOptionalString('organization.name') ?? 'SpechtLabs';
  const [items, setItems] = useState<GithubSearchPullRequestsDataItem[]>();
  const [error, setError] = useState<Error>();

  useEffect(() => {
    let cancelled = false;
    github
      .searchPullRequest({
        query: `is:open is:pr org:${org} archived:false sort:created-desc`,
      })
      .then(found => !cancelled && setItems(found))
      .catch(e => !cancelled && setError(e));
    return () => {
      cancelled = true;
    };
  }, [github, org]);

  if (error) return <ResponseErrorPanel error={error} />;
  if (!items) return <Progress />;
  if (items.length === 0) {
    return <Typography>No open pull requests in {org}.</Typography>;
  }
  return (
    <List dense className={classes.list}>
      {items.map(item => (
        <ListItem key={item.id} className={classes.item}>
          <ListItemText
            primary={
              <>
                <span className={classes.repo}>
                  {repoName(item)}#{item.number}
                </span>
                <Link to={item.htmlUrl}>{item.title}</Link>
                {item.draft ? (
                  <Chip label="draft" size="small" className={classes.draft} />
                ) : null}
              </>
            }
            secondary={`${item.user.login ?? 'unknown'}, opened ${
              item.pullRequest.created_at ?? ''
            }`}
          />
        </ListItem>
      ))}
    </List>
  );
}
