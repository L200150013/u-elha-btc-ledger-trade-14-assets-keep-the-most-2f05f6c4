// Dip-Bounce Two-Leg bot for the BTC Ledger competition.
//
// Reads one candle line per asset on stdin, answers exactly one JSON
// decision per line on stdout, then exits at end of input. Node 22,
// no dependencies, fully deterministic: no clock, no randomness,
// no network, nothing written to stderr.
//
// All prices arrive as decimal integer strings in pBTC per whole unit
// and can exceed 2^53, so every price is parsed as a BigInt and every
// comparison is done with scaled integer arithmetic. A percentage
// test such as "close is at most 97% of X" is written as
// close * 100 <= X * 97, never as a floating point ratio.
//
// Strategy in one paragraph: the bot holds at most one asset at a
// time, always with the full holdings. Leg 1 buys an asset whose
// close has fallen at least 3.0% below the highest close of the
// previous 96 candles but has bounced at least 1.0% above the lowest
// close of the previous 16 candles. It rides the position until the
// close has first gained 5% from entry and then slips to 98.5% of
// the best close seen since entry, at which point it sells. A close
// 2.0% below entry at any time is a hard stop: sell and never trade
// again. After a trailing-stop exit (and only then) one second leg
// is allowed, on a shallower dip of 1.5% with the same 1.0% bounce,
// held to the end of the window with the same 2.0% stop-loss.
// At most two legs, no trend filter, no rotation, no ladder.

import * as readline from "node:readline";

// --- Tuned thresholds (all comparisons in scaled integers) --------------
const WIN_LONG = 96; // candles looked back for the dip reference high
const WIN_SHORT = 16; // candles looked back for the bounce reference low

// Leg 1 entry: close <= 97% of the 96-close high (dip >= 3.0%).
const DIP1_NUM = 97n;
const DIP1_DEN = 100n;
// Leg 2 entry: close <= 98.5% of the 96-close high (dip >= 1.5%).
const DIP2_NUM = 985n;
const DIP2_DEN = 1000n;
// Both legs: close >= 101% of the 16-close low (bounce >= 1.0%).
const BOUNCE_NUM = 101n;
const BOUNCE_DEN = 100n;
// Leg 1 exit: once the peak close since entry is >= 105% of entry,
// sell when close <= 98.5% of that peak.
const GAIN_NUM = 105n;
const GAIN_DEN = 100n;
const TRAIL_NUM = 985n;
const TRAIL_DEN = 1000n;
// Hard stop: close <= 98% of entry, in either leg.
const STOP_NUM = 98n;
const STOP_DEN = 100n;

type Asset = "ETH" | "SOL" | "RAY";

// Close history per asset, in arrival order. The current line's close
// is appended only after its decision is made, so every window below
// contains strictly earlier closes, as the strategy specifies.
const history = new Map<Asset, bigint[]>();

function closesOf(asset: Asset): bigint[] {
  let list = history.get(asset);
  if (list === undefined) {
    list = [];
    history.set(asset, list);
  }
  return list;
}

function maxOf(list: bigint[], count: number): bigint {
  let best = list[list.length - count];
  for (let i = list.length - count + 1; i < list.length; i++) {
    if (list[i] > best) best = list[i];
  }
  return best;
}

function minOf(list: bigint[], count: number): bigint {
  let best = list[list.length - count];
  for (let i = list.length - count + 1; i < list.length; i++) {
    if (list[i] < best) best = list[i];
  }
  return best;
}

// --- Position state -----------------------------------------------------
// At most one position at a time, always 100% of holdings, so the bot
// only needs to know which asset it holds, the close it entered at,
// and the best close seen since entry. "legs" counts entries used
// (maximum two). "stopped" is latched by the hard stop and blocks
// every later entry.
let holding: Asset | null = null;
let entryClose = 0n;
let peakClose = 0n;
let legs = 0;
let exitedByTrail = false;
let stopped = false;

// Decide one line. Returns the exact JSON text to print.
function decide(asset: Asset, close: bigint): string {
  const past = closesOf(asset);

  if (holding === asset) {
    // We hold this asset: track the peak, then test the exits.
    // The hard stop is checked first so it always wins over the
    // trailing exit on the same candle.
    if (close > peakClose) peakClose = close;
    if (close * STOP_DEN <= entryClose * STOP_NUM) {
      holding = null;
      stopped = true;
      return '{"action":"sell","pct":100}';
    }
    if (
      legs === 1 &&
      peakClose * GAIN_DEN >= entryClose * GAIN_NUM &&
      close * TRAIL_DEN <= peakClose * TRAIL_NUM
    ) {
      holding = null;
      exitedByTrail = true;
      return '{"action":"sell","pct":100}';
    }
    return '{"action":"hold"}';
  }

  if (holding === null && !stopped && legs < 2 && past.length >= WIN_LONG) {
    // Flat and allowed to enter. Leg 1 needs the deep dip; leg 2,
    // only reachable after a trailing-stop exit, the shallow one.
    const high96 = maxOf(past, WIN_LONG);
    const low16 = minOf(past, WIN_SHORT);
    const deepEnough =
      legs === 0
        ? close * DIP1_DEN <= high96 * DIP1_NUM
        : close * DIP2_DEN <= high96 * DIP2_NUM;
    const bounced = close * BOUNCE_DEN >= low16 * BOUNCE_NUM;
    if (deepEnough && bounced) {
      holding = asset;
      entryClose = close;
      peakClose = close;
      legs += 1;
      return '{"action":"buy","pct":100}';
    }
  }

  // Holding a different asset, stopped, out of legs, or no signal.
  return '{"action":"hold"}';
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on("line", (line: string) => {
  const trimmed = line.trim();
  if (trimmed === "") return;
  let asset: Asset;
  let close: bigint;
  try {
    const parsed = JSON.parse(trimmed) as {
      asset?: unknown;
      close?: unknown;
    };
    asset = parsed.asset as Asset;
    close = BigInt(parsed.close as string);
  } catch {
    // A line we cannot parse carries no usable signal; answer hold
    // and keep the stream aligned instead of dying mid-run.
    process.stdout.write('{"action":"hold"}\n');
    return;
  }
  const answer = decide(asset, close);
  closesOf(asset).push(close);
  process.stdout.write(answer + "\n");
});
