/// pump.fun callouts, read without an API key.
///
/// A callout is a pump.fun user saying "I hold this coin, here is why": it carries the caller's wallet and position,
/// the market cap at the moment of the call, the multiple since, a thesis and a view count. Two public sources:
///
///   1. the feed    GET frontend-api-v3.pump.fun/home-feed/new — every new callout, newest first, 50 per page, paged
///                  with `pageToken`. Plain JSON, no key, no cookies. This is the one to build on.
///   2. the rail    every pump.fun/coin/<mint> page ships, inside its HTML, the callouts pump.fun is recommending at
///                  that moment (about a dozen, across all coins). One plain page load.
///
/// What is NOT readable from a server: `mint-positions/<mint>` and `user-positions/<wallet>` (a coin's callers, a
/// user's callouts) answer 403 "Client not allowed", and api.pump.fun wants an API key. So "all callouts of my coin"
/// means following the feed and keeping the ones for your mint (`collectCallouts`, `calloutDiff`).
///
/// None of this is a documented API: every entry is validated, a malformed one is dropped, and a page without the
/// expected block returns null instead of an empty list, so a bad read can be told apart from "nobody called".

const FRONTEND = "https://frontend-api-v3.pump.fun";
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const CALLOUT_FEED_PAGE_MAX = 50; // the API answers 400 above this

