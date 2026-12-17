# areiōn · The Immortal Stride

BNB Smart Chain paper scanner. Start with Node 22 using `node server.cjs` and open http://127.0.0.1:8794. Run `node test.cjs` for offline checks. Only the on/off switch and fixed factory offsets survive restart. Market data, quotes, signals and session counters stay in memory. The console retains up to 12 recent activity entries and 30 chart points for one minute. Risk reports and rejection reasons expire after ten minutes or sooner. The console starts paused on a clean installation.

The discovery target is 100 screened smaller pools. PancakeSwap USDT endpoints, diagnostic funding pools and rejected candidates do not count. A separate figure reports how many smaller pools participate in priced cycles. Coverage depends on live markets. See [the external review brief](ARCHITECTURE-PROMPT.md).

The optional wallet connection reads a browser balance only. There is no signing, approval, deployed executor or real trading. Never enter a private key.

## Operations

Keep port 8794 on loopback. Use authenticated TLS reverse proxy access with PUBLIC_ORIGIN set to the exact HTTPS origin and the upstream Host set to 127.0.0.1:8794. Keep Jenkins on loopback. The Jenkinsfile tests trusted main and publishes a revision marker. An independent host timer verifies main and a successful build before updating the service. Polling provides fallback if push delivery is unavailable. The host retains its own Dockerfile and Compose configuration. Update those explicitly after review. Restrict main writes to trusted maintainers.

## V2 experiment

PancakeSwap USDT endpoints and ten smaller V2 factories on BSC. Canonical WBNB is allowed in transit. A second visit to WBNB is allowed via different pools. Every cycle must include a smaller DEX and a screened non-WBNB, non-USDT asset. No pool repeats. No live transactions.

New heads trigger pinned Multicall reads. Busy scans retain only the newest pending head. Missed heights, errors and time since notification are displayed. GeckoTerminal supplies additional venue leads. Only known factory and fee models can be quoted. Discovery, market ranks and risk data are refreshed separately from quote arithmetic. Only a qualifying best candidate proceeds to independent RPC and swap simulation. The block hash is checked again after simulation. Session signal IDs deduplicate repeats in the same direction within two heights. Sampling and deduplication do not establish actual fills.

Per route the gas model allows 3.2M units within a 4M simulation call. Per size the search stops after 30,000 edge checks. Conservative local V3 pricing queues crossings for QuoterV2 with up to eight requests per pass and two passes per scan. Missed crossings, blocked RPCs and work limits can omit opportunities. No promise of exhaustive or profitable routing.
