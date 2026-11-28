export interface Config {
  /** The Cilium plugin. */
  cilium?: {
    /**
     * The GitHub repositories (owner/name) Backstage may write a policy file
     * to. A Cilium policy entity's spec.publish names where its file goes; a
     * repository missing here isn't written to. Unset: none.
     */
    allowedRepos?: string[];
  };
}
