# areiōn

Read-only USDC arbitrage scanner and experimental atomic executor. Requires Node 22.
Run `npm ci --ignore-scripts`, `npm test`, then `npm start` and open http://127.0.0.1:8794.
Docker Compose binds to loopback; use authenticated HTTPS and configure PUBLIC_ORIGIN for remote controls. Trading is **not enabled**.

## Route screening and pool visibility
- Keep the existing discovery of smaller DEX families across the networks in seed.json. The two largest exchange families per network remain excluded. DexPaprika supplies pool metadata; DEX Screener supplies price and USD liquidity.
- Rank 3–5 distinct pools with at least $10,000 reported liquidity, on a single chain, using exactly 10 native USDC in and out. The token address, not its symbol, determines USDC identity. Networks without a verified Circle-issued native USDC address cannot produce eligible cycles. Cross-chain execution is deliberately excluded.
- Price and constant-product math (including existing SyncSwap/Equalizer indicative reads) are only **shortlisting**. They cannot authorize execution. The UI displays each selected route's ordered DEX, pair, pool address and reported USD liquidity, as well as paginated priced pool inventory. Reported liquidity is not a guarantee of executable liquidity.
- Wallet connection is read-only and filters the displayed server routes by wallet chain; the executor's bankroll is separate.

## Single executor and eth_call gate
- `contracts/AreionExecutor.sol`: one instance per Arbitrum, Base or Sonic chain, initially paused, immutable native USDC (Circle registry), separate immutable owner and replaceable operator. Contract wallet holds USDC. Every hop executes inside one EVM transaction; a failed hop or insufficient USDC increase reverts the full route. **A mined revert still costs native gas.**
- Off-chain `calls[]` carries low-level swap payloads. The initial reviewed **schema** supports one direct V2-compatible ERC-20 swap per hop. Each router must be approved by the owner with a verified factory; the actual factory pair must equal the selected pool. No arbitrary selectors, multicalls, delegatecalls or intermediate custody outside the executor; exact allowance is set and reset, and only the previous hop's actual output is spent. Intermediate ERC-20 tokens need not be USDC; full-path simulation tests their actual buy and sell behavior through vetted routers. Pancake V3, Camelot, Equalizer, Beets, and other incompatible routers need separate vetted schemas before simulation. A V2-compatible fork still needs individual review.
- `execution.cjs`: a configured executor gets simulated through `eth_estimateGas` and `eth_call` at the same recent block and exact 10 USDC input. The final call enforces gas cost in USDC plus 0.02 USDC minimum net. Arbitrum's estimate includes parent-chain data gas; Base uses GasPriceOracle L1 fee upper-bound and operator-fee reads; gas units and native/USDC rate are buffered. Fee caps are included in calls; actual future inclusion costs can vary. Missing fees, missing mappings, stale data, revert, identity mismatch, pause, or insufficient profit fail closed. Only three configured profitable candidates are attempted per scan. A passing simulation expires at its route deadline and is **not** proof of safety: owner-restricted sells, tax changes, rebase, blacklist changes, upgrades, MEV and changing market state may affect future execution. Review tokens and routers independently.
- **No signing, approvals from the UI, deployment, funding, or broadcasting.** This is intentionally a simulation-only review branch, not audited or production-ready.

## Optional executor simulation configuration
Set the server-only environment variable `EXECUTOR_CONFIG` to an absolute JSON file path (keep outside this repository, never store private keys). The file maps supported chain IDs to real, independently reviewed and deployed executor and operator addresses, exact vetted router mappings keyed by discovery DEX ID, and fee caps:
```json
{
  "146": {
    "executor": "REPLACE_WITH_DEPLOYED_EXECUTOR_ADDRESS",
    "operator": "REPLACE_WITH_CONFIGURED_OPERATOR_ADDRESS",
    "routers": {"REPLACE_WITH_DEX_ID": "REPLACE_WITH_REVIEWED_V2_ROUTER_ADDRESS"},
    "maxFeePerGasWei": "REPLACE_WITH_WEI_CAP",
    "maxPriorityFeePerGasWei": "REPLACE_WITH_TIP_CAP",
    "maxGasLimit": "REPLACE_WITH_GAS_LIMIT"
  }
}
```
This is a template, not a deployable configuration. A simulation requires an executor with appropriate test balances, reviewed routers, unpaused for the authorized operator; begin with local test/fork networks, never fund before independent review. Without configuration the dashboard explicitly shows Not verified. No mainnet addresses except native USDC are bundled as execution targets. 
For Docker configuration mount the reviewed config as a read-only file and pass its in-container path as EXECUTOR_CONFIG.

## Sources
- Native USDC: https://developers.circle.com/stablecoins/usdc-contract-addresses
- RPC: https://ethereum.org/developers/docs/apis/json-rpc/
- Arbitrum fees: https://docs.arbitrum.io/arbitrum-essentials/how-to-estimate-gas
- Base fees: https://docs.base.org/specifications/transactions/network-fees

## Tests and release
`npm test` runs fixed-USDC screening tests, mocked-RPC gate tests, and Solidity compile + a local Ganache EVM integration test for access control, exact input, approved pools, allowance cleanup, invalid routes, blocked intermediate sells and token-balance rollback. It does not verify live DEX routers. GitHub Actions checks JS, tests and Docker build; main deployment stays unchanged until review and merge.
