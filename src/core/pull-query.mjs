// verify-twin もこの読み取りだけを受け付ける。
export const pullQuery = `query DisplayPulls($owner:String!, $name:String!, $branch:String!) {
  repository(owner:$owner, name:$name) {
    pullRequests(headRefName:$branch, first:20, orderBy:{field:CREATED_AT, direction:DESC}) {
      pageInfo { hasNextPage }
      nodes {
        number title url state isDraft merged body additions deletions changedFiles updatedAt
        headRefName headRefOid headRepository { nameWithOwner }
        commits(last:1) { nodes { commit {
          oid statusCheckRollup {
            state contexts(first:100) {
              pageInfo { hasNextPage }
              nodes {
                __typename
                ... on CheckRun { status conclusion }
                ... on StatusContext { state }
              }
            }
          }
        } } }
      }
    }
  }
}`;
