import { PublicKey } from "@solana/web3.js";
import { bondingCurvePda, pk } from "../context.js";
import { pumpGlobals } from "./curve.js";

/// pump.fun protocol state that changes under you: who collects the protocol fee, and the block 0 tax.
/// Everything here is read from chain; the constants below only exist to recognise a stale address.

/// The 8 protocol fee recipients since the Nov 25 2026 rotation, shared by the bonding curve and PumpSwap.
/// Reference only: instructions should take the recipient from the on-chain Global (see `feeRecipients`).
export const PROTOCOL_FEE_RECIPIENTS = [
  "2aSWZ3QXsNLVVBr1UB1HxSw7sqMRR2pv2qa5ohsTi5Gp",
  "DrcDxWxLi3i7Yd7cTyCyd44DE7pwS9BvFxSsPx1c7XTv",
  "EAN7utdjyxhKVaqA69DRyxW5ffBhnidRZfifmfhwUgPm",
  "Fso3Ggq2Um1pQT6Uzq8wDicgRh62vANYZUT8uqJd2fXh",
  "BWNNnhN6id5j71h5wfkzmXjnV2fgF9zA61FqGJJjnakw",
  "Eh7hTLi6iMbT55jAEYVgtN5QaSb6z9Ytzwxs2LGG5qg4",
  "3Mqk6qHEj7r3TFNFYjCP85a5venbp2mefYQTSKVVchBC",
  "A3cm36KqisUXVTSRCK6VQ7kvXLene4gsbQedhcd5MujQ",
];

/// The recipients that stopped working on Nov 25 2026. pump-sdk (4.3.1 included) still ships them as the default
/// `feeRecipient` of its `get*InstructionRaw` helpers, and plenty of bots hardcode them: a trade that names one fails.
export const RETIRED_FEE_RECIPIENTS = [
  "62qc2CNXwrYqQScmEdiZFFAnJR262PxWEuNQtxfafNgV",
  "7VtfL8fvgNfhz17qKRMjzQEXgbdpnHHHQRh54R9jP2RJ",
  "7hTckgnGnLQR6sdH7YkqFTAA7VwTfYFaZ6EhEsU3saCX",
  "9rPYyANsfQZw3DnDmKE3YCQF5E8oD89UXoHn9JFEhJUz",
  "AVmoTthdrX6tKt4nDjco2D775W2YK3sDhxPcMmzUAmTY",
  "CebN5WGQ4jvEPvsVU4EoHEpgzq1VV7AbicfhtW4xC9iM",
  "FWsW1xNtWscwNmKv6wVsU1iTzRN6wmmk3MjxRP5tT7hz",
  "G5UZAVbAf46s7cKWoyKu8kYTip9DGTpbLZ2qa9Aq69dP",
];
const RETIRED = new Set(RETIRED_FEE_RECIPIENTS);

const uniq = (keys) => [...new Set(keys.filter(Boolean).map(String))].filter((k) => k !== PublicKey.default.toBase58());

/// The fee recipients pump.fun accepts right now, straight from its two config accounts (60 s cache via pumpGlobals):
///   pump      normal coins on the bonding curve        mayhem    mayhem-mode coins
///   buyback   `buybackFeeRecipient` of every trade      pumpswap  protocol fee on PumpSwap pools
export async function feeRecipients(ctx) {
  const c = ctx.caches.protocol;
  if (Date.now() - c.at < 60_000 && c.recipients) return c.recipients;
  const [{ global }, config] = await Promise.all([pumpGlobals(ctx), ctx.amm.fetchGlobalConfigAccount()]);
  const recipients = {
    pump: uniq([global.feeRecipient, ...(global.feeRecipients || [])]),
    mayhem: uniq([global.reservedFeeRecipient, ...(global.reservedFeeRecipients || [])]),
    buyback: uniq(global.buybackFeeRecipients || []),
    pumpswap: uniq(config.protocolFeeRecipients || []),
  };
  Object.assign(c, { at: Date.now(), recipients });
  return recipients;
}

/// One live protocol fee recipient, for code that builds trade instructions by hand.
export async function pickFeeRecipient(ctx, { venue = "pump", mayhem = false } = {}) {
  const r = await feeRecipients(ctx);
  const list = venue === "pumpswap" ? r.pumpswap : mayhem ? r.mayhem : r.pump;
  if (!list.length) throw new Error(`no ${venue} fee recipients on chain`);
  return pk(list[Math.floor(Math.random() * list.length)]);
}

