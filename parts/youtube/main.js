/**
 * YouTube Live Chat Parser for PrismRelay
 * Pure ES2020 module - no imports, no Node/DOM APIs
 * Runs in QuickJS environment
 */

// Helper: convert ARGB integer to #rrggbb hex (ignore alpha)
// YouTube uses 32-bit ARGB where alpha is in the highest 8 bits
export function argbToHex(argb) {
  if (typeof argb !== "number" || !Number.isFinite(argb)) return null;
  // Treat as unsigned 32-bit
  const u32 = argb >>> 0;
  const r = (u32 >>> 16) & 0xff;
  const g = (u32 >>> 8) & 0xff;
  const b = u32 & 0xff;
  const toHex = (n) => n.toString(16).padStart(2, "0");
  return "#" + toHex(r) + toHex(g) + toHex(b);
}

// Helper: get largest thumbnail URL from thumbnails array
function getLargestThumbnail(thumbnails) {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return null;
  let best = null;
  let bestArea = -1;
  for (const t of thumbnails) {
    const w = t.width || 0;
    const h = t.height || 0;
    const area = w * h;
    if (area > bestArea && t.url) {
      bestArea = area;
      best = t.url;
    }
  }
  if (best && best.startsWith("//")) return "https:" + best;
  return best;
}

// Helper: extract text from runs array (joins all text)
function getTextFromRuns(runs) {
  if (!Array.isArray(runs)) return "";
  return runs.map((r) => r.text || "").join("");
}

// Helper: parse amount from text like "¥1,000", "$5.00", "CA$5.00", "PHP 100.00"
export function parseAmount(text) {
  if (!text || typeof text !== "string") return { amount: 0, currency: "XXX" };
  const s = text
    .replace(/\u00a0/g, " ")
    .replace(/,/g, "")
    .trim();

  // Currency symbols (longest first)
  const symbols = [
    { sym: "CA$", cur: "CAD" },
    { sym: "A$", cur: "AUD" },
    { sym: "NT$", cur: "TWD" },
    { sym: "HK$", cur: "HKD" },
    { sym: "MX$", cur: "MXN" },
    { sym: "R$", cur: "BRL" },
    { sym: "NZ$", cur: "NZD" },
    { sym: "$", cur: "USD" },
    { sym: "¥", cur: "JPY" },
    { sym: "￥", cur: "JPY" },
    { sym: "£", cur: "GBP" },
    { sym: "€", cur: "EUR" },
    { sym: "₩", cur: "KRW" },
    { sym: "₹", cur: "INR" },
    { sym: "₱", cur: "PHP" },
  ];

  let currency = "XXX";
  let amountStr = s;

  // Check for symbol prefix
  for (const { sym, cur } of symbols) {
    if (s.startsWith(sym)) {
      currency = cur;
      amountStr = s.slice(sym.length).trim();
      break;
    }
  }

  // Check for ISO code prefix (3 uppercase letters + space)
  if (currency === "XXX") {
    const isoMatch = s.match(/^([A-Z]{3})\s+/);
    if (isoMatch) {
      currency = isoMatch[1];
      amountStr = s.slice(isoMatch[0].length).trim();
    }
  }

  // Extract number (first decimal number found)
  const numMatch = amountStr.match(/(\d+(?:\.\d+)?)/);
  const amount = numMatch ? parseFloat(numMatch[1]) : 0;

  return { amount, currency };
}

// Helper: build author from renderer
function buildAuthor(item) {
  const authorName = item.authorName?.simpleText || "";
  const authorExternalChannelId = item.authorExternalChannelId || "";
  const authorPhoto = item.authorPhoto?.thumbnails || [];
  const avatarUrl = getLargestThumbnail(authorPhoto);

  const badges = [];
  const roles = {
    owner: false,
    moderator: false,
    member: false,
    verified: false,
    subscriber: false,
  };

  const authorBadges = item.authorBadges || [];
  for (const badgeWrapper of authorBadges) {
    const badge = badgeWrapper.liveChatAuthorBadgeRenderer;
    if (!badge) continue;

    const tooltip = badge.tooltip || "";
    const iconType = badge.icon?.iconType;

    if (iconType === "OWNER") {
      badges.push({ id: "owner", label: tooltip, imageUrl: null });
      roles.owner = true;
    } else if (iconType === "MODERATOR") {
      badges.push({ id: "moderator", label: tooltip, imageUrl: null });
      roles.moderator = true;
    } else if (iconType === "VERIFIED") {
      badges.push({ id: "verified", label: tooltip, imageUrl: null });
      roles.verified = true;
    } else if (badge.customThumbnail) {
      const imgUrl = getLargestThumbnail(
        badge.customThumbnail.thumbnails || [],
      );
      badges.push({ id: "member", label: tooltip, imageUrl: imgUrl });
      roles.member = true;
    }
    // Unknown badges skipped
  }

  return {
    id: authorExternalChannelId,
    name: authorName,
    avatarUrl,
    badges,
    roles,
    visitCount: 0,
  };
}

