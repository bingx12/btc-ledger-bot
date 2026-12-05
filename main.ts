// BTC Ledger bot: trend-following with scale-in pyramiding and equity-peak de-risking.
//
// Protocol: agent-fun/btc-ledger/v1. One JSON candle line in per asset per 15-minute step
// (ETH, SOL, RAY, quoted in BTC), one JSON decision out before the next line is sent.
//   in:  {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//   out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}  (N whole, 20..100)
// Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
//
// Strategy (backtested on the practice window 2026-12-01..04 plus nine 3-day Binance
// windows Nov 7..Dec 5; see STRATEGY.md for numbers):
//   - Per-asset trend entry: fast EMA(8) above slow EMA(24), close above long EMA(48),
//     long EMA rising over the last 16 steps, and the close at least 0.6% above the close
//     16 candles ago. Buys 25% of total holdings. No entry in the last 8 steps.
//   - Scale-in: a second/third asset is only bought once every held position is at least
//     2% above its fill price and total holdings are above the 1 BTC start. This pyramids
//     into confirmed winners and keeps the bot mostly in BTC in flat/down windows.
//   - De-risk: if total holdings fall 2% below their peak, sell every position. After a
//     de-risk the asset waits 48 steps before it may re-enter; the equity peak resets
//     while flat, so a re-entry cannot instantly re-trigger.
//   - No other exits: in a real trend the bot holds to the end of the window. Fills are
//     tracked with an exact BigInt mirror of the ledger (same floor arithmetic as the
//     harness), so sizing and affordability decisions use the true balances.
//   - Deterministic: no randomness, no time, no network, no I/O besides stdin/stdout.
//     A missing candle at the next step rejects a pending order; the mirror clears it
//     when the asset's next line arrives later than the fill step.
//
// Run: node main.ts  (Node >= 22.18 runs this erasable TypeScript as-is).

const STEP_MS = 15 * 60_000;
const PBTC = 1_000_000_000_000n; // pBTC per BTC
const QTY_PER_UNIT = 1_000_000_000_000n;
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000
const FEE_DEN = 10000n;
const START_PBTC = PBTC;

const TOTAL_STEPS = 288; // the final window is 288 fifteen-minute steps (RULES.txt)
const NO_ENTRY_TAIL = 8; // no new entries in the last 8 steps

// Strategy parameters (chosen by grid search; see STRATEGY.md).
const FAST = 8;
const SLOW = 24;
const LONG = 48;
const MOM_N = 16;
const MOM_THR = 0.006; // close must beat the close MOM_N candles ago by 0.6%
const SLOPE_N = 16; // long EMA must be rising over this many steps
const BUY_PCT = 25; // percent of total holdings per entry
const SCALE_THR_NUM = 102n; // held positions must be >= 2% above fill price to scale in
const SCALE_THR_DEN = 100n;
const DD_TRIGGER_NUM = 98n; // de-risk when equity < 98% of its peak
const DD_TRIGGER_DEN = 100n;
const DERISK_COOL = 48; // steps to wait before re-entering after a de-risk
const COOLDOWN = 8; // steps to wait before re-entering after any other exit

const HOLD = { action: 'hold' } as const;

const value = (qty: bigint, price: bigint): bigint => (qty * price) / QTY_PER_UNIT;
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

interface Pending {
  t: number;
  side: 'buy' | 'sell';
  amount: bigint; // buy: spend in pBTC; sell: quantity in 1e-12 units
}

interface AssetState {
  closes: number[]; // closes in BTC per unit (float, indicators only)
  emaF: number | null;
  emaS: number | null;
  emaL: number | null;
  emaLHist: number[];
  lastT: number | null; // close time of the previous line for this asset
  held: boolean;
  pending: Pending | null;
  peak: number; // highest close since entry (float)
  entryPx: bigint; // fill price of the current position, pBTC
  cool: number;
}

const states = new Map<string, AssetState>();
function stateFor(asset: string): AssetState {
  let s = states.get(asset);
  if (s === undefined) {
    s = {
      closes: [], emaF: null, emaS: null, emaL: null, emaLHist: [], lastT: null,
      held: false, pending: null, peak: 0, entryPx: 0n, cool: 0,
    };
    states.set(asset, s);
  }
  return s;
}

let t0: number | null = null; // close time of the first line seen
let btc = START_PBTC; // BTC balance, pBTC
const qty = new Map<string, bigint>(); // asset -> quantity in 1e-12 units
const latestClose = new Map<string, bigint>(); // asset -> latest close, pBTC
let invested = 0; // number of assets currently held
let eqPeak = START_PBTC; // peak total holdings, pBTC

/** Total holdings E: BTC balance plus every position at its latest close, no fee. */
function equity(): bigint {
  let e = btc;
  for (const [a, q] of qty) {
    if (q > 0n) e += value(q, latestClose.get(a)!);
  }
  return e;
}

