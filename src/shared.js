/** What the Durable Object of src/rain.js and the cloud pictures in src/pictures.js share */
export const HOUR_MS = 3600000;
export const PAST_STEP_MS = 600000; // radar echoes and cloud pictures come every 10 minutes
export const PAST_KEEP_MS = 25 * HOUR_MS; // how far back they can be asked for; older ones are deleted
export const TIMEOUT_MS = 20000;
const AGAIN_MS = 1000; // least pause before a Durable Object is asked again, at most twice that
const FILES = "https://cwaopendata.s3.ap-northeast-1.amazonaws.com/";

/** ms -> "2026-12-26T21:50:00+08:00" */
export const iso = (ms) => new Date(ms + 8 * HOUR_MS).toISOString().slice(0, 19) + "+08:00";

/** The time of past echoes or of a past cloud picture as asked for by the page ("2026-12-26T21:50:00+08:00"); null when it is no such time of the last 25 hours */
export function pastTime(text, now = Date.now()) {
  const ms = Date.parse(text);
  return ms % PAST_STEP_MS === 0 && iso(ms) === text && ms <= now && ms >= now - PAST_KEEP_MS ? text : null;
}

/** Waits for a job, but no longer than that; the job goes on */
export const within = (ms, job) => { let timer; return Promise.race([job, new Promise((done) => { timer = setTimeout(done, ms); })]).finally(() => clearTimeout(timer)); };

/** A file of CWA's public bucket; 304 when it still has that ETag. range: the bytes of it to ask for, such as "bytes=0-99" */
export async function cwaPublicFile(path, etag, range) {
  // Without no-store, Cloudflare could hand out a stored copy of a picture for two hours
  const res = await fetch(FILES + path, { headers: { ...(etag && { "If-None-Match": etag }), ...(range && { Range: range }) }, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok && !(etag && res.status === 304)) throw new Error(`${path}: HTTP ${res.status}`);
  return res;
}

/**
 * Asks a Durable Object of the class RainForecast, and once more when it breaks off, which it does for every request at once when the runtime resets it. What it
 * had read by then is kept, so the second try has less to do. The pause gives it time to start, and its random part spreads the requests. An object
 * that is overloaded is left alone, as asking again would add to that.
 * name: which object; region: where to start it when it does not exist yet.
 */
export async function call(env, what, read, { name = "taiwan", region = "apac" } = {}) {
  // A new stub each time, because one that failed stays broken
  const attempt = async () => read(await env.RAIN.get(env.RAIN.idFromName(name), { locationHint: region }).fetch(`https://rain/${what}`));
  try { return await attempt(); } catch (e) {
    if (e && e.overloaded) throw e;
    console.warn({ where: `rain:retry:${what.split("?")[0]}`, message: String((e && e.message) || e) });
    await new Promise((done) => setTimeout(done, AGAIN_MS * (1 + Math.random())));
    return attempt();
  }
}
