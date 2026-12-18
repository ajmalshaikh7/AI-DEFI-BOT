# Areiōn

Areiōn screens same-chain arbitrage routes. Its Node service simulates the full route against a configured executor. The service never signs or broadcasts trades. The contract is experimental and has no independent security audit.

## Run locally

Use Node 22 with npm. Run `npm ci --ignore-scripts`, then `npm test`, then `npm start`. Open http://127.0.0.1:8794 and choose **Start scan**. Production installs use `npm ci --omit=dev --ignore-scripts`. Docker Compose binds to loopback. Configure authentication, HTTPS and PUBLIC_ORIGIN before exposing the console remotely.

The browser wallet connection is read-only. It filters displayed routes by network. Simulation checks the executor's own USDC balance. No server wallet key is needed.

## Route rules

- Screen 3–5 distinct pools with at least $10,000 of reported liquidity per pool. Each route starts with exactly 10 native USDC and must exit through the same contract address on the same chain. Intermediate tokens can vary. USDC.e cannot substitute for native USDC at either endpoint.
- DexPaprika supplies metadata and DEX Screener supplies pool quotes. The two largest DEX families per network remain excluded. Market estimates, including indicative SyncSwap and Equalizer reads, only rank candidates. The table separates these estimates from full executor simulations. The pool inspector lists each pair, exchange, address and reported liquidity in order.
- Up to three positive, configured candidates are checked per scan. Missing adapters and stale pools are filtered before assigning these slots. The scanner tracks original fetch times and prioritizes refreshing stale legs. The default validity windows are 30 seconds for pool observations, 90 seconds for fee price references and 15 seconds for the simulation block. Fetch times cannot guarantee source freshness.
- The scanner uses LI.FI native-asset and address-checked USDC prices for gas conversion, independently of the candidate pool. The screen can still show indicative estimates with a 1 USD per USDC assumption if conversion data is missing. Such estimates cannot pass simulation.

## Execution and fee checks

One prefunded executor per supported chain can run the entire cycle in a single transaction. There is no bridge. A failed leg or an insufficient final native USDC balance reverts all swaps. A mined failure still consumes gas.

The scanner checks the chain ID, configured runtime bytecode hash, native USDC, operator, pause state and fee policy. After initial gas sizing it fetches the latest block again. It prices the final transaction, calls `eth_estimateGas` and `eth_call` with identical capped transaction fields at that block, then rechecks the block hash. Missing information, errors and expired results cannot pass. A blocked sell can fail during initial sizing. The scanner calls the executor for diagnostics and keeps the route blocked.

The transaction input is 10,000,000 micro-USDC. The scanner rounds fees upward with integer arithmetic.

- Reserve 120% of estimated gas units, within the configured gas limit. The simulated EIP-1559 fee cap is the lowest of the configured cap, the owner's on-chain ceiling and 120% of the current base fee plus the configured tip. Sonic also requires room for 110% of the base fee plus tip.
- Arbitrum includes parent-chain posting costs in gas estimation. Base adds a separate data fee upper-bound estimate and operator fee, with 20% headroom. These charges can change before inclusion.
- Convert the native budget to USDC with 5% headroom. Require `minProfit = 20,000 + max(gasBudget, ownerReserve)` in micro-USDC. A 0.008 USDC budget with a lower owner reserve requires at least 10.028 USDC returned.
- The contract enforces the supplied gross minimum, the owner's fixed minimum reserve, and the effective execution gas price ceiling. It cannot independently price native gas in USDC or enforce a future Base data fee. The operator could bypass the scanner's dynamic estimate by calling directly. Keep the owner separate, choose an appropriate reserve and protect the operator key. No broadcasting path is included.

These checks reduce avoidable losses. A simulation at one block cannot certify token safety or predict future order, taxes, liquidity, price changes, inclusion or net profitability.

## Contract policy and compatibility

The owner can pause, change the operator, manage approved router-to-factory mappings and withdraw tokens to the owner while paused. Only the designated operator can execute. Setting the owner as operator also supports owner-only execution. The operator has no withdrawal or administrative privileges when the roles are separate.

