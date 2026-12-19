import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/// Builds site/tools.js from src/: every exported function and constant, its module, signature and the `///`
/// comment above it, sorted into the categories the site shows. `npm run site:sync` runs it, so the site never
/// drifts from the code. No dependencies.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");

export const CATEGORIES = [
  { id: "trade", name: "Trade", blurb: "Buy and sell any coin on the bonding curve, PumpSwap or Jupiter, and know exactly what you got." },
  { id: "launch", name: "Launch", blurb: "Metadata, create_v2, custodial and trustless launches, custom pairs and holder rewards coins." },
  { id: "fees", name: "Creator fees", blurb: "Read, sweep and claim creator fees. Write a fee split and pay it out." },
  { id: "holders", name: "Holders & airdrops", blurb: "Snapshot holders, split pro rata and deliver tokens or SOL in batches." },
  { id: "tokens", name: "Tokens", blurb: "Token-2022 aware balances, transfers and exact burns." },
  { id: "market", name: "Market data", blurb: "Prices, coin info, candles, trades, callouts and the state of a coin's curve." },
  { id: "protocol", name: "Protocol", blurb: "What pump.fun changed: live fee recipients, the rotation guard and the block 0 tax." },
  { id: "engine", name: "Engines", blurb: "The scheduler, the lock and the two round recipes a 24/7 engine runs on." },
  { id: "tx", name: "Transactions", blurb: "Send, simulate, compile unsigned bytes for a user's wallet and relay what they signed." },
  { id: "wallets", name: "Wallets", blurb: "Keys, SOL transfers and encrypted secrets at rest." },
  { id: "core", name: "Core", blurb: "The context every tool takes first, plus units and small helpers." },
];

const BY_MODULE = {
  swap: "trade", "pumpfun/pumpswap": "trade", "pumpfun/curve": "trade", jupiter: "trade",
  "pumpfun/create": "launch", "pumpfun/verify": "launch", "pumpfun/fees": "fees",
  holders: "holders", airdrop: "holders", token: "tokens", transfer: "tokens", burn: "tokens",
  "pumpfun/market": "market", "pumpfun/callouts": "market", "pumpfun/protocol": "protocol", engine: "engine", tx: "tx", wallet: "wallets", context: "core",
};
// a few tools sit better in another category than their file suggests
const BY_NAME = {
  pumpGlobals: "market", taxConfig: "market", loadCurve: "market", isGraduated: "market", estimateCurveBuy: "market", resolveQuote: "market", fetchQuoteCatalog: "market",
  getUsdPrice: "market", getSolUsd: "market", jupiterTokenMeta: "market", hasRoute: "market", roundTripPct: "market", jupiterQuote: "market",
  collectFees: "fees", getMultipleAccounts: "tx",
};
const FEATURED = ["buyMeasured", "sellAny", "buildLaunchTxs", "createCoin", "claimCreatorFees", "writeFeeSharing", "snapshotHolders", "airdropTokens", "burnDelta", "transferTokens", "fetchCoinInfo", "getUsdPrice", "feeRecipients", "block0Tax", "createScheduler", "buybackBurnRound", "sendTx", "simulate", "keypairFromSecret", "encryptSecret", "createContext"];
// re-exports of SDK objects and other names that are plumbing, not tools
const SKIP = new Set(["pumpSdk", "pumpSwapSdk", "PumpSdk", "OnlinePumpSdk", "OnlinePumpAmmSdk", "PUMP_SDK", "PUMP_AMM_SDK", "BN", "LAMPORTS", "UA"]);

