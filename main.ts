// BTC Ledger v2 — "Dip-Bounce Two-Leg" (revised).
//
// Strategy (see STRATEGY.md for the full reasoning):
//   - One position at a time, always 100% of holdings.
//   - Enter on a confirmed bounce off a deep dip: close >= 3.0% below the
//     highest close of the last 72 closes AND >= 1.0% above the lowest close
//     of the last 16 closes. Later legs use a shallower dip (1.5%).
//   - When several assets pass the entry test on the same step, buy the one
//     with the deepest dip (strongest signal), not the first in line order.
//   - Exit leg 1 with a trailing stop: once the peak since entry is >= 5%
//     above the entry, sell when the close falls >= 1.5% below the peak.
//   - Later legs use a wider trailing stop (5% arm, 3.0% giveback) so normal
//     pullbacks do not shake them out; it never fired on the practice window
//     but protects a final window whose move reverses before the end.
//   - Hard stop: close >= 2% below the entry sells at once, then a 48-step
//     (12-hour) cooldown before any new entry — a stop is a pause, not a
//     lifetime ban. Unlimited legs: every confirmed dip is a fresh chance.
//   - All prices are BigInt (pBTC integer strings can exceed 2^53); the only
//     floats are percentage comparisons against coarse thresholds, exactly as
//     swept offline. Fully deterministic: no clock, no randomness, no network.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line in on stdin, one
// JSON decision line out on stdout, in lockstep; exit at EOF. A buy or sell
// fills at the open of the asset's next candle. The replay fills every
// order of a step before that next step's first line is sent, so once the
// step has advanced past a pending order's decision step, the bot treats
// the order as filled for the purpose of deciding (presumed fill) — the
// exact fill price and balance are still only booked when the asset's own
// line arrives, and if that line never comes at the fill step the order
// was rejected and the presumption (and any buy decided on it) is undone.
// A buy's spend is therefore computed at its fill, from the BTC balance
// then, which equals the total holdings at its decision: the bot only ever
// buys while flat, and no other order can fill in between.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;

// --- Tuned parameters (swept offline on the practice window; the winning
// --- point sits on a wide plateau, not a spike — see STRATEGY.md). ---
const DIP = 3.0; // % below the 72-close high for a first-leg entry
const BOUNCE = 1.0; // % above the 16-close low for any entry
const HI_WIN = 72; // closes defining the dip high (18 hours)
const LO_WIN = 16; // closes defining the bounce low (4 hours)
const ARM = 5.0; // % peak gain that arms the trailing stop
const GIVEBACK = 1.5; // % fall from the peak that triggers the trailing exit
const HARD_STOP = 2.0; // % fall from the entry that triggers the hard stop
const COOLDOWN = 48; // steps to wait after a hard stop before re-entering
const LEG2_DIP = 1.5; // dip threshold for legs after the first
const LEG2_ARM = 5.0; // trailing arm for later legs
const LEG2_GIVEBACK = 3.0; // trailing giveback for later legs (wider)
const SIZE = 100; // % of total holdings per buy

const HOLD = { action: 'hold' };
const ASSETS = ['ETH', 'SOL', 'RAY'];

// (a - b) / b in percent, as a float. a and b are BigInt prices; the float is
// only ever compared with coarse thresholds (3.0, 1.0, 5.0, ...), never used
// to size an order, so its rounding cannot change an amount.
function pctOf(a, b) {
  return Number(((a - b) * 10000n) / b) / 100;
}

// --- Bot state (mirrors the replay engine exactly, in BigInt). ---
const closes = { ETH: [], SOL: [], RAY: [] }; // BigInt closes, per asset
const latest = { ETH: 0n, SOL: 0n, RAY: 0n }; // latest close seen, per asset
let btc = PBTC; // BTC balance in pBTC
const qty = { ETH: 0n, SOL: 0n, RAY: 0n }; // position quantities (10^-12 units)
let pos = null; // { asset, entry, peak, held, leg } — the open position, observed
let pendBuy = null; // { asset, pct, step, leg } — buy decided, awaiting its fill
let pendSell = null; // { asset, qty, step } — sell decided, awaiting its fill
let legsDone = 0; // buys decided so far
let cooldownUntil = -1; // step index before which no new entry is allowed
let t0 = null; // close time of the first line: the window's step 0
let curStep = -1; // step index of the last line processed
let stepAssets = new Set(); // assets that had a line in curStep

function stepOf(t) {
  return Math.round((t - t0) / STEP_MS);
}

// The step just ended (prevStep): any pending order whose fill step was
// prevStep but whose asset had no line then was rejected — undo it. A buy
// decided on a sell that turns out rejected is undone too: the replay
// rejected it at decision time (its spend exceeded the BTC balance, since
// the position it assumed sold is still held).
function finalizeStep(prevStep, assetsSeen) {
  if (pendSell !== null && pendSell.step + 1 === prevStep && !assetsSeen.has(pendSell.asset)) {
    const sellStep = pendSell.step;
    pendSell = null;
    if (pendBuy !== null && pendBuy.step > sellStep) pendBuy = null;
  }
  if (pendBuy !== null && pendBuy.step + 1 === prevStep && !assetsSeen.has(pendBuy.asset)) {
    pendBuy = null;
  }
}

