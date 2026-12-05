# btc-ledger-bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/bingx12/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/bingx12/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

**BTC Ledger bot** — a trend-following trading program for make.fun's "BTC Ledger:
Trade 14 Assets, Keep the Most BTC" bounty ($50 USDC, top 3 paid). It starts with
1.0 paper BTC and trades ETH, SOL and RAY against BTC on 15-minute candles,
scored on the BTC it finishes with times one minus its worst drawdown.

## How it trades

- **Trend entry:** fast EMA(8) above slow EMA(24), close above long EMA(48), the
  long EMA rising, and the close 0.6% above the close 16 candles ago. Buys 25% of
  total holdings.
- **Scale-in:** a second or third asset is only bought once every held position is
  at least 2% above its fill price and total holdings are above the 1 BTC start —
  capital pyramids into confirmed winners.
- **De-risk:** if total holdings fall 2% below their peak, sell everything. The
  only exit; there is no per-asset trailing stop.
- **Exact mirror:** balances and positions are tracked with the same integer floor
  arithmetic as the harness (BigInt pBTC), so sizing uses the true balances.
  Deterministic — no randomness, no network, no clock.

See [STRATEGY.md](STRATEGY.md) for the full design and backtest numbers
(practice window: score 1.047 BTC, final 1.063 BTC, worst drawdown 1.51%).

## Run it

```sh
node main.ts
```

Reads one JSON candle line per asset on stdin, answers each with one JSON
decision on stdout, exits at end of input. Node 22.18 or later (runs the
TypeScript as-is). No dependencies, no network, no configuration.

---

<sub>Entered on [make.fun](https://make.fun/?ref=k6eq9xtw&utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards</sub>
