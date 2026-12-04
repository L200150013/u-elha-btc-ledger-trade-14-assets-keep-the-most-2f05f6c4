# BTC Ledger Bot — Dip-Bounce Two-Leg

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/L200150013/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/L200150013/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the make.fun "BTC Ledger: Trade 14 Assets, Keep
the Most BTC" competition. It starts with 1 BTC of paper money and
trades ETH, SOL and RAY against BTC on 15-minute candles, paying a
0.3% fee per trade. The score is final BTC times one minus the
worst drawdown.

## How it decides

The bot holds at most one asset at a time, always with 100% of
holdings, and trades at most twice in the whole window:

1. **Leg 1:** buy when an asset's close is at least 3.0% below its
   highest close of the previous 96 candles and at least 1.0%
   above its lowest close of the previous 16 candles (dip plus
   bounce). First qualifying asset in line order (ETH, SOL, RAY)
   wins.
2. **Exit leg 1:** once the close has gained 5% from entry, sell
   when it slips to 98.5% of the best close since entry.
3. **Hard stop:** a close 2.0% below entry sells immediately and
   ends all trading.
4. **Leg 2:** only after a trailing-stop exit, one more entry on a
   shallower dip (1.5%) with the same bounce test, held to the end
   with the hard stop still active.

See `STRATEGY.md` for the full description.

## Running it

The entrypoint is `main.ts`, plain Node 22 with no dependencies:

```sh
node main.ts
```

It reads one JSON candle per line on stdin and writes exactly one
JSON decision per line on stdout (`{"action":"hold"}`,
`{"action":"buy","pct":100}` or `{"action":"sell","pct":100}`),
then exits when stdin closes. It writes nothing to stderr and is
fully deterministic — the same input always produces the same
answers.

## Grading locally

With the competition kit unpacked, from the kit directory:

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot <this directory> --driver process --json
```

Run it twice: the two runs must report the same `result_sha256`,
which proves the bot is deterministic.

## Files

- `main.ts` — the bot (Node 22, no dependencies).
- `STRATEGY.md` — how the bot decides.
- `README.md` — this file.
