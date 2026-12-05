# STRATEGY.md — BTC Ledger bot

## The game

Start with 1.0 paper BTC. Every 15 minutes the harness sends one candle line per
asset (ETH, SOL, RAY, each quoted in BTC — the price of one whole unit in pBTC),
in that order. Each line is answered with exactly one decision: `hold`, or `buy` /
`sell` a whole percent (20–100) of total holdings. Orders fill at the asset's next
candle open with a 0.3% fee; orders decided on the last step never fill. At the end
every position is sold at its latest close with the same fee. Score = final BTC ×
(1 − worst drawdown of the equity curve), so a gain given back in a pullback costs
twice: once in the final balance, once in the drawdown multiplier.

## The idea

15-minute ratio candles are noisy (per-candle σ ≈ 0.3–0.5%) and a round trip costs
0.6%, so the naive per-candle momentum baseline whipsaws itself to death — it
scores 0.62 BTC on the practice window with 440 trades. This bot does the opposite:
trade rarely, only into a confirmed trend, pyramid into winners, and defend the
equity peak.

1. **Trend entry (per asset, independent).** Enter only when all of these hold:
   - fast EMA(8) above slow EMA(24), close above long EMA(48);
   - long EMA(48) rising over the last 16 steps (regime filter — keeps the bot out
     of dead-cat bounces in downtrends);
   - close at least 0.6% above the close 16 candles ago (momentum confirmation).
   Entry size is 25% of total holdings. No entries in the last 8 steps.
2. **Scale-in (pyramiding).** A second or third asset is bought only once *every*
   held position is at least 2% above its fill price *and* total holdings are above
   the 1 BTC start. Capital concentrates in confirmed winners; in flat/down windows
   the bot typically holds a single 25% position or nothing at all.
3. **Equity-peak de-risk (the only exit).** If total holdings fall 2% below their
   peak, sell every position. After a de-risk the asset waits 48 steps before it
   may re-enter, and the equity peak resets while flat so a re-entry cannot
   instantly re-trigger. There is no per-asset trailing stop and no exit on EMA
   crosses — in backtests those fired on noise and cost more than they saved.
4. **Exact ledger mirror.** The bot tracks its BTC balance and positions with the
   same integer floor arithmetic as the harness (BigInt pBTC; fills at the next
   open, 0.3% fee), so sizing and affordability use the true balances. A pending
   order whose asset has no candle at the next step is rejected by the harness;
   the mirror clears it when that asset's next line arrives later than the fill
   step. A gap in an asset's candles also resets that asset's trend indicators
   (they re-warm from the new close), so a stale EMA can never trigger an entry
   after missing data. No randomness, no time source, no network — two runs
   decide identically.

## Backtests

Exact replay of the harness engine (ported to Python) on the practice window plus
nine 3-day windows of Binance 15-minute klines (ETHBTC, SOLBTC, RAY/BTC via
RAYUSDT÷BTCUSDT), Nov 7 – Dec 5 2026. Score in BTC (1.000 = hold, no trades).

| window | regime (ratio moves) | score | final | max drawdown |
|---|---|---|---|---|
| practice Dec 1–4 | ETH +9.5%, SOL +7.1%, RAY +9.9% | **1.047** | 1.063 | 1.51% |
| Nov 17–20 | SOL +6.6%, RAY +3.6% | 0.997 | 1.008 | 1.05% |
| Nov 20–23 | flat/down | 0.986 | 0.993 | 0.71% |
| Nov 24–27 | flat | 0.993 | 0.999 | 0.64% |
| Nov 27–30 | flat | 0.978 | 0.991 | 1.25% |
| Nov 7–10 | down | 0.977 | 0.995 | 1.85% |
| Nov 10–13 | down | 0.997 | 1.001 | 0.43% |
| Nov 13–16 | down | 0.988 | 0.997 | 0.88% |
| Nov 30–Dec 3 | mild up | 0.981 | 0.994 | 1.34% |
| Dec 2–5 | ETH +11.8%, RAY +6.8% | 1.010 | 1.033 | 2.19% |

Mean score 0.995, worst window 0.977, 19 trades total across the ten windows.
For comparison on the same windows: hold-everything scores 1.000 by definition
(but takes no prize — it never trades), buy-33%-of-each-at-the-open scores 0.970
mean / 0.907 worst, and the kit's momentum baseline scores 0.621 on practice.

The design trades a little upside in strong uptrends (it enters only after
confirmation and pyramids gradually) for a worst case near 0.98 instead of 0.90:
the drawdown multiplier is what kills aggressive bots, so the bot defends the
peak first and chases the trend second.

## Local grade

`node cli/makefun.mjs grade-local --kit <kit> --bot <this repo> --driver process`
on the practice window: score **1,046,682,249,348 pBTC (1.047 BTC)**, final
1.0628 BTC, worst drawdown 1.51%, 3 trades (one per asset), 0 rejected decisions,
both executions reproduced byte for byte — identical to the Python backtest.