const text = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, max) : "");
const count = (v) => { const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v; return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0; };
const amount = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const httpsUrl = (v) => (typeof v === "string" && /^https:\/\//.test(v) ? v.slice(0, 300) : null);

/// One raw entry (feed or rail: same shape) → a flat, validated callout, or null when it is not one.
///   { id, mint, symbol, coinName, icon, chain, assetClass, isToken, marketCapUsd,
///     wallet, userName, xUsername, followers, totalCallouts, verified,
///     heldUi, valueUsd, pnlUsd, costBasisUsd,
///     at, calledMcapUsd, multiple, peakMultiple, thesis, mediaUrl, views, likes, reposts, comments, authorIsDev }
/// `heldUi` is the caller's balance in UI units as pump.fun reports it (0 once they sold): a display number, read the
/// chain before paying anyone on it. `isToken` is true for a Solana token callout (the feed also carries perps and
/// coins on other chains).
export function normalizeCallout(entry) {
  const p = entry?.position, c = p?.callout;
  if (!entry || !p || !c || typeof c.calloutId !== "string" || typeof p.walletAddress !== "string" || typeof entry.coinMint !== "string") return null;
  if (typeof c.calloutTimestamp !== "string" || Number.isNaN(Date.parse(c.calloutTimestamp))) return null;
  const calledMcapUsd = Number(c.calledOutAtMcap), multiple = Number(c.multiple), peak = Number(c.maxMultiplier);
  const assetClass = text(c.assetClass, 40) || "ASSET_CLASS_TOKEN", chain = text(entry.chain, 20) || null;
  return {
    id: c.calloutId, mint: entry.coinMint, symbol: text(entry.symbol, 24), coinName: text(entry.coinName, 60), icon: httpsUrl(entry.coinImage),
    chain, assetClass, isToken: assetClass === "ASSET_CLASS_TOKEN" && chain === "solana" && BASE58_MINT.test(entry.coinMint), marketCapUsd: amount(entry.marketCap),
    wallet: p.walletAddress, userName: text(p.userName, 40), xUsername: text(p.xUsername, 30) || null, followers: count(p.followerCount), totalCallouts: count(p.totalCallouts), verified: p.isVerified === true,
    heldUi: Math.max(0, amount(p.amountHeld)), valueUsd: amount(p.valueUsd), pnlUsd: amount(p.pnlUsd), costBasisUsd: amount(p.costBasisUsd),
    at: c.calloutTimestamp, calledMcapUsd: calledMcapUsd > 0 ? calledMcapUsd : 0, multiple: multiple > 0 ? multiple : 0, peakMultiple: Math.max(peak > 0 ? peak : 0, multiple > 0 ? multiple : 0),
    thesis: text(c.thesis, 600), mediaUrl: httpsUrl(c.mediaUrl), views: count(c.viewCount), likes: count(c.likes), reposts: count(c.repostCount), comments: count(c.commentCount), authorIsDev: c.authorIsDev === true,
  };
}

/// One page of pump.fun's callout feed, newest first. → { callouts, nextPageToken, headToken }
///   pageSize               1–50 (default 50)
///   pageToken              `nextPageToken` of the previous page, to go further back in time
///   chain                  "solana" (default) | "all"
///   minCalloutMarketCapUsd only callouts made at or above this market cap
///   minCostBasisUsd        only callers who put at least this much in
///   tokensOnly             drop perps and non-Solana coins (default true)
/// Throws on a non-200 or a body without a `coins` array; never returns a silently empty page for a failed read.
export async function fetchCalloutFeed(ctx, { pageSize = CALLOUT_FEED_PAGE_MAX, pageToken, chain = "solana", minCalloutMarketCapUsd, minCostBasisUsd, tokensOnly = true, timeoutMs = 15_000 } = {}) {
  const q = new URLSearchParams({ pageSize: String(Math.min(CALLOUT_FEED_PAGE_MAX, Math.max(1, Math.floor(pageSize)))), chain });
  if (pageToken) q.set("pageToken", pageToken);
  if (minCalloutMarketCapUsd > 0) q.set("minCalloutMarketCapUsd", String(minCalloutMarketCapUsd));
  if (minCostBasisUsd > 0) q.set("minCostBasisUsd", String(minCostBasisUsd));
  const res = await fetch(`${FRONTEND}/home-feed/new?${q}`, { headers: { accept: "application/json", "user-agent": BROWSER_UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`pump.fun callout feed → ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body?.coins)) throw new Error("pump.fun callout feed: no `coins` in the answer");
  const callouts = body.coins.map(normalizeCallout).filter((c) => c && (!tokensOnly || c.isToken));
  return { callouts, nextPageToken: typeof body.nextPageToken === "string" ? body.nextPageToken : null, headToken: typeof body.headToken === "string" ? body.headToken : null };
}

/// Walk the feed back in time and keep what matches. → { callouts, pages, reachedSince, nextPageToken }
///   since     stop at callouts older than this (Date | ms | ISO string). Without it, `maxPages` is the only limit.
///   mint      keep only callouts of this coin        wallet   keep only callouts by this caller
///   maxPages  hard cap on requests (default 20 = up to 1,000 callouts); pauseMs between pages (default 250)
/// The feed is every coin on pump.fun (dozens of callouts a minute), so reaching far back for one mint costs many
/// pages: for a coin you care about, poll the first page often and keep state with `calloutDiff` instead.
/// `reachedSince` false means the cap hit first and older callouts were not read.
export async function collectCallouts(ctx, { since, mint, wallet, maxPages = 20, pauseMs = 250, ...feed } = {}) {
  const sinceMs = since == null ? 0 : since instanceof Date ? since.getTime() : typeof since === "number" ? since : Date.parse(since);
  if (Number.isNaN(sinceMs)) throw new Error("collectCallouts: `since` is not a date");
  const seen = new Map(); let pageToken, pages = 0, reachedSince = false;
  while (pages < maxPages) {
    const page = await fetchCalloutFeed(ctx, { ...feed, pageToken });
    pages++;
    for (const c of page.callouts) {
      if (sinceMs && Date.parse(c.at) < sinceMs) { reachedSince = true; continue; }
      if ((!mint || c.mint === mint) && (!wallet || c.wallet === wallet)) seen.set(c.id, c);
    }
    pageToken = page.nextPageToken;
    if (reachedSince || !pageToken) break;
    if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
  }
  return { callouts: [...seen.values()], pages, reachedSince: reachedSince || (!sinceMs && !pageToken), nextPageToken: pageToken || null };
}

// Next.js streams the page data as self.__next_f.push([1,"…"]) chunks; joined, they hold the JSON the page renders from
function flightText(html) {
  let flat = ""; const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g; let m;
  while ((m = re.exec(html))) { try { flat += JSON.parse(m[1]); } catch { /* a broken chunk is skipped */ } }
  return flat;
}
function objectAt(str, start) {
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < str.length; j++) {
    const ch = str[j];
    if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true; else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) { try { return JSON.parse(str.slice(start, j + 1)); } catch { return null; } }
  }
  return null;
}

/// The recommended callouts inside a pump.fun coin page's HTML → callout[] (same shape as the feed), or null when the
/// page came without them. Pure: pass the HTML you fetched.
export function parseCalloutRail(html, { tokensOnly = true } = {}) {
  const flat = flightText(String(html || "")), needle = '{"coinMint":"';
  if (flat.indexOf(needle) < 0) return null;
  const calls = new Map();
  for (let i = flat.indexOf(needle); i >= 0; i = flat.indexOf(needle, i + needle.length)) {
    const c = normalizeCallout(objectAt(flat, i));
    if (c && (!tokensOnly || c.isToken)) calls.set(c.id, c);
  }
  return [...calls.values()];
}

/// The callouts pump.fun is recommending right now, read from a coin page (any live coin's page carries them; the
/// list is not specific to that coin). → callout[] | null (page came without the block).
/// The request must look like a page load: with fetch-style headers (`sec-fetch-mode: cors`, `accept: */*`) pump.fun
/// answers 200 with the same page minus the callouts.
export async function fetchCalloutRail(ctx, { mint, tokensOnly = true, timeoutMs = 25_000 } = {}) {
  if (!mint) throw new Error("fetchCalloutRail: pass the mint of any live pump.fun coin");
  const res = await fetch(`https://pump.fun/coin/${mint}`, { headers: { "user-agent": BROWSER_UA, accept: "text/html,*/*" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`pump.fun coin page → ${res.status}`);
  return parseCalloutRail(await res.text(), { tokensOnly });
}

/// What changed between two reads, for engines that react to callouts or pay by views. Pure, no storage: keep
/// `state` wherever you keep state and pass it back next time.
///   state     { [calloutId]: views } from the previous call ({} or undefined the first time)
///   callouts  what you just read (feed page, rail, or your own filtered list)
///   → { fresh, gained, gainedTotal, state }
///     fresh        callouts whose id was not in `state`  (empty on the very first call unless firstIsFresh: true,
///                  so an engine that boots does not treat every old callout as new)
///     gained       [{ callout, views }] views each known callout gained since last time (never negative)
///     state        the next state: old entries kept, views only ever go up
export function calloutDiff(state, callouts, { firstIsFresh = false } = {}) {
  const prev = state && typeof state === "object" ? state : {}, first = !state || Object.keys(prev).length === 0;
  const next = { ...prev }, fresh = [], gained = []; let gainedTotal = 0;
  for (const c of callouts || []) {
    if (!c || typeof c.id !== "string") continue;
    if (!(c.id in prev)) { if (!first || firstIsFresh) fresh.push(c); next[c.id] = c.views; continue; }
    const d = c.views - prev[c.id];
    if (d > 0) { gained.push({ callout: c, views: d }); gainedTotal += d; next[c.id] = c.views; }
  }
  return { fresh, gained, gainedTotal, state: next };
}

/// Where a callout stands against two barriers on its market cap since the call: "upper" (reached `upper`× first,
/// default 2), "lower" (fell to `lower`×, default 0.5) or "open". Pass the coin's market cap now (e.g. fetchMarkets).
/// A callout first seen with `peakMultiple` already past the upper barrier and a multiple under the lower one cannot
/// be judged (which came first was not watched) → "unknown".
export function calloutOutcome(callout, { mcapUsd, upper = 2, lower = 0.5 } = {}) {
  const multiple = mcapUsd > 0 && callout.calledMcapUsd > 0 ? mcapUsd / callout.calledMcapUsd : callout.multiple;
  const peak = Math.max(callout.peakMultiple || 0, multiple || 0);
  if (!(multiple > 0)) return { status: "unknown", multiple: 0, peakMultiple: peak };
  const status = peak >= upper && multiple <= lower ? "unknown" : peak >= upper ? "upper" : multiple <= lower ? "lower" : "open";
  return { status, multiple, peakMultiple: peak };
}