// Helper: parse message runs into MessagePart[]
function parseMessageRuns(runs) {
  if (!Array.isArray(runs)) return [];
  const parts = [];

  for (const run of runs) {
    if (run.text !== undefined) {
      // Text or link
      let url = null;
      if (run.navigationEndpoint?.urlEndpoint?.url) {
        url = run.navigationEndpoint.urlEndpoint.url;
        // Handle YouTube redirect URLs
        if (url.startsWith("https://www.youtube.com/redirect?")) {
          // Parse q parameter manually
          const qIdx = url.indexOf("q=");
          if (qIdx >= 0) {
            let qVal = url.slice(qIdx + 2);
            const ampIdx = qVal.indexOf("&");
            if (ampIdx >= 0) qVal = qVal.slice(0, ampIdx);
            try {
              url = decodeURIComponent(qVal);
            } catch (_) {
              // Keep original if decode fails
            }
          }
        }
      }

      if (url) {
        parts.push({ type: "link", text: run.text, url });
      } else {
        parts.push({ type: "text", text: run.text });
      }
    } else if (run.emoji) {
      const emoji = run.emoji;
      if (emoji.isCustomEmoji) {
        const shortcuts = emoji.shortcuts || [];
        const text = shortcuts[0] || emoji.emojiId || "";
        const imgUrl = getLargestThumbnail(emoji.image?.thumbnails || []);
        parts.push({ type: "emoji", text, imageUrl: imgUrl });
      } else {
        parts.push({ type: "text", text: emoji.emojiId || "" });
      }
    }
  }

  // Merge adjacent text parts
  const merged = [];
  for (const part of parts) {
    if (
      part.type === "text" &&
      merged.length > 0 &&
      merged[merged.length - 1].type === "text"
    ) {
      merged[merged.length - 1].text += part.text;
    } else {
      merged.push(part);
    }
  }
  return merged;
}

// Helper: get text from message (joins all parts)
function getMessageText(parts) {
  return parts.map((p) => p.text).join("");
}

