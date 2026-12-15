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

function fail(msg) {
  console.error(`FAILED: ${msg}`);
  process.exit(1);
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
        if (!["cookie", "authorization", "host"].includes(k.toLowerCase())) headers[k] = v;
      }
      for (let hop = 0; hop <= 5; hop++) {
        if (url.protocol !== "https:" || !allowHosts.includes(url.hostname)) {
          throw new Error(`許可されていない宛先です: ${url.hostname}`);
        }
        const res = await fetch(url, { method, headers, body, redirect: "manual" });
        if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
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
    const res = await fetch(`https://www.youtube.com/channel/${channelId}/live`, {
      headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
    });
    const body = await res.text();
    const marks = ["ytInitialPlayerResponse", "isLiveNow", "consent.youtube.com", "not a bot", "LOGIN_REQUIRED", "UNPLAYABLE"];
    console.log(`diagnose: status ${res.status}, url ${res.url}, ${body.length} bytes`);
    for (const m of marks) console.log(`diagnose: ${m}: ${body.includes(m)}`);
    const ps = /"playabilityStatus":\{"status":"([A-Z_]+)"(?:,"reason":"([^"]{0,120})")?/.exec(body);
    if (ps) console.log(`diagnose: playabilityStatus ${ps[1]} ${ps[2] || ""}`);
    const vid =
      /"videoDetails":\{"videoId":"([\w-]{11})"/.exec(body) ||
      /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/.exec(body);
    console.log(`diagnose: videoId in page: ${vid ? vid[1] : "none"}`);
    if (vid) {
      const chat = await fetch(`https://www.youtube.com/live_chat?is_popout=1&v=${vid[1]}`, {
        headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
      });
      const cb = await chat.text();
      console.log(`diagnose: live_chat status ${chat.status}, ${cb.length} bytes, continuation: ${cb.includes('"continuation"')}, not a bot: ${cb.includes("not a bot")}, INNERTUBE_API_KEY: ${cb.includes("INNERTUBE_API_KEY")}`);
    }
  } catch (e) {
    console.log(`diagnose: fetch failed ${e && e.message}`);
  }
}

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ids = readdirSync(join(root, "parts")).sort();
for (const id of ids) {
  const { mod } = await loadPart(id);
  for (const name of ["resolveChannel", "run"]) {
    if (typeof mod[name] !== "function") fail(`${id}: ${name} is missing`);
  }
  console.log(`loaded ${id}`);
}
if (offline) process.exit(0);

const { manifest, mod } = await loadPart("youtube");
const cancel = { done: false };
const { host, events, statuses } = makeHost(manifest.allowHosts, cancel);

const resolved = await mod.resolveChannel(host, { input: CHANNEL, origin: "https://www.youtube.com" });
if (!resolved || !resolved.channelId) fail(`resolveChannel: ${JSON.stringify(resolved)}`);
console.log(`channel ok: ${resolved.channelId}`);

setTimeout(() => (cancel.done = true), RUN_MS);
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
  if (String(e && e.message) !== "cancelled") fail(`run threw: ${e && e.stack}`);
}
if (result) {
  await diagnose(resolved.channelId);
  fail(`run ended early: ${JSON.stringify(result)}`);
}
if (!statuses.some((s) => s.phase === "connected")) fail("never connected");
const comments = events.filter((e) => e.type === "comment");
if (comments.length === 0) fail("no comments");
for (const e of events) {
  if (!e.id || !e.ts || Number.isNaN(Date.parse(e.ts)) || !e.data) fail(`bad event: ${JSON.stringify(e).slice(0, 300)}`);
}
const kinds = {};
for (const e of events) kinds[e.type] = (kinds[e.type] || 0) + 1;
console.log(`ok: ${JSON.stringify(kinds)}`);
process.exit(0);
