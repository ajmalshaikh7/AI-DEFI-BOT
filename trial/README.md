# Relay 1.3 | Gnosis session trial

With Node 22 installed, extract the ZIP, run Start.cmd and open http://127.0.0.1:8793 in a browser. Keep the tab open and the computer awake. Paper scanning starts immediately. No wallet access is needed. Offline demo uses invented data. Public RPC connectivity, rate limits and tab suspension affect coverage.

## Session design

This build has real spending disabled in config.js. It has not been independently audited. Do not fund it before independent review of the code, pool contracts and deployment bytecode and explicit live approval. The paper UI intentionally disables authorization. The fork test exercises the session separately without sending any funds to Gnosis.

After review and activation, use one tab and a dedicated Gnosis wallet. Authorization involves a wallet connection and a one-time contract creation transaction for 5 native xDAI plus deployment gas. Save the deployment hash and vault address. There are no token allowances or requests for seed phrases. Native xDAI is not guaranteed to equal a dollar.

- 4.99 xDAI stays in the vault for reuse. The operator wraps the selected input, swaps through distinct allowed pools and unwraps in one atomic transaction. The gain is immediately paid to the owner's address. The full principal is returned when the owner closes the vault.
- 0.01 xDAI funds an ephemeral operator address for gas. The signer exists only in this page's memory. It cannot withdraw principal. Do not top it up. Session expiry is 24 hours or 100 successful trades. The app signs one trade at a time, only after validation. The owner's wallet does not sign individual trades.
- Keep this tab open until closing. Refresh, browser crashes or closing the page lose the signer and any unspent gas reserve. A fresh tab can still withdraw principal using the saved vault address and the original wallet. No private keys are stored in local storage. Closing a vault from the original tab also tries to sweep unused gas to an ordinary owner account. Refunds may fail or leave dust. Do not count on a gas refund.
- Pause stops new submissions from this page. It cannot cancel pending transactions or revoke a session on chain. Close & withdraw uses the original wallet for a separate transaction plus gas. The owner can call withdraw() directly on the vault after expiry or if the app is unavailable. Never sign a second deployment to recover a previous one.
- Live scanning is browser based. This is not a hosted daemon. No deployment or renewal happens automatically. A failed or uncertain submission halts trading. Verify receipts before relying on displayed payouts. Setup, failed gas and withdrawal costs are excluded from the individual trade net.

## Checks

GeckoTerminal and Gnosis RPC supply the scanner. Volume >= $1,000 over 24 hours and depth >= $10,000. Tests 0.5, 1, 2, 3 and 4.9 WXDAI on 2–4 swaps with a 0.30% V2 fee assumption. Only two WETH/WXDAI pair addresses are configured for the trial contract. Other pools are observation only. The model requires matching size and route over three consecutive blocks, with successive estimated net values between 80% and 125% of the last value. PublicNode cross-checks token order, block hash, reserves and gas. Execution checks code, owner, nonce, balance, eth_call and gas estimate before signing. The vault restricts caller, approved pairs, trade count, input, deadline, expiry and price. It requires input plus 0.005 xDAI, a 0.1% buffer and 700,000 times the gas price cap. It also checks principal preservation. Estimates do not guarantee profitability. A reverted trade can consume gas. The signer and local code must be protected.

## Reproduction

node test.cjs
node workflow-test.cjs

Development only, install ethers 6.17.0, solc 0.8.30 and ganache 7.9.2 in an isolated development environment. Run node build.cjs to rebuild artifact.json. Run node fork.cjs to exercise the session on a private fork with public Gnosis data reads. The test creates a synthetic opportunity by adding 500 WXDAI to one local pool. It tests execution separately from discovery. No real returns can be inferred from this. Market state and RPC availability may change the result.

## Local results

The repeated trigger test (node repeat-test.cjs) checked scanner behavior with mock data. In a separate fork run, both original routes were rejected. After the artificial pool change, the local wallet authorized one vault creation. Two session-signed trades settled without owner trade prompts. Each owner balance increase matched the payout and the vault retained 4.99 xDAI. Net results after local trade gas were 0.21149852 and 0.20012393 xDAI before deployment and withdrawal costs. The operator could not withdraw. An expired session rejected execution and the owner closed the vault. The remaining session gas was returned. No real funds were used.