// Main export: parseChatActions
export function parseChatActions(actions, options = {}) {
  const startedAtMs = options.startedAtMs || 0;
  const events = [];
  let skipped = 0;

  for (const action of actions || []) {
    const addChatItem = action.addChatItemAction;
    if (!addChatItem) continue; // Only process addChatItemAction

    const item = addChatItem.item;
    if (!item) continue;

    // Find the renderer (first key that ends with "Renderer")
    let rendererName = null;
    let renderer = null;
    for (const key of Object.keys(item)) {
      if (key.endsWith("Renderer")) {
        rendererName = key;
        renderer = item[key];
        break;
      }
    }
    if (!rendererName || !renderer) continue;

    // Check timestamp
    const timestampUsec = renderer.timestampUsec;
    if (timestampUsec !== undefined) {
      const tsMs = Math.floor(Number(timestampUsec) / 1000);
      if (startedAtMs > 0 && tsMs < startedAtMs) {
        skipped++;
        continue;
      }
    }

    const id = renderer.id || "";
    const ts = timestampUsec
      ? new Date(Number(timestampUsec) / 1000).toISOString()
      : new Date(0).toISOString();

    let event = null;

    switch (rendererName) {
      case "liveChatTextMessageRenderer": {
        const author = buildAuthor(renderer);
        const runs = renderer.message?.runs || [];
        const parts = parseMessageRuns(runs);
        const text = getMessageText(parts);

        event = {
          type: "comment",
          id,
          ts,
          data: {
            author,
            parts,
            text,
            isFirstTimeToday: false,
            isFirstTimeEver: false,
          },
        };
        break;
      }

      case "liveChatPaidMessageRenderer": {
        const author = buildAuthor(renderer);
        const purchaseAmountText =
          renderer.purchaseAmountText?.simpleText || "";
        const money = parseAmount(purchaseAmountText);
        const bodyBackgroundColor = renderer.bodyBackgroundColor;
        const tierColor = bodyBackgroundColor
          ? argbToHex(bodyBackgroundColor)
          : null;

        // Message may be missing
        const runs = renderer.message?.runs || [];
        const parts = parseMessageRuns(runs);
        const text = getMessageText(parts);

        event = {
          type: "gift",
          id,
          ts,
          data: {
            author,
            kind: "superchat",
            money: {
              amount: money.amount,
              currency: money.currency,
              display: purchaseAmountText,
              jpy: money.currency === "JPY" ? money.amount : null,
              tierColor,
            },
            parts,
            text,
            sticker: null,
          },
        };
        break;
      }

      case "liveChatPaidStickerRenderer": {
        const author = buildAuthor(renderer);
        const purchaseAmountText =
          renderer.purchaseAmountText?.simpleText || "";
        const money = parseAmount(purchaseAmountText);
        const backgroundColor = renderer.backgroundColor;
        const tierColor = backgroundColor ? argbToHex(backgroundColor) : null;

        // Sticker info
        let sticker = null;
        const stickerData = renderer.sticker;
        if (stickerData) {
          const label =
            stickerData.accessibility?.accessibilityData?.label || "";
          const imgUrl = getLargestThumbnail(stickerData.thumbnails || []);
          sticker = { id: label, label, imageUrl: imgUrl };
        }

        event = {
          type: "gift",
          id,
          ts,
          data: {
            author,
            kind: "supersticker",
            money: {
              amount: money.amount,
              currency: money.currency,
              display: purchaseAmountText,
              jpy: money.currency === "JPY" ? money.amount : null,
              tierColor,
            },
            parts: [],
            text: "",
            sticker,
          },
        };
        break;
      }

      case "liveChatMembershipItemRenderer": {
        const author = buildAuthor(renderer);

        if (renderer.headerPrimaryText) {
          // Milestone
          const headerText = getTextFromRuns(
            renderer.headerPrimaryText?.runs || [],
          );
          const monthsMatch = headerText.match(/(\d+)/);
          const months = monthsMatch ? parseInt(monthsMatch[1], 10) : null;

          const tier =
            getTextFromRuns(renderer.headerSubtext?.runs || []) || null;

          event = {
            type: "membership",
            id,
            ts,
            data: {
              author,
              kind: "milestone",
              tier,
              months,
              giftCount: null,
              recipient: null,
            },
          };
        } else {
          // Join
          let tier = null;
          const subtextRuns = renderer.headerSubtext?.runs || [];
          if (subtextRuns.length === 3) {
            const first = subtextRuns[0]?.text || "";
            if (first.startsWith("Welcome to")) {
              tier = subtextRuns[1]?.text || null;
            }
          }

          event = {
            type: "membership",
            id,
            ts,
            data: {
              author,
              kind: "join",
              tier,
              months: null,
              giftCount: null,
              recipient: null,
            },
          };
        }
        break;
      }

      case "liveChatSponsorshipsGiftPurchaseAnnouncementRenderer": {
        // Author is in header.liveChatSponsorshipsHeaderRenderer
        const header = renderer.header?.liveChatSponsorshipsHeaderRenderer;
        if (!header) break;

        const author = buildAuthor(header);
        // Override id with outer authorExternalChannelId
        author.id = renderer.authorExternalChannelId || author.id;

        const primaryText = getTextFromRuns(header.primaryText?.runs || []);
        const giftCountMatch = primaryText.match(/(\d+)/);
        const giftCount = giftCountMatch
          ? parseInt(giftCountMatch[1], 10)
          : null;

        event = {
          type: "membership",
          id,
          ts,
          data: {
            author,
            kind: "giftPurchase",
            tier: null,
            months: null,
            giftCount,
            recipient: null,
          },
        };
        break;
      }

      case "liveChatSponsorshipsGiftRedemptionAnnouncementRenderer": {
        // Author is the person who received the gift
        const header = renderer.header?.liveChatSponsorshipsHeaderRenderer;
        if (!header) break;

        const author = buildAuthor(header);
        author.id = renderer.authorExternalChannelId || author.id;

        event = {
          type: "membership",
          id,
          ts,
          data: {
            author,
            kind: "giftReceived",
            tier: null,
            months: null,
            giftCount: null,
            recipient: null,
          },
        };
        break;
      }

      default:
        // Unknown renderer - skip
        continue;
    }

    if (event) {
      events.push(event);
    }
  }

  return { events, skipped };
}