/// Retired fee recipients named by these instructions (empty = fine). No RPC.
export function retiredRecipientsIn(instructions) {
  const hit = new Set();
  for (const ix of instructions) for (const k of ix.keys) { const a = k.pubkey.toBase58(); if (RETIRED.has(a)) hit.add(a); }
  return [...hit];
}

/// Throws before a transaction that would fail on chain for naming a retired fee recipient. Every trade and
/// create builder in pumpkit runs it, so an SDK default that goes stale is caught at build time, not after the send.
export function assertLiveFeeRecipients(instructions, what = "instruction") {
  const hit = retiredRecipientsIn(instructions);
  if (hit.length) { const err = new Error(`${what} names a fee recipient pump.fun retired on Nov 25 2026 (${hit[0].slice(0, 8)}…): take it from feeRecipients(ctx)`); err.code = "RETIRED_FEE_RECIPIENT"; throw err; }
  return instructions;
}

// ---------------------------------------------------------------- block 0 tax
// Live since Nov 27 2026, rate 0 until pump.fun says otherwise: an extra protocol fee on trades made in the slot a
// coin is created, by anyone but the wallet passed as `creator` to create / create_v2. The fields were appended to
// the accounts after the SDK's IDL was cut, so they are read from the raw bytes.
const GLOBAL_PDA = "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf";
const GLOBAL_BLOCK0_OFFSET = 1096;   // Global::block0_tax_bps, u64
const CURVE_CREATED_SLOT_OFFSET = 166; // BondingCurve::created_at_slot, u64
const CURVE_EXEMPT_OFFSET = 174;       // BondingCurve::tax_exempt_creator, pubkey

/// `Global::block0_tax_bps` right now (0 = no tax). 60 s cache.
export async function block0TaxBps(ctx) {
  const c = ctx.caches.protocol;
  if (Date.now() - (c.block0At || 0) < 60_000 && c.block0Bps !== undefined) return c.block0Bps;
  const info = await ctx.connection.getAccountInfo(pk(GLOBAL_PDA));
  const bps = info && info.data.length >= GLOBAL_BLOCK0_OFFSET + 8 ? Number(info.data.readBigUInt64LE(GLOBAL_BLOCK0_OFFSET)) : 0;
  Object.assign(c, { block0At: Date.now(), block0Bps: bps });
  return bps;
}

/// What the block 0 tax means for one coin (and one wallet, when `user` is given):
///   { bps, createdAtSlot, taxExemptCreator, exempt, applies(slot), extraFeeBps(slot) }
/// Curves created before the upgrade are shorter: `createdAtSlot` 0, no exempt wallet, never taxed.
/// When quoting a buy in the coin's creation slot for a wallet that is not exempt, add `extraFeeBps(slot)` to the
/// protocol fee. From the next slot on it is 0.
export async function block0Tax(ctx, { mint, user } = {}) {
  const bps = await block0TaxBps(ctx);
  let createdAtSlot = 0, taxExemptCreator = null;
  if (mint) {
    const info = await ctx.connection.getAccountInfo(bondingCurvePda(pk(mint)));
    if (info && info.data.length >= CURVE_EXEMPT_OFFSET + 32) {
      createdAtSlot = Number(info.data.readBigUInt64LE(CURVE_CREATED_SLOT_OFFSET));
      const exempt = new PublicKey(info.data.subarray(CURVE_EXEMPT_OFFSET, CURVE_EXEMPT_OFFSET + 32));
      taxExemptCreator = exempt.equals(PublicKey.default) ? null : exempt.toBase58();
    }
  }
  const exempt = Boolean(user && taxExemptCreator && String(user) === taxExemptCreator);
  const applies = (slot) => bps > 0 && createdAtSlot > 0 && !exempt && Number(slot) <= createdAtSlot;
  return { bps, createdAtSlot, taxExemptCreator, exempt, applies, extraFeeBps: (slot) => (applies(slot) ? bps : 0) };
}

/// One call that answers "is my integration current?": live recipients, whether the rotation is in, the block 0 rate.
export async function protocolStatus(ctx) {
  const [recipients, bps] = await Promise.all([feeRecipients(ctx), block0TaxBps(ctx)]);
  const expected = new Set(PROTOCOL_FEE_RECIPIENTS);
  const unknown = [...recipients.pump, ...recipients.pumpswap].filter((a) => !expected.has(a));
  const retiredLive = [...recipients.pump, ...recipients.pumpswap].filter((a) => RETIRED.has(a));
  return {
    feeRecipients: recipients,
    rotation: { cutoff: "2026-11-25", rotated: retiredLive.length === 0, retiredStillOnChain: uniq(retiredLive), notInPumpkitList: uniq(unknown) },
    block0Tax: { bps, active: bps > 0, since: "2026-11-27" },
  };
}
