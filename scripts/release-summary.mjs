import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const GIT_SHA = /^[a-f0-9]{40}$/
const WORKER_VERSION = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

export function releaseSummary(output, sha) {
  if (typeof sha !== 'string' || !GIT_SHA.test(sha)) throw new Error('Invalid release Git SHA')

  const deployments = []
  for (const line of output.split('\n')) {
    if (!line.trim()) continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      throw new Error('Wrangler returned invalid deployment output')
    }
    if (entry?.type === 'deploy') deployments.push(entry)
  }

  const [deployment] = deployments
  if (deployments.length !== 1 || deployment.version !== 1 || deployment.worker_name !== 'kakeibo' ||
      typeof deployment.version_id !== 'string' || !WORKER_VERSION.test(deployment.version_id)) {
    throw new Error('Expected one confirmed deployment for the kakeibo Worker')
  }

  return [
    '## Published Worker',
    '',
    '- Git SHA: ' + sha,
    '- Cloudflare Worker version ID: ' + deployment.version_id,
    '',
    'This records publication, not the result of the separate health check.',
    '',
  ].join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { RELEASE_SHA, WRANGLER_OUTPUT_FILE_PATH, GITHUB_STEP_SUMMARY } = process.env
    if (!WRANGLER_OUTPUT_FILE_PATH || !GITHUB_STEP_SUMMARY) throw new Error('Missing release summary paths')
    appendFileSync(GITHUB_STEP_SUMMARY, releaseSummary(readFileSync(WRANGLER_OUTPUT_FILE_PATH, 'utf8'), RELEASE_SHA))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