// Extract JSON from HTML using brace matching
function extractJsonFromHtml(html, marker) {
  // Try to find the marker followed by = and {
  const patterns = [
    marker + " = ",
    marker + "=",
    marker + ":",
    'window["' + marker + '"] = ',
  ];

  let idx = -1;
  let usedPattern = "";
  for (const p of patterns) {
    const i = html.indexOf(p);
    if (i !== -1) {
      idx = i;
      usedPattern = p;
      break;
    }
  }
  if (idx === -1) return null;

  let i = idx + usedPattern.length;
  // Skip whitespace
  while (i < html.length && /\s/.test(html[i])) i++;

  if (i >= html.length || html[i] !== "{") return null;

  let depth = 0;
  let inString = false;
  let escape = false;
  let start = i;

  for (; i < html.length; i++) {
    const ch = html[i];

    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else {
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          const jsonStr = html.slice(start, i + 1);
          try {
            return JSON.parse(jsonStr);
          } catch (_) {
            return null;
          }
        }
      }
    }
  }
  return null;
}

// Extract channel info from HTML
export function extractChannelInfo(html) {
  const ytInitialData = extractJsonFromHtml(html, "ytInitialData");
  if (!ytInitialData) return null;

  const meta = ytInitialData.metadata?.channelMetadataRenderer;
  if (!meta) return null;

  const channelId = meta.externalId || null;
  const title = meta.title || "";
  const avatarUrl = getLargestThumbnail(meta.avatar?.thumbnails || []);

  if (!channelId) return null;

  return { channelId, title, avatarUrl };
}

// Parse viewers from updated_metadata response
export function parseViewers(json) {
  if (!json || !Array.isArray(json.actions)) return null;

  for (const action of json.actions) {
    const updateViewership = action.updateViewershipAction;
    if (!updateViewership) continue;

    const vcr = updateViewership.viewCount?.videoViewCountRenderer;
    if (!vcr) continue;

    // Prefer originalViewCount
    if (vcr.originalViewCount) {
      const n = parseInt(vcr.originalViewCount.replace(/,/g, ""), 10);
      if (!isNaN(n)) return n;
    }

    // Fallback to viewCount.simpleText or runs
    let text = vcr.viewCount?.simpleText || "";
    if (!text && Array.isArray(vcr.viewCount?.runs)) {
      text = vcr.viewCount.runs.map((r) => r.text || "").join("");
    }

    const digits = text.replace(/[^\d]/g, "");
    const n = parseInt(digits, 10);
    if (!isNaN(n)) return n;
  }
  return null;
}

// Extract video ID from URL or bare ID
export function videoIdFromUrl(text) {
  if (!text || typeof text !== "string") return null;
  const s = text.trim();

  // Bare 11-char ID
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;

  // youtube.com/watch?v=ID
  let match = s.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  if (match) return match[1];

  // youtu.be/ID
  match = s.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (match) return match[1];

  // youtube.com/live/ID
  match = s.match(/youtube\.com\/live\/([A-Za-z0-9_-]{11})/);
  if (match) return match[1];

  // m.youtube.com/watch?v=ID
  match = s.match(/m\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})/);
  if (match) return match[1];

  return null;
}