// The entry signal of one asset from its closes so far: the dip from the
// highest of the last HI_WIN closes and the bounce from the lowest of the
// last LO_WIN closes. Null while the windows are still warming up.
function signal(asset) {
  const h = closes[asset];
  if (h.length <= Math.max(HI_WIN, LO_WIN)) return null;
  let hi = h[h.length - 1];
  let lo = h[h.length - 1];
  for (let i = Math.max(0, h.length - HI_WIN); i < h.length; i++) {
    if (h[i] > hi) hi = h[i];
  }
  for (let i = Math.max(0, h.length - LO_WIN); i < h.length; i++) {
    if (h[i] < lo) lo = h[i];
  }
  const cur = h[h.length - 1];
  return { dip: pctOf(cur, hi), bounce: pctOf(cur, lo) };
}

// Whether the bot is flat for the purpose of deciding an entry: either no
// position is observed open, or a sell is pending whose fill step has
// already begun (presumed filled — see the header note).
function isFlat(step) {
  return pos === null || (pendSell !== null && step > pendSell.step);
}

// Resolve this asset's pending order against the line that just arrived.
// A fill happens only when this line is the very next step after the
// decision and at this line's open; a later line means the order was
// rejected and nothing changed. A buy's spend is computed here, at the
// fill, from the BTC balance then (see the header note).
function resolvePending(asset, step, open) {
  if (pendBuy !== null && pendBuy.asset === asset) {
    if (step === pendBuy.step + 1) {
      const spend = (btc * BigInt(pendBuy.pct)) / 100n;
      const q = ((spend * 9970n) / 10000n * PBTC) / open;
      if (q > 0n) {
        btc -= spend;
        qty[asset] += q;
        pos = { asset, entry: open, peak: open, held: 0, leg: pendBuy.leg };
      }
    }
    pendBuy = null;
  }
  if (pendSell !== null && pendSell.asset === asset) {
    if (step === pendSell.step + 1) {
      const gross = (pendSell.qty * open) / PBTC;
      btc += (gross * 9970n) / 10000n;
      qty[asset] -= pendSell.qty;
      pos = null;
    }
    pendSell = null;
  }
}

// The decision for one candle line.
function decide(line) {
  let c;
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const asset = c.asset;
  const t = c.t;
  const open = c.open;
  const close = c.close;
  if (
    typeof asset !== 'string' ||
    !ASSETS.includes(asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  if (t0 === null) {
    t0 = t;
    curStep = 0;
  }
  const step = stepOf(t);
  if (step > curStep) {
    finalizeStep(curStep, stepAssets);
    curStep = step;
    stepAssets = new Set();
  }
  stepAssets.add(asset);
  const o = BigInt(open);
  const k = BigInt(close);
  resolvePending(asset, step, o);
  closes[asset].push(k);
  latest[asset] = k;

  // --- In a position: exits for this asset. ---
  if (pos !== null && pos.asset === asset) {
    pos.held += 1;
    if (k > pos.peak) pos.peak = k;
    const peakGain = pctOf(pos.peak, pos.entry);
    const curGain = pctOf(k, pos.entry);
    const isLaterLeg = pos.leg >= 2;
    const arm = isLaterLeg ? LEG2_ARM : ARM;
    const giveback = isLaterLeg ? LEG2_GIVEBACK : GIVEBACK;
    if (curGain <= -HARD_STOP) {
      pendSell = { asset, qty: qty[asset], step };
      cooldownUntil = step + COOLDOWN;
      return { action: 'sell', pct: 100 };
    }
    if (peakGain >= arm && pctOf(k, pos.peak) <= -giveback) {
      pendSell = { asset, qty: qty[asset], step };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // --- Flat: entries. One position at a time; a pending buy blocks. ---
  if (!isFlat(step) || pendBuy !== null) return HOLD;
  if (step < cooldownUntil) return HOLD;
  const isLaterLeg = legsDone >= 1;
  const dipT = isLaterLeg ? LEG2_DIP : DIP;
  const my = signal(asset);
  if (my === null || my.dip > -dipT || my.bounce < BOUNCE) return HOLD;
  // Strongest-signal gate: another asset with a deeper dip this step wins;
  // its signal is read from its latest closes (this step's if its line has
  // already arrived, else the previous step's — dips move slowly, so one
  // step of staleness does not change the ranking).
  for (const b of ASSETS) {
    if (b === asset) continue;
    const ob = signal(b);
    if (ob !== null && ob.dip <= -dipT && ob.bounce >= BOUNCE && -ob.dip > -my.dip) {
      return HOLD;
    }
  }
  legsDone += 1;
  pendBuy = { asset, pct: SIZE, step, leg: legsDone };
  return { action: 'buy', pct: SIZE };
}

// Read stdin line by line (split on "\n" alone), answer each line before
// reading the next, and exit at end of input. Nothing else is ever written.
async function* stdinLines() {
  let rest = Buffer.alloc(0);
  for await (const chunk of process.stdin) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise((resolve) => process.stdout.once('drain', resolve));
  }
}