The contract stores no routes. Each `(target, data)` instruction contains a fixed 76-byte payload with the V2 selector, exact pool address, output token and minimum output. The contract derives the input token and amount from the actual prior hop, verifies the factory's pair, fixes the recipient to itself, and constructs a single supported swap call. The final hop must deliver at least input plus minimum profit. Standard allowances are exact, reset to zero and checked. The final USDC balance must independently cover the starting balance plus minimum profit.

The only enabled schema is a direct two-token V2-compatible swap. Router and factory selection requires independent review. Arbitrary calls, generic multicalls, V3, vault and other incompatible schemas are excluded. The contract uses its existing prefunded model. No wallet pull, standing wallet permission or live funding was added.

### Optional simulation configuration

The new compact ABI and on-chain fee policy require a matching executor. The old review build is incompatible. Each instance starts paused. The owner must set a positive `setFeePolicy(maxWeiPerGas, reserveMicroUSDC)` while paused before enabling simulation. Verify the intended router and factory independently. Use an isolated local test or fork with test balances first.

The optional server variable `EXECUTOR_CONFIG` points to a JSON file outside the repository. Under Docker, mount it read-only and set the variable to the container's file path. Use a chain ID of 146, 42161 or 8453. The following template intentionally has no real addresses, price limits or secrets. Pin the Keccak-256 hash of the reviewed deployed runtime including immutables. Do not trust a hash supplied by an unknown target.

```json
{
  "146": {
    "executor": "<reviewed executor address>",
    "executorCodeHash": "<0x-prefixed runtime code hash>",
    "operator": "<execution-only address>",
    "routers": {"<discovery DEX ID>": "<approved V2 router address>"},
    "maxFeePerGasWei": "<unsigned decimal string>",
    "maxPriorityFeePerGasWei": "<unsigned decimal string>",
    "maxGasLimit": "<unsigned decimal string>"
  }
}
```

## Local evidence

The dependency lock includes Anvil for disposable loopback EVM tests. The production service excludes the compiler, local node and mock contracts. Tests cover route discovery, stale and mismatched metadata, policy and code mismatches, L2 fees, the micro-USDC boundary, reorgs, failed sells, insufficient profit, rollback, allowance cleanup, operator privileges and withdrawal. The end-to-end test installs local mock token code at the native USDC address inside a disposable chain with ID 146. No live DEX, RPC or wallet is involved.

A controlled comparison with review commit `9a44bfe` used the same three mock V2 pools, deterministic accounts, 10 USDC input, 0.021 USDC gross minimum, Solidity 0.8.30, Shanghai, via IR and 200 optimizer runs. The numbers below are local gas units and encoded bytes. They do not establish live profit. Deployment figures exclude setup calls, including the new one-time fee policy transaction.

| Measurement | Earlier build | This build |
|---|---:|---:|
| Contract deployment gas | 1,390,555 | 1,294,836 |
| First three-hop trade gas | 284,168 | 280,660 |
| Subsequent three-hop trade gas | 243,128 | 239,620 |
| Encoded transaction data | 1,508 bytes | 836 bytes |

## References

- [Circle native USDC registry](https://developers.circle.com/stablecoins/usdc-contract-addresses)
- [Ethereum JSON-RPC](https://ethereum.org/developers/docs/apis/json-rpc/) and [EIP-1559](https://eips.ethereum.org/EIPS/eip-1559)
- [Arbitrum gas estimates](https://docs.arbitrum.io/arbitrum-essentials/how-to-estimate-gas), [Base fees](https://docs.base.org/specifications/transactions/network-fees) and [Sonic gas pricing](https://docs.soniclabs.com/sonic/build-on-sonic/gas-pricing)
- [LI.FI token lookup](https://docs.li.fi/api-reference/fetch-information-about-a-token)
- [OpenZeppelin ERC-20 helpers](https://docs.openzeppelin.com/contracts/5.x/api/token/erc20)
