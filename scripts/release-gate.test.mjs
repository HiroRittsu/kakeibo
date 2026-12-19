import assert from 'node:assert/strict'
import test from 'node:test'
import { productionBranch, releaseComment, resolveRelease } from './release-gate.mjs'

const owner = { type: 'User', login: 'HiroRittsu', id: 33301907 }
const repo = { id: 1127482095, full_name: 'HiroRittsu/kakeibo', owner }
const sha = 'a'.repeat(40)
const otherSha = 'b'.repeat(40)
const context = { eventName: 'issue_comment', repository: repo.full_name, triggeringActor: owner.login, token: 'test-token' }
const eventFor = (patch = {}) => ({
  action: 'created', repository: repo, sender: owner,
  issue: { number: 42, pull_request: {} },
  comment: { body: '/release', author_association: 'OWNER', user: owner },
  ...patch,
})
const example = (branch = 'main') => ({
  number: 42, state: 'closed', merged: true, merge_commit_sha: sha,
  base: { ref: branch, repo }, head: { repo },
})
const tip = (branch = 'main', commit = sha) =>
  ({ ref: 'refs/heads/' + branch, object: { type: 'commit', sha: commit } })
const mock = (pr, ref, branch = 'main') => async (url, options) => {
  assert.equal(options.redirect, 'error')
  assert.equal(options.headers.Authorization, 'Bearer test-token')
  const target = new URL(url)
  assert.equal(target.origin, 'https://api.github.com')
  if (target.pathname === '/repos/HiroRittsu/kakeibo/pulls/42') return Response.json(pr)
  assert.equal(target.pathname, '/repos/HiroRittsu/kakeibo/git/ref/heads/' + branch)
  return Response.json(ref)
}

test('only the exact new PR comment from the owner is accepted', () => {
  assert.equal(releaseComment(eventFor(), context), 42)
  assert.equal(releaseComment(eventFor({ action: 'edited' }), context), null)
  assert.equal(releaseComment(eventFor({ action: 'deleted' }), context), null)
  assert.equal(releaseComment(eventFor({ issue: { number: 42 } }), context), null)
  assert.equal(releaseComment(eventFor({ issue: { number: '42', pull_request: {} } }), context), null)
  for (const body of ['/Release', '/release ', '/release\n', '/release\nanything']) {
    assert.equal(releaseComment(eventFor({ comment: { ...eventFor().comment, body } }), context), null)
  }
  assert.equal(releaseComment(eventFor({ sender: { ...owner, id: 7 } }), context), null)
  assert.equal(releaseComment(eventFor({ sender: { ...owner, type: 'Bot' } }), context), null)
  assert.equal(releaseComment(eventFor({ comment: { ...eventFor().comment, user: { ...owner, id: 7 } } }), context), null)
  assert.equal(releaseComment(eventFor({ comment: { ...eventFor().comment, author_association: 'MEMBER' } }), context), null)
  assert.equal(releaseComment(eventFor({ repository: { ...repo, id: 7 } }), context), null)
  assert.equal(releaseComment(eventFor(), { ...context, eventName: 'pull_request_review_comment' }), null)
  assert.equal(releaseComment(eventFor(), { ...context, repository: 'someone/kakeibo' }), null)
  assert.equal(releaseComment(eventFor(), { ...context, triggeringActor: 'collaborator' }), null)
})

test('ignoring a request does not query GitHub', async () => {
  assert.equal(await resolveRelease(eventFor({ action: 'edited' }), context, () => assert.fail('Unexpected request')), null)
})

test('only main by default, or an explicit trusted develop setting', async () => {
  assert.equal(productionBranch(), 'main')
  assert.equal(productionBranch(''), 'main')
  assert.equal(productionBranch('develop'), 'develop')
  assert.throws(() => productionBranch('feature/test'), /main or develop/)
  assert.throws(() => productionBranch('Main'), /main or develop/)
  assert.deepEqual(await resolveRelease(eventFor(), context, mock(example(), tip())), { branch: 'main', sha })
  assert.deepEqual(await resolveRelease(eventFor(), { ...context, branch: 'develop' }, mock(example('develop'), tip('develop'), 'develop')), { branch: 'develop', sha })
})

test('open, unmerged, cross-repository and other-target PRs cannot deploy', async () => {
  for (const pr of [
    { ...example(), state: 'open' },
    { ...example(), merged: false },
    { ...example(), head: { repo: { id: 7 } } },
    { ...example(), base: { ref: 'main', repo: { id: 7 } } },
    { ...example(), head: { repo: null } },
    { ...example(), number: 43 },
    { ...example(), merge_commit_sha: 'not-a-commit' },
    example('develop'),
  ]) {
    await assert.rejects(resolveRelease(eventFor(), context, mock(pr, tip())), /already merged/)
  }
})

test('a branch that advanced, wrong ref, or different expected commit cannot deploy', async () => {
  for (const ref of [tip('main', otherSha), tip('develop'), { ...tip(), object: { type: 'tag', sha } }]) {
    await assert.rejects(resolveRelease(eventFor(), context, mock(example(), ref)), /current tip/)
  }
  for (const expectedSha of ['', otherSha]) {
    await assert.rejects(resolveRelease(eventFor(), { ...context, expectedSha }, mock(example(), tip())), /changed before deployment/)
  }
  assert.deepEqual(await resolveRelease(eventFor(), { ...context, expectedSha: sha }, mock(example(), tip())), { branch: 'main', sha })
})

test('missing GitHub token or API lookup failure blocks deployment', async () => {
  await assert.rejects(resolveRelease(eventFor(), { ...context, token: '' }), /token is missing/)
  await assert.rejects(resolveRelease(eventFor(), context, async () => new Response(null, { status: 403 })), /could not verify/)
})
