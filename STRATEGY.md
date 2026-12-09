# BTC Ledger v2 — STRATEGY.md

## Idea in one line

Wait for a **confirmed bounce off a deep dip**, buy it with everything, ride
it with a trailing stop, then do it again — and let the deepest dip win when
several assets signal at once.

## Rules

**State.** One position at a time, always 100% of total holdings. All prices
are `BigInt` (pBTC integer strings can exceed 2^53); percentages are only
ever compared with coarse thresholds, never used to size an order. The bot
tracks its own BTC balance and position quantities exactly, mirroring the
replay engine. Fully deterministic: no clock, no randomness, no network.

**Entry (dip-bounce).** On an asset's line, enter when all of these hold:

- close is at least **3.0%** below the highest close of the last **72**
  closes (18 hours) — the dip;
- close is at least **1.0%** above the lowest close of the last **16**
  closes (4 hours) — the bounce is confirmed, not still falling;
- no position is open, no buy is pending, and any post-stop cooldown has
  expired.

Legs after the first use a shallower dip (**1.5%**) with the same bounce.

**Strongest signal wins.** When several assets pass the entry test on the
same step, the bot buys the one with the **deepest dip**, not the first in
line order (ETH > SOL > RAY). The comparison reads each other asset's latest
closes — this step's if its line has already arrived, else the previous
step's; dips move slowly, so one step of staleness does not change the
ranking.

**Exit, first leg — trailing stop.** Once the peak since entry is at least
**5%** above the entry, sell when the close falls at least **1.5%** below
that peak.

**Exit, later legs — wider trailing stop.** Same 5% arm, but a **3.0%**
giveback, so normal pullbacks do not shake a later leg out. On the practice
window this wider stop never fired (the leg rode to the end), but it protects
a final window whose move reverses before the close.

**Hard stop + cooldown, not a lifetime ban.** If the close falls **2%**
below the entry, sell at once and wait **48 steps** (12 hours) before any
new entry. A stop is a pause to let the market reset — v1's "never trade
again" threw away the rest of a 72-hour window after one bad fill. There is
no cap on the number of legs: every confirmed dip is a fresh chance.

**Presumed fill (why the bot can rotate on the fill step).** The replay
fills every order of a step before that next step's first line is sent, so
once the step has advanced past a pending order's decision step, the bot
treats the order as filled *for deciding* — otherwise a sell decided on
RAY's line could never be followed by a buy of SOL on the next step's SOL
line, because RAY's line comes last. The exact fill price and balance are
still only booked when the asset's own line arrives (a buy's spend is
computed at its fill, from the BTC balance then, which equals the total
holdings at its decision: the bot only ever buys while flat, and no other
order can fill in between). If the asset has no line at the fill step, the
order was rejected: the presumption — and any buy decided on it — is undone
at the next step boundary. Gap handling was tested by deleting single
candle lines (including the rotation step): the bot still answers exactly
one line per input line and exits cleanly.

## What changed vs v1 ("Dip-Bounce Two-Leg")

| v1 | v2 |
|---|---|
| First asset in line order wins a tie | Deepest dip wins |
| Leg 2 held to the end, no exit | Leg 2 has a wide (3.0%) trailing exit |
| Hard stop = stop trading forever | Hard stop = 48-step cooldown, then re-arm |
| Max 2 legs | Unlimited legs |
| Fill timing ignored (could not rotate on the fill step) | Presumed fill: rotates to the strongest asset on the fill step |
| Fixed thresholds, never swept | Thresholds swept; the winner sits on a wide plateau (see below) |
| 100% sizing (kept) | 100% sizing (kept — partial sizing scored worse at every size tested: 50% → 1.0999, 80% → 1.1140, 100% → 1.1185) |

## Local grading (practice window, 288 steps, kit `grade-local`)

Simulator validated byte-exact against the kit grader on the momentum
baseline (score 620892344722 pBTC, identical), then used for sweeping. One
correction during the build mattered: the first sweep simulator resolved
fills at the step boundary, which a real bot cannot observe — the real bot
only learns a fill on the asset's own next line. That simulator scored the
same rules at 1.1185 while the real bot scored 1.0837 (its leg 2 bought RAY
instead of SOL). The presumed-fill mechanism above closes that gap
legitimately, and the final bot re-grades at 1.1185.

