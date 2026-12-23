> Historical reference only. The V3 release disables wallet spending. See the [current experiment](../README.md).

# Areiōn

Areiōn screens same-chain arbitrage routes. The Avalanche C-Chain wallet console can execute a capped run after wallet approval. Other chains remain simulation-only. The Node scanner never receives wallet keys and cannot initiate a trade. The experimental contract has no independent security audit.

## Avalanche wallet flow

1. Open the console over trusted HTTPS or localhost. Use an Avalanche account in a browser extension or wallet browser that exposes an EIP-1193 provider. The picker supports EIP-6963 discovery. Wallets without an injected provider need a separate connector. Choose **Start scan**. Connecting alone grants no spending permission.
2. Open **Avalanche settings**. The defaults are conservative trial limits. No optimal settings or live profitability have been established. Review each spending request in your wallet. Use an isolated account and verify the domain.
3. Choose **Deploy executor** once per owner, or paste an existing matching address and **Verify executor**. The wallet must support contract creation. The executor starts paused. Both the wallet and the Avalanche endpoint must return the expected runtime code including owner and USDC. Keep the address and transaction receipts. An earlier contract version will fail verification.
4. **Fund to 10 USDC** transfers only the difference to the verified executor. No wallet allowance is created. The executor holds the USDC until you close the run. Do not send other assets.
5. **Approve capped run** signs an owner transaction to authorize a separate gas account and top it up to the chosen AVAX budget. The session checks both V2-compatible router and factory pairs against the pinned addresses and bytecode. The tab must stay open. If the scan is already running, new qualifying quotes can be submitted automatically without additional prompts.
6. **Stop scan** cancels local submissions immediately and changes the server scan ID. Submitted transactions can still settle. Stopping the scanner, changing limits or closing the tab does not revoke authority on-chain. A restart needs fresh approval. **Close and withdraw USDC** revokes the operator on-chain, pauses trading and returns all executor USDC. **Return unused AVAX** uses a separate native transfer to the original owner, which must be a regular account. Recovery costs extra gas. Wait for pending receipts before retrying any action.

| Default | Scope |
|---|---|
| 10 native USDC | Fixed amount reused per cycle, with no automatic top-up |
| 0.02 USDC | Minimum estimated net profit after the buffered gas reserve |
| 12 gwei | Maximum fee per gas on automatic transactions |
| 0.01 AVAX | Total automatic gas budget per approved run |
| 3 attempts over 10 minutes | First limit reached wins. A failed or uncertain submission halts the run. |
| 0.04 AVAX | Local setup fee budget, tracked per owner on this browser. Recovery is separate. |

The owner approves setup requests. A wallet can adjust their fees. Inspect the final values. Setup accounting uses local browser storage, so switching devices or clearing storage resets the local tally. A pending or failed request may retain its full reservation. The contract enforces expiry, successful route count, native USDC, the fee price limit, and a gross floor. Browser checks additionally count attempts, budget for fees and halt on errors. A failed transaction cannot increment a contract counter because all contract state rolls back.

The gas account is created locally using browser randomness. Its key is encrypted in IndexedDB with a non-exportable browser key. This does not protect against compromised same-origin scripts or device access. The operator can spend its gas balance and attempt trades within contract limits until expiry or revocation. Never fund it with extra assets. Recover the AVAX before clearing browser data or changing device or origin. If you lose the gas key, the USDC can still be recovered by the owner from the executor using closeRun. The application never needs an owner's private key, seed phrase or password.

## Run locally

Use Node 22 with npm. Run `npm ci --ignore-scripts`, then `npm test`, then `npm start`. Open http://127.0.0.1:8794 and choose **Start scan**. Production installs use `npm ci --omit=dev --ignore-scripts`. Docker Compose binds to loopback. Configure authentication, HTTPS and PUBLIC_ORIGIN before exposing the console remotely.

The scan switch is shared by clients on a server. Only the wallet tab can approve a run. Configure trusted authenticated access before remote use. The browser uses the Avalanche C-Chain RPC directly. No unattended server signing is included.

## Route rules

- Screen 3–5 distinct pools with at least $10,000 of reported liquidity per pool. Each route starts with exactly 10 native USDC and must exit through the same contract address on the same chain. Intermediate tokens can vary. USDC.e cannot substitute for native USDC at either endpoint.
- DexPaprika supplies metadata and DEX Screener supplies pool quotes. The two largest DEX families per network remain excluded. Market estimates, including indicative SyncSwap and Equalizer reads, only rank candidates. The table separates these estimates from full executor simulations. The pool inspector lists each pair, exchange, address and reported liquidity in order.
- Up to three positive, server-configured candidates are checked per scan. The browser separately rechecks up to three fresh Avalanche candidates for Pangolin V2 and Trader Joe V1. Missing adapters and stale pools are filtered before assigning these slots. The scanner tracks original fetch times and prioritizes refreshing stale legs. The default validity windows are 30 seconds for pool observations, 90 seconds for fee price references and 15 seconds for the simulation block. Fetch times cannot guarantee source freshness.
- The scanner uses LI.FI native-asset and address-checked USDC prices for gas conversion, independently of the candidate pool. The screen can still show indicative estimates with a 1 USD per USDC assumption if conversion data is missing. Such estimates cannot pass simulation.

## Execution and fee checks

One prefunded executor per supported chain can run the entire cycle in a single transaction. There is no bridge. A failed leg or an insufficient final native USDC balance reverts all swaps. A mined failure still consumes gas.

The scanner checks the chain ID, configured runtime bytecode hash, native USDC, operator, pause state and fee policy. After initial gas sizing it fetches the latest block again. It prices the final transaction, calls `eth_estimateGas` and `eth_call` with identical capped transaction fields at that block, then rechecks the block hash. Missing information, errors and expired results cannot pass. A blocked sell can fail during initial sizing. The scanner calls the executor for diagnostics and keeps the route blocked.