const files = [...readdirSync(SRC).filter((f) => f.endsWith(".js") && f !== "index.js").map((f) => f), ...readdirSync(join(SRC, "pumpfun")).map((f) => `pumpfun/${f}`)];
const clean = (s) => s.replace(/\s+/g, " ").replace(/`/g, "").trim();
const sentence = (s) => { const m = clean(s).match(/^(.*?[.!?:])(\s|$)/); const out = (m ? m[1] : clean(s)).replace(/[:.]$/, ""); return out.length > 150 ? out.slice(0, 147).replace(/\s\S*$/, "") + "…" : out; };

// the balanced (...) a string starts with
function params(s) { let d = 0; for (let i = 0; i < s.length; i++) { if ("({[".includes(s[i])) d++; else if (")}]".includes(s[i]) && --d === 0) return s.slice(0, i + 1); } return ""; }
// `{ a, b = 5, c = () => true }` → `{ a, b, c }`: names only, the defaults are in the source
function stripDefaults(s) {
  let out = "", d = 0, skip = -1;
  for (const ch of s) {
    const open = "({[".includes(ch), close = ")}]".includes(ch);
    if (skip >= 0) {
      if (open) { d++; continue; }
      if (close && d > skip) { d--; continue; }
      if ((ch === "," || close) && d === skip) skip = -1; else continue;
    }
    if (ch === "=") { skip = d; out = out.trimEnd(); continue; }
    if (open) d++; else if (close) d--;
    out += ch;
  }
  return out.replace(/,?\s*\}/g, " }").replace(/\{\s*/g, "{ ").replace(/\s+\)/g, ")");
}

// site copy for exports whose source comment is missing or does not read well on its own
const DESCRIPTIONS = {
  buybackBurnRound: "One buyback and burn round: claim creator fees, one measured buy, burn only what the buy brought in",
  claimBuyAirdropRound: "One reward round: claim creator fees, buy a reward coin (or keep SOL) and airdrop it to holders pro rata",
  createCoin: "Custodial launch: your wallet creates the coin, optionally dev-buys and ships the tokens to another wallet",
  burnDelta: "Burn what a buy brought in, measured against the balance before, never the whole wallet",
  fetchCandles: "OHLC candles of a coin at any interval", verifyLaunch: "Browser-side check of the launch bytes before the wallet signs: fee, mint, creator, name, dev buy cap",
  buildLaunchTxs: "Unsigned launch for a user's wallet: fee to your treasury, create_v2 with them as creator, optional dev buy",
  buyMeasured: "A buy you can account for: reads balances before and after, returns exactly what was spent and bought",
  createScheduler: "A fixed-cadence clock anchored at genesis, so every round lands on the same global schedule",
  feeRecipients: "The fee recipients pump.fun accepts right now, read from chain: pump, mayhem, buyback, PumpSwap",
  block0Tax: "The block 0 tax for one coin and wallet: rate, creation slot, exempt creator, extra fee at a slot",
  fetchCoinInfo: "Name, price, market cap and socials of a coin; falls back to DexScreener when pump.fun's API has nothing",
  writeFeeSharing: "Write (and lock) a coin's creator-fee split on chain, signed by the creator",
  allOk: "true when every check returned by verifyLaunch passed",
  chunk: "Split an array into batches of n", curveSell: "ONE sell of exactly tokenAmountRaw on the curve, signed by wallet",
  decryptSecret: "Decrypt a secret stored with encryptSecret (AES-256-GCM)", fetchTrades: "Recent trades of a coin, via GeckoTerminal",
  fromRaw: "Raw units → UI amount", getSolBalance: "SOL balance of an address", getSolUsd: "SOL price in USD",
  isPubkey: "Is this string a valid Solana address?", isSolQuote: "Is this quote mint SOL (default pubkey or wSOL)?",
  jupiterQuote: "A Jupiter quote for any pair", lamportsOf: "SOL → lamports as bigint", nestedAncestry: "The extra accounts create_v2 needs when the quote is itself a pump.fun coin",
  newWallet: "Generate a wallet: { publicKey, secret }", pk: "Anything → PublicKey", poolOf: "The canonical PumpSwap pool of a mint (+ quote)",
  pumpswapBuy: "ONE buy on PumpSwap paying quoteAmountRaw, signed by wallet", pumpswapSell: "ONE sell of exactly tokenAmountRaw on PumpSwap, signed by wallet",
  sleep: "await sleep(ms)", solOf: "Lamports → SOL", tokenBalanceRaw: "Raw token balance of an owner, with a fallback for RPCs that refuse getTokenAccountBalance",
  toRaw: "UI amount → raw units as bigint", PUMP_MINT: "The $PUMP mint", PUMP_PROGRAM: "The pump.fun bonding curve program id", SYSTEM_PROGRAM: "The system program id", WSOL_MINT: "The wrapped SOL mint",
};

const tools = [];
for (const file of files) {
  const module = file.replace(/\.js$/, "");
  const lines = readFileSync(join(SRC, file), "utf8").split("\n");
  lines.forEach((line, i) => {
    const m = line.match(/^export (?:async )?(function|const) ([A-Za-z0-9_]+)\s*(=\s*(?:async\s*)?)?(?=(\()?)/);
    if (!m) return;
    const [, kind, name, , paren] = m;
    if (SKIP.has(name)) return;
    const rest = lines.slice(i, i + 8).join(" ").slice(m[0].length);
    const rawSig = paren ? params(rest) : "";
    // the comment block right above: `///` doc lines first, plain `//` as a fallback
    const doc = [];
    for (let j = i - 1; j >= 0 && /^\s*\/\/\/?/.test(lines[j]) && !/-{8,}/.test(lines[j]); j--) doc.unshift(lines[j].replace(/^\s*\/\/\/?\s?/, ""));
    const inline = line.match(/\/\/\s*(.+)$/);
    const isFn = kind === "function" || (Boolean(rawSig) && /^\s*=>/.test(rest.slice(rawSig.length)));
    const sig = isFn ? clean(stripDefaults(rawSig)) : "";
    tools.push({ name, module, cat: BY_NAME[name] || BY_MODULE[module] || "core", kind: isFn ? "fn" : "const", sig, desc: DESCRIPTIONS[name] || sentence(doc.join(" ") || (inline ? inline[1] : "")), featured: FEATURED.includes(name) });
  });
}
tools.sort((a, b) => Number(b.featured) - Number(a.featured) || Number(a.kind === "const") - Number(b.kind === "const") || a.name.localeCompare(b.name));

const gotchas = (readFileSync(join(ROOT, "README.md"), "utf8").match(/^\d+\. \*\*/gm) || []).length;
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const data = { version: pkg.version, sdk: { pump: pkg.dependencies["@pump-fun/pump-sdk"].replace(/^\^/, ""), swap: pkg.dependencies["@pump-fun/pump-swap-sdk"].replace(/^\^/, "") }, modules: files.length, gotchas, categories: CATEGORIES.map((c) => ({ ...c, count: tools.filter((t) => t.cat === c.id).length })), tools };
writeFileSync(join(ROOT, "site/tools.js"), `// generated by scripts/build-site-data.js — do not edit\nwindow.PUMPKIT = ${JSON.stringify(data)};\n`);
const undocumented = tools.filter((t) => !t.desc).map((t) => `${t.module}.${t.name}`);
console.log(`site/tools.js: ${tools.length} tools · ${files.length} modules · ${gotchas} gotchas`);
if (undocumented.length) console.log(`no description (${undocumented.length}): ${undocumented.join(", ")}`);
