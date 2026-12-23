# Areiōn | Can a $10 arbitrage scanner find a real edge?

**V3 · 48-hour paper experiment · Live trading disabled**

We built Areiōn to test a specific hypothesis. With $0.10–$10 of starting capital, a same-chain sequence of swaps can return enough of its starting token to cover pool fees, price impact and buffered gas, with **at least $0.02 left over**.

A visible price difference is only a lead. For example, one screening estimate returned 10.022113 USDC on a 10 USDC input. Estimated gas of 0.047818 USDC turned the apparent gain into a **0.025705 USDC loss**. That earlier estimate illustrates the problem and is excluded from this test.

## Decision fixed before collection

| Outcome after 48 hours | Decision |
| --- | --- |
| At least one valid V3 paper simulation in A, B or C has unrounded net ≥ US$0.02 | **GO** for further research. Keep trading disabled. |
| Zero qualifying observations | **NO-GO** for this model. Stop the paper scanner and publish the negative result with its limitations. |

One qualifying result is enough, even if it occurs only once. A result between $0 and $0.02 is positive but below the decision threshold. A quote, an error, a stale result or a historical dashboard high cannot qualify. We keep measuring for the full window even after a hit.

This decision tests **whether we can observe an opportunity**. It cannot establish daily income, repeatability or realized profit. A NO-GO under poor coverage means insufficient evidence to continue. We will explicitly disclose missing data instead of calling untested routes losses.

## Three strategies, one market feed

| Strategy | Principal | Swaps | Venue and settlement rules |
| --- | --- | --- | --- |
| A · Fixed | 10 native USDC | 3–5 | Smaller venues only, native USDC round trip |
| B · Optimized | 0.10–10 USDC | 2–5 | Smaller venues only, best estimated size per route |
| C · Mixed | $0.10–$10 equivalent | 2–8 | A major settlement leg and a smaller venue, starting and ending in native USDC or a supported wrapped gas token |

B and C use 20 sizes, including 0.333. The venue ranking groups exchange families by reported 24-hour volume on each network. A and B exclude the top two. C allows them only at entry or exit. The graph requires distinct pools, no repeated intermediate token and at least $10,000 of reported liquidity per pool. We keep each cycle on one chain. No bridges, borrowed capital or wallet deposits enter this experiment.

## What counts as verification?

1. **Discover.** [market.js](market.js) combines DEXPaprika, DEX Screener, selected on-chain quotes, LI.FI reference prices and RPC gas prices. Discovery covers more networks than the verification layer.
2. **Screen.** [paper.cjs](public/paper.cjs) ranks bounded graph searches on shared observations. Its depth model and default 30 bps fee assumption are approximations. One top or rotating candidate per strategy per scan can advance. When none of the eligible estimates is positive, we also test a control. A screened path count is not a count of independent trades.
3. **Simulate.** [Paper.sol](contracts/Paper.sol) runs in temporary read-only RPC state with a synthetic balance and calls the actual supported pool contracts. Two providers must agree on the block hash and returned token amount. V3 checks freshness and canonicality. No transaction is signed or broadcast. The current provider pairs cover Avalanche, Arbitrum, Base, Optimism, Polygon and Sonic, subject to adapter and provider availability.
4. **Price the result.** Gross USD is the measured change in settlement tokens at the reference price. The model subtracts buffered gas using the higher provider cost, including modeled rollup charges where applicable. The resulting USD net is compared with $0.02 before display rounding. The paper comparison is separate from the legacy executor status in the USDC route inspector.

The simulation does not guarantee inclusion, account for every competitor or prove token safety. The modeled net excludes hosting, setup, recovery and future failed transaction costs. Multiple observations of one price gap cannot be added together as revenue.

## Evidence and reporting

The [observer](research/observer.py) starts a single 48-hour clock when initialized against the running paper service. It reads the local state about every two seconds. It counts each fresh scan timestamp once within the interval from start inclusive to end exclusive. The original start and deadline survive restarts. The dashboard resets its counters hourly, so the observer records individual results rather than adding dashboard totals.

We retain bounded hourly aggregates, best-result evidence and compact identifiers for observed positive cycles. We do not archive raw market feeds. The distinct-cycle estimate uses chain, ordered pools and directional token symbols, ignoring rotation and size. Symbol collisions are possible because the comparison endpoint does not return every token address. Distinct counts do not determine the verdict.

The final report will show UTC boundaries, observed scans, coverage gaps, attempts, completed checks, positive checks, qualifying checks, best net and failure reasons by strategy. A result can be missed during an outage or between polls. Scan gaps and changes in the scanner's own counters are diagnostics, not a guarantee of complete capture. Do not extrapolate from a winning sample or treat a failed RPC call as a losing trade.

## Reproduce the test

- Use Node 22 and Python 3.9 or newer. Run `npm ci --ignore-scripts`, `npm test` and `python -B research/test_observer.py`. Start the local server with `npm start` and choose **Start scan** at [localhost](http://127.0.0.1:8794).
- From a fresh private working directory outside the checkout, run `python /path/to/research/observer.py run`. Use the same directory to resume or to run `python /path/to/research/observer.py status`. Keep the scanner and observer available throughout the test.
- The project experiment uses the explicit `--stop-on-no-go` option. It can stop the shared local scanner only after the deadline if no result qualifies and the server confirms paper mode. Without that option, the observer only reads the scanner. There is no automatic live activation.
- The observer writes a small SQLite checkpoint and a final `results.json`. Publish reviewed aggregate evidence only. Never publish wallet data, credentials or private server configuration.

The tested scanner is [V3 at e660d61](https://github.com/ajmalshaikh7/AI-DEFI-BOT/tree/e660d61ecc3b21d51b25ad38a51c35d2e123024f). Earlier wallet and contract design notes are preserved in [the legacy technical reference](research/legacy-reference.md). They are historical documentation. V3 forces the trading gate off.