The transaction input is 10,000,000 micro-USDC. The scanner rounds fees upward with integer arithmetic.

- Reserve 120% of estimated gas units, within the configured gas limit. The simulated EIP-1559 fee cap is the lowest of the configured cap, the owner's on-chain ceiling and 120% of the current base fee plus the configured tip. Sonic also requires room for 110% of the base fee plus tip.
- Arbitrum includes parent-chain posting costs in gas estimation. Base adds a separate data fee upper-bound estimate and operator fee, with 20% headroom. These charges can change before inclusion.
- Convert the native budget to USDC with 5% headroom. Require `minProfit = selectedFloor + max(gasBudget, ownerReserve)` with a floor of at least 20,000 in micro-USDC. A 0.008 USDC budget with a lower owner reserve requires at least 10.028 USDC returned.
- The contract enforces the supplied gross minimum, the owner's fixed minimum reserve, and the effective execution gas price ceiling. It cannot independently price native gas in USDC or enforce a future Base data fee. The operator could bypass the scanner's dynamic estimate by calling directly. Keep the owner separate, choose an appropriate reserve and protect the operator key. The wallet signs only a verified route. The browser then repeats eth_call at latest, checks scan identity and expiry, and sends the exact signed envelope. It verifies the receipt and the executor event before considering another trade.

These checks reduce avoidable losses. A simulation at one block cannot certify token safety or predict future order, taxes, liquidity, price changes, inclusion or net profitability.

## Contract policy and compatibility

The owner can pause, change the operator, manage approved router-to-factory mappings and withdraw tokens to the owner while paused. Only the designated operator can execute. Setting the owner as operator also supports owner-only execution. The operator has no withdrawal or administrative privileges when the roles are separate.

The contract stores no routes. Each `(target, data)` instruction contains a fixed 76-byte payload with the V2 selector, exact pool address, output token and minimum output. The contract derives the input token and amount from the actual prior hop, verifies the factory's pair, fixes the recipient to itself, and constructs a single supported swap call. The final hop must deliver at least input plus minimum profit. Standard allowances are exact, reset to zero and checked. The final USDC balance must independently cover the starting balance plus minimum profit.

The only enabled schema is a direct two-token V2-compatible swap. Router and factory selection requires independent review. Arbitrary calls, generic multicalls, V3, vault and other incompatible schemas are excluded. Funding is prefunded USDC. No transferFrom or standing wallet permission is required from the owner.

### Optional server simulation configuration

Avalanche browser execution needs no server configuration file. The compact ABI and on-chain fee policy require a matching executor for server simulations. The old review build is incompatible. Each instance starts paused. The owner must set a positive `setFeePolicy(maxWeiPerGas, reserveMicroUSDC)` while paused before enabling simulation. Verify the intended router and factory independently. Use an isolated local test or fork with test balances first.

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

## Build and release

Use `node compile.cjs --write` to reproduce the browser artifact after a contract change. Check the new creation hash and update the expected value in public/avalanche.js after review. The test command verifies compiler output and checks the vendored browser library against the locked npm dependency and its integrity digest. The vendored ethers library is distributed under its MIT license in public/ethers-LICENSE.md.

A successful main push check is the release signal for the existing EC2 timer. Ensure the host copies the complete public directory, including the contract JSON and compressed browser library. Older images can run the scanner plus wallet console without server dependencies. Server-side simulation additionally needs execution.cjs, package files and production npm dependencies. Verify /health, /run, the wallet controls and the current release on the target host. A successful CI run alone does not verify the deployment.

## Local evidence

The dependency lock includes Anvil for disposable loopback EVM tests. The production service excludes the compiler, local node and mock contracts. Tests cover route discovery, stale and mismatched metadata, policy and code mismatches, L2 fees, the micro-USDC boundary, reorgs, failed sells, insufficient profit, rollback, allowance cleanup, operator privileges and withdrawal. The end-to-end test installs local mock token code at the native USDC address inside a disposable chain with ID 146. No live DEX, RPC or wallet is involved.

An additional isolated Avalanche test covers the native USDC address, deployment hash, authorized signer, session funding, minimum profit, expired runs, successful trade count and owner recovery. Public Avalanche RPC reads and local fork tests are distinct from a funded mainnet transaction. Gas, exchange rates, submission delays, competition, failed trades, setup and recovery fees all affect net results.

## References

- [Circle native USDC registry](https://developers.circle.com/stablecoins/usdc-contract-addresses)
- [Ethereum JSON-RPC](https://ethereum.org/developers/docs/apis/json-rpc/) and [EIP-1559](https://eips.ethereum.org/EIPS/eip-1559)
- [Arbitrum gas estimates](https://docs.arbitrum.io/arbitrum-essentials/how-to-estimate-gas), [Base fees](https://docs.base.org/specifications/transactions/network-fees) and [Sonic gas pricing](https://docs.soniclabs.com/sonic/build-on-sonic/gas-pricing)
- [LI.FI token lookup](https://docs.li.fi/api-reference/fetch-information-about-a-token)
- [OpenZeppelin ERC-20 helpers](https://docs.openzeppelin.com/contracts/5.x/api/token/erc20)
- [Avalanche RPC](https://build.avax.network/docs/rpcs/c-chain), [Pangolin V2](https://docs.pangolin.exchange/developers/contracts-and-integration-reference/avalanche-v2), [Trader Joe V1](https://developers.lfj.gg/amm/contracts)
- [Injected wallet discovery](https://eips.ethereum.org/EIPS/eip-6963)
