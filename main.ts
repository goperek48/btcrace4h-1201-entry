// VoltDip — BTC scalp bot for btc-race-4h-20261201-1000.
//
// Idea (from the dev window, 1440 1-minute cbBTC bars): 1-minute noise is
// near-random (lag-1 autocorr ~0.11, 1-min return std ~7.5 bps) and a full
// round trip costs ~15-20 bps at small size, so tight scalping alone bleeds.
// The edge that survives is mean reversion on the 15-30 minute scale: dips
// of -20 bps over 15 minutes bounce often enough to pay for wide exits.
// So the bot runs two lots inside its single CBBTC position:
//
//   core  — buys 70% of cash on a 15-minute dip (ret15 < -20 bps) while the
//           60-minute trend is not collapsing (ret60 > -60 bps); exits at
//           +250 bps or -150 bps from its fill price. Rides the hourly swings.
//   scalp — buys a fixed $120 on a 5-minute dip (ret5 < -20 bps) while
//           ret60 > -50 bps; exits at +30 / -25 bps or after 30 bars, with a
//           25 bps trail once +60 bps up. Small, cheap, and it keeps the
//           trade count up toward the 20-trade race guardrail.
//
// Fills land one bar after the decision, so every lot is opened from the
// fill the harness reports (client_id tags the lot), never assumed. Exits
// retry on the next bar when the market refuses one. No clock, no random,
// no network: every decision is a pure function of the bars seen so far.

import { runBars, type Bar, type BarsState, type Batch, type BuyInput, type Fill, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100;

// Core lot (70% of cash on a 15-minute dip).
const CORE_EVERY_BARS = 15;
const CORE_DIP_BPS = -20;
const CORE_GATE60_BPS = -60;
const CORE_SIZE_NUM = 7;
const CORE_SIZE_DEN = 10;
const CORE_TP_BPS = 250;
const CORE_SL_BPS = -150;

// Scalp lot (fixed $120 on a 5-minute dip).
const SCALP_USD_MICRO = 120_000_000n;
const SCALP_DIP_BPS = -20;
const SCALP_GATE60_BPS = -50;
const SCALP_TP_BPS = 30;
const SCALP_SL_BPS = -25;
const SCALP_HOLD_BARS = 30;
const SCALP_TRAIL_ARM_BPS = 60;
const SCALP_TRAIL_DROP_BPS = 25;

const HISTORY_BARS = 130;

interface Lot {
  qty: bigint;
  /** Fill price, raw units at the symbol's price_scale. */
  entry: bigint;
  /** Batch seq of the fill. */
  bar: number;
  peak: bigint;
}

interface PendingBuy {
  kind: 'core' | 'scalp';
  notional: bigint;
}

const closes: number[] = [];
let core: Lot | null = null;
let scalp: Lot | null = null;
/** Buys sent last batch, awaiting their fill report. */
const pending = new Map<string, PendingBuy>();

function bpsSince(entry: bigint, now: bigint): number {
  return (Number(now - entry) / Number(entry)) * 10_000;
}

function retOver(n: number): number | null {
  if (closes.length <= n) return null;
  const now = closes[closes.length - 1];
  const then = closes[closes.length - 1 - n];
  return (now / then - 1) * 10_000;
}

/** Fold the previous batch's fills into the lots they belong to. */
function applyFills(fills: Fill[]): void {
  for (const f of fills) {
    const p = pending.get(f.client_id);
    if (f.status === 'filled' && p !== undefined && f.side === 'buy') {
      const lot: Lot = { qty: BigInt(f.qty), entry: BigInt(f.price), bar: f.fill_bar, peak: BigInt(f.price) };
      if (p.kind === 'core') core = lot;
      else scalp = lot;
    }
    if (f.status === 'filled' && f.side === 'sell') {
      const q = BigInt(f.qty);
      if (f.client_id.startsWith('xcore-') && core !== null) {
        core.qty -= q;
        if (core.qty <= 0n) core = null;
      } else if (f.client_id.startsWith('xscalp-') && scalp !== null) {
        scalp.qty -= q;
        if (scalp.qty <= 0n) scalp = null;
      }
    }
    pending.delete(f.client_id);
  }
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    const bar: Bar | undefined = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    applyFills(batch.fills);
    closes.push(Number(bar.c));
    if (closes.length > HISTORY_BARS) closes.shift();
    if (state.warmingUp) return [];

    const close = BigInt(bar.c);
    const orders: (BuyInput | SellInput)[] = [];
    const sells: SellInput[] = [];
    const buys: BuyInput[] = [];
    const { fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const ret5 = retOver(5);
    const ret15 = retOver(15);
    const ret60 = retOver(60);

    // --- exits, checked every bar; sells go first in the reply ---
    // A partial sell under the $100 min notional is refused unless it
    // empties the whole position, so a lot too small to sell alone waits
    // until its value recovers or the other lot exits with it.
    const totalQty = (core?.qty ?? 0n) + (scalp?.qty ?? 0n);
    const sellable = (lotQty: bigint): boolean =>
      state.value(SYMBOL, lotQty) >= minNotional || lotQty >= totalQty;
    if (scalp !== null) {
      if (close > scalp.peak) scalp.peak = close;
      const g = bpsSince(scalp.entry, close);
      const pb = bpsSince(scalp.entry, scalp.peak);
      const held = batch.seq - scalp.bar;
      if (
        sellable(scalp.qty) &&
        (g >= SCALP_TP_BPS ||
          g <= SCALP_SL_BPS ||
          held >= SCALP_HOLD_BARS ||
          (pb >= SCALP_TRAIL_ARM_BPS && g <= pb - SCALP_TRAIL_DROP_BPS))
      ) {
        const id = `xscalp-${batch.seq}`;
        sells.push({ side: 'sell', symbol: SYMBOL, qty: scalp.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
      }
    }
    if (core !== null) {
      if (close > core.peak) core.peak = close;
      const g = bpsSince(core.entry, close);
      if (sellable(core.qty) && (g >= CORE_TP_BPS || g <= CORE_SL_BPS)) {
        const id = `xcore-${batch.seq}`;
        sells.push({ side: 'sell', symbol: SYMBOL, qty: core.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
      }
    }

    // --- core entry: every 15th batch, on a 15-minute dip ---
    const corePending = [...pending.values()].some((p) => p.kind === 'core');
    if (
      core === null &&
      !corePending &&
      batch.seq % CORE_EVERY_BARS === 0 &&
      ret15 !== null &&
      ret60 !== null &&
      ret15 < CORE_DIP_BPS &&
      ret60 > CORE_GATE60_BPS
    ) {
      const notional = (state.cash * BigInt(CORE_SIZE_NUM)) / BigInt(CORE_SIZE_DEN);
      if (notional >= minNotional) {
        const id = `core-${batch.seq}`;
        buys.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        pending.set(id, { kind: 'core', notional });
      }
    }

    // --- scalp entry: every bar, on a 5-minute dip ---
    const scalpPending = [...pending.values()].some((p) => p.kind === 'scalp');
    if (
      scalp === null &&
      !scalpPending &&
      ret5 !== null &&
      ret60 !== null &&
      ret5 < SCALP_DIP_BPS &&
      ret60 > SCALP_GATE60_BPS
    ) {
      let notional = SCALP_USD_MICRO;
      const cap = (state.cash * 9n) / 10n;
      if (notional > cap) notional = cap;
      if (notional >= minNotional) {
        const id = `scalp-${batch.seq}`;
        buys.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        pending.set(id, { kind: 'scalp', notional });
      }
    }

    orders.push(...sells, ...buys);
    return orders;
  },
});
