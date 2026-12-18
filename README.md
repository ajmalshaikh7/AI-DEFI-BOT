# areiōn

Read-only, cross-chain paper scanner. Requires Node 22. Run `node test.cjs` then `node server.cjs` and open http://127.0.0.1:8794. Press Start scan. Docker Compose binds to loopback. Put authenticated HTTPS in front of it and configure PUBLIC_ORIGIN for remote controls. Connecting a browser wallet only displays the selected account locally.

## Method
- Rotate three networks per pass across the nine in seed.json. DexPaprika supplies up to 100 leads per network with positive liquidity up to $2,000. The discovery volume floor is $100 because sources can disagree. DEX Screener must report at least $1,000 daily volume, liquidity up to $2,000, base market cap up to $1M and a daily change within ±5%. No pool age check.
- Skip leading venues by normalized name against the two largest families by reported 24-hour volume in the DefiLlama network feed. Naming differences can cause misses. Reject unknown or flagged GoPlus checks. Screening does not certify safety.
- Compare base-token contract addresses linked by CoinGecko ID. Request four sequential LI.FI estimates for USDT to token, cross-chain transfer, sale and USDT return, rotating 20 sizes. Each step uses the prior minimum output. Deduct quoted gas assuming USDT parity. Discard incomplete estimates and requests taking over 30 seconds. LI.FI chooses its own venues and can use intermediate assets. A discovery pool is only a lead.
- Estimates are indicative. No chain execution, three-block verification, independent RPC simulation or signing. Bridge delays, price moves, approvals, unquoted costs and failed legs can invalidate the estimate.
- Store only the run switch in the existing data volume. Keep scan rows for up to two minutes, rankings for 30 minutes and contract mappings for one hour in memory. Session counts reset on stop. No trade archive.

## Release
GitHub Actions checks JS, tests and Docker build. The EC2 systemd timer checks for a successful push run of check.yml on the current main commit before pulling application files. The host owns Docker packaging and proxy configuration. Update these separately for infrastructure changes. No SSH key is stored in Actions.
