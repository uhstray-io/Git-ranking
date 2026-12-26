/**
 * How Git Ranking identifies itself to upstreams (Rising Repos, the GitHub API), e.g.
 * "GitRanking/0.1 (+https://gitranking.com)". Rising Repos refuses some anonymous clients, and
 * GitHub requires a User-Agent on every API request. The site URL comes from PUBLIC_ORIGIN, so
 * the domain is never hardcoded.
 */
export function userAgent(publicOrigin: string): string {
  return `GitRanking/0.1 (+${new URL(publicOrigin).origin})`;
}
