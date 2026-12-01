# btcrace4h-1201-entry

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/goperek48/btcrace4h-1201-entry/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/goperek48/btcrace4h-1201-entry/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

VoltDip — a BTC scalp bot for the make.fun competition
[btc-race-4h-20261201-1000](https://make.fun/bounty/btc-race-4h-20261201-1000):
race a trading bot live for 4 hours on 1-minute cbBTC bars.

## Strategy

1-minute noise is near-random (lag-1 autocorr ~0.11, 1-min return std ~7.5 bps)
and a full round trip costs ~15–20 bps at small size, so tight scalping alone
bleeds. The edge that survives is mean reversion on the 15–30 minute scale:
dips of −20 bps over 15 minutes bounce often enough to pay for wide exits.
The bot runs two lots inside its single CBBTC position:

- **core** — buys 70% of cash on a 15-minute dip (ret15 < −20 bps) while the
  60-minute trend is not collapsing (ret60 > −60 bps); exits at +250 bps or
  −150 bps from its fill price. Rides the hourly swings.
- **scalp** — buys a fixed $120 on a 5-minute dip (ret5 < −20 bps) while
  ret60 > −50 bps; exits at +30 / −25 bps or after 30 bars, with a 25 bps
  trail once +60 bps up. Small, cheap, and it keeps the trade count up
  toward the 20-trade race guardrail.

Fills land one bar after the decision, so every lot is opened from the fill
the harness reports (client_id tags the lot), never assumed. Exits retry on
the next bar when the market refuses one. No clock, no random, no network:
every decision is a pure function of the bars seen so far.

## Dev grade (kit local grader, dev window)

- Net PnL: **+$14.22 USDC** (gate: > $0)
- Trades: 73 · Max drawdown: 2.15% · Fees: $4.87 · Win rate: 36.4%
- Net PnL at 2× fees: +$9.35

## Layout

- `main.ts` — the bot (Node 22, `agent-fun/bars-replay/v1`)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's SDK shim

## License

MIT — see `LICENSE`.