// Main extractWatchConfig
export function extractWatchConfig(html) {
  if (!html || typeof html !== "string") return null;

  // Extract ytcfg for apiKey and clientVersion
  let apiKey = null;
  let clientVersion = null;

  // Try ytcfg.set({...})
  const ytcfgMatch = html.match(/ytcfg\.set\((\{[\s\S]*?\})\);/);
  if (ytcfgMatch) {
    try {
      const ytcfg = JSON.parse(ytcfgMatch[1]);
      apiKey = ytcfg.INNERTUBE_API_KEY || null;
      clientVersion =
        ytcfg.INNERTUBE_CLIENT_VERSION ||
        ytcfg.INNERTUBE_CONTEXT_CLIENT_VERSION ||
        null;
    } catch (_) {}
  }

  // Also try ytcfg.set with variable assignment
  if (!apiKey) {
    const ytcfgVarMatch = html.match(/var ytcfg\s*=\s*(\{[\s\S]*?\});/);
    if (ytcfgVarMatch) {
      try {
        const ytcfg = JSON.parse(ytcfgVarMatch[1]);
        apiKey = ytcfg.INNERTUBE_API_KEY || null;
        clientVersion =
          ytcfg.INNERTUBE_CLIENT_VERSION ||
          ytcfg.INNERTUBE_CONTEXT_CLIENT_VERSION ||
          null;
      } catch (_) {}
    }
  }

  // Extract ytInitialPlayerResponse
  const playerResponse = extractJsonFromHtml(html, "ytInitialPlayerResponse");

  let videoId = null;
  let title = null;
  let isLive = false;
  let isUpcoming = false;
  let membersOnly = false;

  if (playerResponse) {
    videoId = playerResponse.videoDetails?.videoId || null;
    title = playerResponse.videoDetails?.title || null;
    isLive = playerResponse.videoDetails?.isLive === true;
    isUpcoming = playerResponse.videoDetails?.isUpcoming === true;

    const playability = playerResponse.playabilityStatus;
    if (playability && playability.status !== "OK") {
      const reason = JSON.stringify(playability).toLowerCase();
      if (reason.includes("member")) membersOnly = true;
    }
  }

  // Extract ytInitialData
  const initialData = extractJsonFromHtml(html, "ytInitialData");

  let continuation = null;
  let allChatContinuation = null;

  if (initialData) {
    const liveChatRenderer =
      initialData.contents?.twoColumnWatchNextResults?.conversationBar
        ?.liveChatRenderer;

    if (liveChatRenderer) {
      // Get main continuation
      const continuations = liveChatRenderer.continuations || [];
      for (const cont of continuations) {
        const c =
          cont.reloadContinuationData?.continuation ||
          cont.invalidationContinuationData?.continuation ||
          cont.timedContinuationData?.continuation;
        if (c) {
          continuation = c;
          break;
        }
      }

      // 「上位のチャット」と「チャット（すべて）」の切り替え。表示の言葉は言語で変わるので、
      // 並び順（すべてのチャットが最後）で選ぶ
      const subMenu =
        liveChatRenderer.header?.liveChatHeaderRenderer?.viewSelector
          ?.sortFilterSubMenuRenderer?.subMenuItems || [];
      if (subMenu.length >= 2) {
        const last = subMenu[subMenu.length - 1];
        allChatContinuation =
          last?.continuation?.reloadContinuationData?.continuation || null;
      }
    }

    // Fallback videoId from initialData
    if (!videoId) {
      videoId = initialData.videoDetails?.videoId || null;
    }
  }

  if (!playerResponse && !initialData) return null;

  return {
    apiKey,
    clientVersion,
    continuation,
    allChatContinuation,
    videoId,
    title,
    isLive,
    isUpcoming,
    membersOnly,
  };
}

// ---------------------------------------------------------------------------
// 取得（本体から呼ばれる）。通信は host.fetch だけを使う。
// ---------------------------------------------------------------------------

/** 連続で失敗したらあきらめる回数 */
const MAX_FAILURES = 10;
/** 視聴者数を取り直す間隔 */
const VIEWERS_INTERVAL_MS = 30000;
/** 同じコメントを二度出さないために覚えておく数 */
const SEEN_LIMIT = 5000;
/** 返事の言葉（固定の英語表示を読むところがあるため en にそろえる） */
const HL = "en";

function innertubeContext(clientVersion) {
  return {
    client: {
      clientName: "WEB",
      clientVersion: clientVersion || "2.20240101.00.00",
      hl: HL,
    },
  };
}

