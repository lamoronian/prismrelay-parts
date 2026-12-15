// Daily check: run the YouTube part against a public 24/7 live stream for a short time.
// It uses the same host API as the app (fetch limited to the part's allowHosts, sleep,
// emit, status, capture, log). Exit code 1 means the part looks broken.
//   node tools/check.mjs            live check (needs network)
//   node tools/check.mjs --offline  only load the parts and check their exports
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const offline = process.argv.includes("--offline");
const CHANNEL = process.env.CHECK_YOUTUBE_CHANNEL || "@LofiGirl";
const RUN_MS = Number(process.env.CHECK_RUN_MS || 25000);

class CheckFailed extends Error {}

// Throw instead of process.exit: exiting while fetch sockets are open trips a libuv
// assertion on Windows. main() catches it and lets Node end normally.
function fail(msg) {
  throw new CheckFailed(msg);
}

async function loadPart(id) {
  const dir = join(root, "parts", id);
  const manifest = JSON.parse(readFileSync(join(dir, "part.json"), "utf8"));
  if (manifest.hostApi !== 1) fail(`${id}: hostApi ${manifest.hostApi}`);
  const mod = await import(pathToFileURL(join(dir, manifest.entry)).href);
  return { manifest, mod };
}

function makeHost(allowHosts, cancel) {
  const events = [];
  const statuses = [];
  const cancelled = () => new Error("cancelled");
  const host = {
    async fetch(req) {
      if (cancel.done) throw cancelled();
      let url = new URL(req.url);
      let method = (req.method || "GET").toUpperCase();
      let body = req.body;
      const headers = {};
      for (const [k, v] of Object.entries(req.headers || {})) {
        if (!["cookie", "authorization", "host"].includes(k.toLowerCase()))
          headers[k] = v;
      }
      for (let hop = 0; hop <= 5; hop++) {
        if (url.protocol !== "https:" || !allowHosts.includes(url.hostname)) {
          throw new Error(`許可されていない宛先です: ${url.hostname}`);
        }
        const res = await fetch(url, {
          method,
          headers,
          body,
          redirect: "manual",
          signal: AbortSignal.timeout(30000),
        });
        if (
          res.status >= 300 &&
          res.status < 400 &&
          res.headers.get("location")
        ) {
          url = new URL(res.headers.get("location"), url);
          if ([301, 302, 303].includes(res.status)) {
            method = "GET";
            body = undefined;
          }
          continue;
        }
        const out = {};
        res.headers.forEach((v, k) => (out[k] = v));
        return { status: res.status, headers: out, body: await res.text() };
      }
      throw new Error("リダイレクトが多すぎます");
    },
    sleep(ms) {
      const wait = Math.max(0, Math.min(Number(ms) || 0, 60000));
      return new Promise((resolve, reject) => {
        if (cancel.done) return reject(cancelled());
        const t = setTimeout(() => {
          clearInterval(i);
          resolve(null);
        }, wait);
        const i = setInterval(() => {
          if (cancel.done) {
            clearTimeout(t);
            clearInterval(i);
            reject(cancelled());
          }
        }, 100);
      });
    },
    log(level, msg) {
      console.log(`[part ${level}] ${String(msg).slice(0, 500)}`);
    },
    emit(ev) {
      events.push(ev);
    },
    status(s) {
      statuses.push(s);
    },
    capture() {},
  };
  return { host, events, statuses };
}

// What the live page looked like (no cookies are sent, so nothing private is printed)
async function diagnose(channelId) {
  try {
    const res = await fetch(
      `https://www.youtube.com/channel/${channelId}/live`,
      {
        headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
      },
    );
    const body = await res.text();
    const marks = [
      "ytInitialPlayerResponse",
      "isLiveNow",
      "consent.youtube.com",
      "not a bot",
      "LOGIN_REQUIRED",
      "UNPLAYABLE",
    ];
    console.log(
      `diagnose: status ${res.status}, url ${res.url}, ${body.length} bytes`,
    );
    for (const m of marks) console.log(`diagnose: ${m}: ${body.includes(m)}`);
    const ps =
      /"playabilityStatus":\{"status":"([A-Z_]+)"(?:,"reason":"([^"]{0,120})")?/.exec(
        body,
      );
    if (ps) console.log(`diagnose: playabilityStatus ${ps[1]} ${ps[2] || ""}`);
    if (body.includes("not a bot")) {
      console.log(
        "diagnose: YouTube asked this machine to prove it is not a bot.",
      );
      console.log(
        "diagnose: run this check from a home connection (the app's users connect from one).",
      );
    }
  } catch (e) {
    console.log(`diagnose: fetch failed ${e && e.message}`);
  }
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function main() {
  const ids = readdirSync(join(root, "parts")).sort();
  for (const id of ids) {
    const { mod } = await loadPart(id);
    for (const name of ["resolveChannel", "run"]) {
      if (typeof mod[name] !== "function") fail(`${id}: ${name} is missing`);
    }
    console.log(`loaded ${id}`);
  }
  if (offline) return;

  const { manifest, mod } = await loadPart("youtube");
  const cancel = { done: false };
  const { host, events, statuses } = makeHost(manifest.allowHosts, cancel);

  const resolved = await mod.resolveChannel(host, {
    input: CHANNEL,
    origin: "https://www.youtube.com",
  });
  if (!resolved || !resolved.channelId)
    fail(`resolveChannel: ${JSON.stringify(resolved)}`);
  console.log(`channel ok: ${resolved.channelId}`);

  setTimeout(() => (cancel.done = true), RUN_MS).unref();
  let result;
  try {
    result = await mod.run(host, {
      channelId: resolved.channelId,
      videoUrl: null,
      origin: "https://www.youtube.com",
      loggedIn: false,
      startedAtMs: 0,
    });
  } catch (e) {
    if (String(e && e.message) !== "cancelled")
      fail(`run threw: ${e && e.stack}`);
  }
  if (result) {
    await diagnose(resolved.channelId);
    fail(`run ended early: ${JSON.stringify(result)}`);
  }
  if (!statuses.some((s) => s.phase === "connected")) fail("never connected");
  const comments = events.filter((e) => e.type === "comment");
  if (comments.length === 0) fail("no comments");
  for (const e of events) {
    if (!e.id || !e.ts || Number.isNaN(Date.parse(e.ts)) || !e.data)
      fail(`bad event: ${JSON.stringify(e).slice(0, 300)}`);
  }
  const kinds = {};
  for (const e of events) kinds[e.type] = (kinds[e.type] || 0) + 1;
  console.log(`ok: ${JSON.stringify(kinds)}`);
}

try {
  await main();
} catch (e) {
  console.error(
    `FAILED: ${e instanceof CheckFailed ? e.message : (e && e.stack) || e}`,
  );
  process.exitCode = 1;
}
