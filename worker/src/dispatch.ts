// Starts the daily train-data build on GitHub at a fixed time.
//
// GitHub's own schedule ran the build 8–14 hours late (it ran at 12:53–18:36 Taipei time instead of 04:20), so the
// site showed the day before's timetable for most of the day. Cloudflare's cron fires on time; at 04:25 Taipei time
// it asks GitHub to run update-data.yml through the API. The workflow is told to stop at once if today's data is
// already built, so a repeated start costs nothing.
//
// Needs the secret GH_DISPATCH_TOKEN: a fine-grained GitHub token for this repository only, with
// "Actions: Read and write". Without it the cron logs a line and does nothing.

export interface DispatchEnv {
  GH_DISPATCH_TOKEN?: string;
  /** owner/repo; defaults to the site's repository. */
  GH_REPO?: string;
}

/** 20:25 UTC = 04:25 Asia/Taipei. Must match the entry in wrangler.toml. */
export const DATA_CRON = '25 20 * * *';
export const WORKFLOW = 'update-data.yml';

type Fetch = typeof fetch;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function dispatchDataUpdate(
  env: DispatchEnv,
  fetchImpl: Fetch = fetch,
  retryDelayMs = 20_000,
): Promise<{ ok: boolean; status?: number; attempts: number; reason?: string }> {
  const token = env.GH_DISPATCH_TOKEN;
  if (!token) return { ok: false, attempts: 0, reason: 'GH_DISPATCH_TOKEN is not set' };
  const repo = env.GH_REPO || 'darwinchentw/taiwan-rail-map';
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`;
  let status = 0;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'taiwan-rail-map-worker',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ref: 'main', inputs: { only_if_stale: 'true' } }),
      });
      status = res.status;
      if (res.status === 204 || res.status === 200) return { ok: true, status, attempts: attempt };
      // A wrong token or workflow won't fix itself; only rate limits and GitHub errors are worth another try
      if (res.status < 500 && res.status !== 429) return { ok: false, status, attempts: attempt, reason: (await res.text()).slice(0, 200) };
    } catch (err) {
      status = 0;
      if (attempt === 3) return { ok: false, attempts: attempt, reason: err instanceof Error ? err.message : String(err) };
    }
    if (attempt < 3) await sleep(retryDelayMs * attempt);
  }
  return { ok: false, status, attempts: 3, reason: 'GitHub did not accept the request' };
}