| | score | final BTC | worst drawdown | trades |
|---|---|---|---|---|
| **v2 (this bot)** | **1.1185** | **1.1460** | **2.40%** | **3** |
| v1 (prose brief) | 1.1084 | 1.1326 | 2.14% | 3 |
| Buy-and-hold ETH | 1.0689 | 1.0886 | 1.81% | 1 |
| Hold (no trade) | 1.0000 | 1.0000 | 0.00% | 0 |

Verified with the kit grader (`grade-local --driver process`, clean
directory, two executions reproduced byte for byte):
score **1118538746184 pBTC**, final **1146023040979 pBTC**, drawdown
**23982 ppm**, 3 trades (RAY 2, SOL 1), 0 of 864 decisions rejected.

Target 1.15 was **not** reached — reported as-is, no polishing. The practice
window's realistic ceiling for this family is near 1.12–1.13: the oracle
(perfect foresight) best single round trip is 1.134 final, and the extra
tenth comes from compounding a second leg.

**Trades (practice):** buy RAY step 224 → sell step 253 (+9.9% equity);
buy SOL step 254 → held to the end (+4.7%). The leg-2 pick (SOL over ETH
and RAY) is what the deepest-dip rule buys: SOL gained the most after step
254 (+5.2% vs ETH +4.0%, RAY +2.3%).

## Anti-overfitting

The practice window was split into two halves (144 + 144 steps), each run
with a fresh 1 BTC:

| | score | final BTC | drawdown | trades |
|---|---|---|---|---|
| Full window (288) | 1.1185 | 1.1460 | 2.40% | 3 |
| First half (0–143) | 1.0000 | 1.0000 | 0.00% | 0 |
| Second half (144–287) | 1.1185 | 1.1460 | 2.40% | 3 |

- **First half: no trade, no loss.** The flat/choppy first half offers no
  dip ≥ 3% with a ≥ 1% bounce, so the bot correctly stays out instead of
  churning. (Breakout variants tested all *lost* money here, 0.95–0.97 —
  whipsaw — and were rejected.)
- **Second half reproduces the full-window score exactly** (same three
  trades: the 72-close window has warmed up by step 216). With a 96-close
  window the second half scores only 0.9983 — a warm-up artefact (only 80
  closes of history exist by the dip at step 224) — which is why the window
  is 72 closes, not 96.
- **Plateau, not spike.** The 1.1185 result is unchanged across dip
  2.8–3.2 × bounce 0.8–1.2, hiWin 72–120, loWin 12–24, hard stop 1.5–3%,
  cooldown 24/48/96/permanent, legs 2/3/4/unlimited, leg-2 dip 1.0–1.5,
  and leg-2 giveback 2.5–4%. The only sensitive knobs are the ones that
  change *which* dip gets entered (dip ≤ 2.5% admits earlier, worse dips:
  0.93; leg-2 dip ≥ 2% misses the second leg: 1.084).
- **What was rejected as overfit:** dip 2.5% (0.9284 — enters a bad dip and
  stops out), bounce 0 (1.069–1.076 — catches falling knives), early-arm
  trailing (arm 2–3%: exits the rally too early, 1.01–1.07), multi-position
  50/50 splits (1.045 — dilutes the winning leg), breakout entries (best
  1.064, lose in the flat half), forced rotation to a different asset
  (1.078).

## Risks for the final window (11–14 Dec)

- If the final window has **no dip ≥ 3% with a bounce**, the bot trades
  nothing and scores 1.0000 (ranks below every entry that traded).
- If the final window is a **steady rally with no dips**, the dip rule
  never fires; a breakout rule would catch it, but breakout entries lost
  money on the practice window's flat half, so none is included.
- If the final window **trends down**, each leg loses at most ~2% + 0.6%
  fees before the hard stop and 48-step cooldown; repeated bad legs are the
  main downside, bounded by the rarity of the entry signal.
- If the final window has **missing candles** (>2% of steps the window is
  not graded at all), the presumed-fill undo path handles single gaps; it
  was tested by deleting individual candle lines.