function emaUpdate(prev: number | null, price: number, period: number): number {
  if (prev === null) return price;
  const alpha = 2 / (period + 1);
  return price * alpha + prev * (1 - alpha);
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' || !Number.isSafeInteger(t) ||
    typeof open !== 'string' || typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const tt = t as number;
  const o = BigInt(open as string);
  const cl = BigInt(close as string);
  if (t0 === null) t0 = tt;
  const k = Math.round((tt - t0) / STEP_MS); // step index in this window
  const s = stateFor(a);
  const openF = Number(o) / 1e12;
  const closeF = Number(cl) / 1e12;

  // Settle a pending order for this asset: it filled at this candle's open when this
  // is the very next step; if this line is later, the fill window was missed (the
  // asset had no candle at the next step) and the order was rejected.
  if (s.pending !== null) {
    if (tt > s.pending.t + STEP_MS) {
      s.pending = null; // rejected (no_candle); balances unchanged
    } else if (tt === s.pending.t + STEP_MS) {
      const p = s.pending;
      s.pending = null;
      if (p.side === 'buy') {
        const bought = (afterFee(p.amount) * QTY_PER_UNIT) / o;
        if (bought > 0n) {
          btc -= p.amount;
          qty.set(a, (qty.get(a) ?? 0n) + bought);
          s.held = true;
          s.peak = closeF;
          s.entryPx = o;
          invested += 1;
        }
        // bought == 0n: rejected at the fill (zero_qty), nothing changes
      } else {
        const gross = value(p.amount, o);
        const proceeds = afterFee(gross);
        btc += proceeds;
        const left = (qty.get(a) ?? 0n) - p.amount;
        qty.set(a, left);
        if (left <= 0n) {
          s.held = false;
          invested -= 1;
        }
      }
    }
  }
  if (s.cool > 0) s.cool -= 1;

  // A gap in this asset's candles (its line arrives later than the next step)
  // leaves the trend indicators stale: reset them and re-warm from this close.
  // Money state (balances, positions, pending orders) is untouched — the fill
  // settlement above already handled the rejected order. The warmup gate below
  // then keeps the asset out of new entries until LONG + 2 closes accumulate.
  if (s.lastT !== null && tt > s.lastT + STEP_MS) {
    s.closes = [];
    s.emaF = null;
    s.emaS = null;
    s.emaL = null;
    s.emaLHist = [];
    s.peak = 0;
  }
  s.lastT = tt;

  s.closes.push(closeF);
  latestClose.set(a, cl);
  s.emaF = emaUpdate(s.emaF, closeF, FAST);
  s.emaS = emaUpdate(s.emaS, closeF, SLOW);
  s.emaL = emaUpdate(s.emaL, closeF, LONG);
  s.emaLHist.push(s.emaL);

  const E = equity();
  if (invested === 0) eqPeak = E;
  else if (E > eqPeak) eqPeak = E;

  if (s.held && closeF > s.peak) s.peak = closeF;

  // --- exits: only the equity-peak de-risk. Nothing else sells. ---
  if (s.held) {
    const derisk = (E * DD_TRIGGER_DEN) < (eqPeak * DD_TRIGGER_NUM);
    if (derisk) {
      const q = qty.get(a) ?? 0n;
      if (q > 0n) {
        s.pending = { t: tt, side: 'sell', amount: q };
        s.cool = DERISK_COOL;
        return { action: 'sell', pct: 100 };
      }
    }
    return HOLD;
  }

  // --- entries ---
  if (s.cool > 0) return HOLD;
  if (k > TOTAL_STEPS - 1 - NO_ENTRY_TAIL) return HOLD;
  if (s.closes.length < LONG + 2) return HOLD;
  // Scale-in gate: beyond the first position, every held position must be at least
  // 2% above its fill price and total holdings above the 1 BTC start.
  if (invested >= 3) return HOLD;
  if (invested > 0) {
    let allUp = true;
    for (const [x, st] of states) {
      if (!st.held) continue;
      const lastClose = latestClose.get(x)!;
      if (lastClose * SCALE_THR_DEN < st.entryPx * SCALE_THR_NUM) { allUp = false; break; }
    }
    if (!allUp) return HOLD;
    if (E < START_PBTC) return HOLD;
  }
  // Regime: long EMA rising over the last SLOPE_N steps.
  const lh = s.emaLHist;
  if (lh.length <= SLOPE_N || lh[lh.length - 1]! <= lh[lh.length - 1 - SLOPE_N]!) return HOLD;
  // Trend: fast above slow, close above long EMA, momentum over MOM_N candles.
  const h = s.closes;
  if (!(s.emaF! > s.emaS! && closeF > s.emaL!)) return HOLD;
  if (h.length <= MOM_N || !(closeF > h[h.length - 1 - MOM_N]! * (1 + MOM_THR))) return HOLD;

  // Size 25% of total holdings, shrunk to the BTC actually available if needed.
  let pct = BUY_PCT;
  let spend = (E * BigInt(pct)) / 100n;
  let waitingBuys = 0n;
  for (const st of states.values()) {
    if (st.pending !== null && st.pending.side === 'buy') waitingBuys += st.pending.amount;
  }
  if (spend > btc - waitingBuys) {
    const avail = btc - waitingBuys;
    pct = Number((avail * 100n) / E);
    if (pct < 20) return HOLD;
    spend = (E * BigInt(pct)) / 100n;
  }
  s.pending = { t: tt, side: 'buy', amount: spend };
  return { action: 'buy', pct };
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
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
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