/** 入力（@ハンドル、チャンネル URL、チャンネル ID）から、YouTube 上のパスを作る */
export function channelPath(input) {
  const s = String(input || "").trim();
  if (/^@[^\s/?#]+$/.test(s)) return "/" + s;
  if (/^UC[A-Za-z0-9_-]{22}$/.test(s)) return "/channel/" + s;
  const m = s.match(/^https?:\/\/(?:www\.|m\.)?youtube\.com(\/[^?#]*)?/i);
  if (!m) return null;
  const segs = (m[1] || "").split("/").filter((x) => x.length > 0);
  if (segs.length >= 1 && /^@[^\s/?#]+$/.test(segs[0])) return "/" + segs[0];
  if (
    segs.length >= 2 &&
    segs[0] === "channel" &&
    /^UC[A-Za-z0-9_-]{22}$/.test(segs[1])
  ) {
    return "/channel/" + segs[1];
  }
  if (segs.length >= 2 && (segs[0] === "c" || segs[0] === "user"))
    return "/" + segs[0] + "/" + segs[1];
  return null;
}

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function pageHeaders() {
  return { "accept-language": HL, "user-agent": USER_AGENT };
}

/**
 * チャット欄だけのページ（/live_chat）から、すべてのチャットの続きの token を読む。
 * 視聴ページの切り替えメニューの token は短い仮のもので、そのままでは使えない。
 */
export function extractChatPageContinuation(html) {
  if (!html || typeof html !== "string") return null;
  const data = extractJsonFromHtml(html, "ytInitialData");
  const lcr = data && data.contents && data.contents.liveChatRenderer;
  if (!lcr) return null;
  const items =
    lcr.header?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer
      ?.subMenuItems || [];
  // 「上位のチャット」と「チャット（すべて）」。表示の言葉は言語で変わるので並び順（最後）で選ぶ
  if (items.length >= 2) {
    const c =
      items[items.length - 1]?.continuation?.reloadContinuationData
        ?.continuation;
    if (c) return c;
  }
  for (const cont of lcr.continuations || []) {
    const c =
      cont.reloadContinuationData?.continuation ||
      cont.invalidationContinuationData?.continuation ||
      cont.timedContinuationData?.continuation;
    if (c) return c;
  }
  return null;
}

/** すべてのチャットの token。取れなければ null（その時は視聴ページの token を使う） */
async function allChatToken(host, origin, videoId, auth) {
  try {
    const res = await host.fetch({
      url: origin + "/live_chat?is_popout=1&v=" + encodeURIComponent(videoId),
      headers: pageHeaders(),
      auth,
    });
    if (res.status !== 200) return null;
    return extractChatPageContinuation(res.body);
  } catch (e) {
    if (String((e && e.message) || e) === "cancelled") throw e;
    return null;
  }
}

/** チャンネルを調べる。見つからなければ { error: "notFound" } */
export async function resolveChannel(host, args) {
  const path = channelPath(args.input);
  if (!path) return { error: "notFound" };
  const res = await host.fetch({
    url: args.origin + path,
    headers: pageHeaders(),
  });
  if (res.status === 404) return { error: "notFound" };
  if (res.status !== 200) throw new Error("channel page status " + res.status);
  const info = extractChannelInfo(res.body);
  if (!info) return { error: "notFound" };
  return info;
}

function nextContinuation(lcc) {
  const list = Array.isArray(lcc.continuations) ? lcc.continuations : [];
  for (const c of list) {
    const d =
      c.invalidationContinuationData ||
      c.timedContinuationData ||
      c.reloadContinuationData;
    if (d && d.continuation) {
      return { token: d.continuation, timeoutMs: Number(d.timeoutMs) || 0 };
    }
  }
  return null;
}

async function fetchViewers(host, origin, cfg, auth) {
  const url =
    origin +
    "/youtubei/v1/updated_metadata?prettyPrint=false" +
    (cfg.apiKey ? "&key=" + encodeURIComponent(cfg.apiKey) : "");
  const res = await host.fetch({
    url,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      context: innertubeContext(cfg.clientVersion),
      videoId: cfg.videoId,
    }),
    auth,
  });
  if (res.status !== 200) return null;
  try {
    return parseViewers(JSON.parse(res.body));
  } catch (_) {
    return null;
  }
}

/**
 * 配信を見つけて、終わるまでチャットを取り続ける。
 * 戻り値の result: "notLive" | "loginRequired" | "ended" | "failed"
 */
export async function run(host, args) {
  const origin = args.origin;
  const auth = args.loggedIn === true;
  const backoffMs = Number(args.backoffMs) > 0 ? Number(args.backoffMs) : 1000;

  let pageUrl;
  if (args.videoUrl) {
    const id = videoIdFromUrl(args.videoUrl);
    if (!id) return { result: "notLive" };
    pageUrl = origin + "/watch?v=" + id;
  } else {
    pageUrl =
      origin + "/channel/" + encodeURIComponent(args.channelId) + "/live";
  }

  let page;
  try {
    page = await host.fetch({ url: pageUrl, headers: pageHeaders(), auth });
  } catch (e) {
    if (String((e && e.message) || e) === "cancelled") throw e;
    host.log("warn", "watch page failed: " + String((e && e.message) || e));
    return { result: "failed" };
  }
  if (page.status === 404) return { result: "notLive" };
  if (page.status !== 200) {
    host.log("warn", "watch page status " + page.status);
    return { result: "failed" };
  }
  const cfg = extractWatchConfig(page.body);
  if (!cfg || !cfg.videoId || !(cfg.isLive || cfg.isUpcoming))
    return { result: "notLive" };
  if (cfg.membersOnly && !auth) return { result: "loginRequired" };
  let token =
    (await allChatToken(host, origin, cfg.videoId, auth)) || cfg.continuation;
  if (!token) return { result: "notLive" };

  const connected = {
    phase: "connected",
    videoId: cfg.videoId,
    title: cfg.title || "",
    live: cfg.isLive,
  };
  host.status(connected);

  const chatUrl =
    origin +
    "/youtubei/v1/live_chat/get_live_chat?prettyPrint=false" +
    (cfg.apiKey ? "&key=" + encodeURIComponent(cfg.apiKey) : "");
  const seen = new Set();
  const seenOrder = [];
  let failures = 0;
  let lastViewersAt = -Infinity;
  const startedAtMs = Number(args.startedAtMs) || 0;

  for (;;) {
    let json = null;
    let problem = null;
    try {
      const res = await host.fetch({
        url: chatUrl,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          context: innertubeContext(cfg.clientVersion),
          continuation: token,
        }),
        auth,
      });
      if (res.status === 200) {
        json = JSON.parse(res.body);
      } else {
        problem = "YouTube の応答 " + res.status;
      }
    } catch (e) {
      problem = String((e && e.message) || e);
      if (problem === "cancelled") throw e;
    }

    if (problem !== null) {
      failures++;
      if (failures >= MAX_FAILURES) return { result: "failed" };
      host.status({ phase: "retrying", reason: problem });
      await host.sleep(Math.min(backoffMs * Math.pow(2, failures - 1), 30000));
      continue;
    }
    if (failures > 0) {
      failures = 0;
      host.status(connected);
    }

    host.capture({ kind: "chat", response: json });
    const lcc =
      json.continuationContents &&
      json.continuationContents.liveChatContinuation;
    if (!lcc) return { result: "ended" };

    const parsed = parseChatActions(lcc.actions || [], { startedAtMs });
    for (const ev of parsed.events) {
      if (!ev.id || seen.has(ev.id)) continue;
      seen.add(ev.id);
      seenOrder.push(ev.id);
      if (seenOrder.length > SEEN_LIMIT) seen.delete(seenOrder.shift());
      host.emit(ev);
    }

    if (cfg.isLive && Date.now() - lastViewersAt >= VIEWERS_INTERVAL_MS) {
      lastViewersAt = Date.now();
      try {
        const count = await fetchViewers(host, origin, cfg, auth);
        if (count !== null) {
          const ts = new Date().toISOString();
          host.emit({
            type: "viewers",
            id: "viewers-" + cfg.videoId + "-" + Date.now(),
            ts,
            data: { count },
          });
        }
      } catch (e) {
        if (String((e && e.message) || e) === "cancelled") throw e;
        // 視聴者数は取れなくても続ける
      }
    }

    const next = nextContinuation(lcc);
    if (!next) return { result: "ended" };
    token = next.token;
    await host.sleep(Math.min(Math.max(next.timeoutMs, 1000), 10000));
  }
}
