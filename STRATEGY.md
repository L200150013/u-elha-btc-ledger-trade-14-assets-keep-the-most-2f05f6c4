# BTC Ledger — Strategy

## Idea in one line

Buy one asset only after it has fallen hard and started to bounce,
ride the rebound with a trailing exit, and allow exactly one second,
shallower attempt after the first exit. Never hold more than one
asset, never trade more than twice, and never chase a falling knife
without a bounce.

## What the bot sees

Each line is one 15-minute candle for ETH, SOL or RAY, quoted in BTC.
Lines arrive in the order ETH, SOL, RAY per step, and the bot only
knows the lines it has already seen plus the current one. Prices are
integer strings in pBTC per whole unit and can be larger than 2^53,
so the bot parses every price as a BigInt and compares percentages
with scaled integer arithmetic (for example, "close is at most 97%
of X" is tested as `close * 100 <= X * 97`). No floating point is
used for any decision, and the bot is fully deterministic: no clock,
no randomness, no network.

## Leg 1 — dip and bounce

The bot is flat and has used no leg yet. For each asset, on each of
its lines, it looks at the closes strictly before the current line:

- the highest close of the previous 96 candles;
- the lowest close of the previous 16 candles.

It buys 100% of holdings in that asset when both hold:

1. the current close is at least 3.0% below the 96-close high
   (the dip);
2. the current close is at least 1.0% above the 16-close low
   (the bounce — proof the fall has at least paused).

If several assets qualify on the same step, the one whose line
arrives first (ETH before SOL before RAY) is bought, because the
bot is already in a position by the time the next line arrives.

## Exiting leg 1 — trailing stop

Once in leg 1 the bot watches the close of the asset it holds and
remembers the highest close seen since entry (the peak, starting at
the entry close itself):

- as soon as the peak is at least 5% above the entry close, the
  trailing exit is armed;
- while armed, if a close falls to 98.5% of the peak or below, the
  bot sells 100%.

Selling on the trailing stop is the only way leg 2 becomes possible.

## Hard stop — in either leg

If a close ever falls to 98.0% of the entry close or below, the bot
sells 100% immediately and stops trading entirely for the rest of
the window. No further entry is attempted, in any asset. This caps
the damage of any single leg at roughly the stop distance plus the
0.3% fee and the fill slippage to the next candle's open, and it
keeps the worst drawdown shallow, which matters because the score
is final BTC times one minus the worst drawdown.

## Leg 2 — one shallower retry

Only after leg 1 has ended through the trailing stop (never after
the hard stop), the bot may enter once more, on the same bounce
test but a shallower dip: the close at least 1.5% below the
96-close high and at least 1.0% above the 16-close low. The second
leg is held to the end of the window — there is no trailing exit
for it — but the same 2.0% hard stop still applies. After leg 2
there are no more entries: two legs maximum.

## What the bot deliberately does not do

- No trend filter or moving average: the dip-plus-bounce test is
  the whole entry signal.
- No fallback buy, no rotation between assets, no ladder or
  scaling in: one asset, one full-size entry per leg.
- No partial sells: every exit sells 100%.
- No use of high, low, open or volume for decisions. High and low
  are information only in this competition, volume is always zero,
  and the fill happens at the next candle's open, so the close is
  the only price the entry and exit tests need.

## Why this shape

Every trade pays 0.3% and fills at the next open, so frequent
trading bleeds the account — the house momentum baseline makes
440 trades and finishes far below holding. This bot trades at most
twice in the whole window, so fees stay near 1% of holdings in
total, and the drawdown term of the score stays small because the
hard stop bounds each leg's loss. The risk it accepts is missing a
move entirely when no dip-and-bounce setup appears, and holding a
second leg through a slow drift down to the stop.
