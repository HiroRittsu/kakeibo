import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const REPO = 'HiroRittsu/kakeibo'
const REPO_ID = 1127482095
const OWNER_ID = 33301907
const OWNER_LOGIN = 'hirorittsu'
const SHA = /^[a-f0-9]{40}$/
const API = 'https://api.github.com'

export const productionBranch = (value) => {
  const branch = value || 'main'
  if (branch !== 'main' && branch !== 'develop') {
    throw new Error('RELEASE_BRANCH must be main or develop')
  }
  return branch
}

export function releaseComment(event, context) {
  const { action, repository, sender, comment, issue } = event ?? {}
  const owner = repository?.owner
  if (context.eventName !== 'issue_comment' || action !== 'created' ||
      context.repository?.toLowerCase() !== REPO.toLowerCase() ||
      repository?.id !== REPO_ID || repository.full_name?.toLowerCase() !== REPO.toLowerCase() ||
      owner?.type !== 'User' || owner.id !== OWNER_ID || owner.login?.toLowerCase() !== OWNER_LOGIN ||
      context.triggeringActor?.toLowerCase() !== OWNER_LOGIN ||
      sender?.type !== 'User' || sender.id !== OWNER_ID || sender.login?.toLowerCase() !== OWNER_LOGIN ||
      comment?.user?.id !== OWNER_ID || comment.author_association !== 'OWNER' ||
      comment.body !== '/release' || !issue?.pull_request ||
      !Number.isSafeInteger(issue.number) || issue.number <= 0) {
    return null
  }
  return issue.number
}

export function reviewedTip(pr, ref, number, branch) {
  if (pr?.number !== number || pr.state !== 'closed' || pr.merged !== true ||
      pr.base?.ref !== branch || pr.base.repo?.id !== REPO_ID || pr.head?.repo?.id !== REPO_ID ||
      typeof pr.merge_commit_sha !== 'string' || !SHA.test(pr.merge_commit_sha)) {
    throw new Error('Release requires a same-repository PR already merged into ' + branch)
  }
  if (ref?.ref !== 'refs/heads/' + branch || ref.object?.type !== 'commit' ||
      ref.object.sha !== pr.merge_commit_sha) {
    throw new Error('The merge is not the current tip of ' + branch)
  }
  return pr.merge_commit_sha
}

export async function resolveRelease(event, context, fetchApi = fetch) {
  const number = releaseComment(event, context)
  if (number === null) return null
  const branch = productionBranch(context.branch)
  if (!context.token) throw new Error('GitHub API token is missing')
  const request = async (path) => {
    const response = await fetchApi(API + '/repos/' + REPO + path, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + context.token,
        'X-GitHub-Api-Version': '2022-11-28',
        'Cache-Control': 'no-cache',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error('GitHub could not verify the PR or branch (HTTP ' + response.status + ')')
    return response.json()
  }

  const pr = await request('/pulls/' + number)
  const ref = await request('/git/ref/heads/' + branch)
  const sha = reviewedTip(pr, ref, number, branch)
  if (context.expectedSha !== undefined &&
      (!SHA.test(context.expectedSha) || context.expectedSha !== sha)) {
    throw new Error('The release commit changed before deployment')
  }
  return { branch, sha }
}

async function main() {
  const mode = process.argv[2]
  if (mode !== 'gate' && mode !== 'verify') throw new Error('Expected gate or verify')
  const result = await resolveRelease(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')), {
    eventName: process.env.GITHUB_EVENT_NAME,
    repository: process.env.GITHUB_REPOSITORY,
    triggeringActor: process.env.GITHUB_TRIGGERING_ACTOR,
    branch: process.env.RELEASE_BRANCH,
    token: process.env.GH_TOKEN,
    expectedSha: mode === 'verify' ? (process.env.RELEASE_SHA ?? '') : undefined,
  })
  if (!result) {
    if (mode === 'verify') throw new Error('The release comment is not authorized')
    console.log('Release comment ignored')
    return
  }
  if (mode === 'gate') appendFileSync(process.env.GITHUB_OUTPUT, 'sha=' + result.sha + '\nbranch=' + result.branch + '\n')
  console.log('Verified merge at the current ' + result.branch + ' tip: ' + result.sha)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
