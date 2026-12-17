# areiōn · The Immortal Stride

BNB Smart Chain paper scanner. Start with Node 22 using `node server.cjs` and open http://127.0.0.1:8794. Run `node test.cjs` for offline checks. Docker Compose preserves scanner state in the existing relay-console history volume. The console starts paused on a clean installation.

The discovery target is 100 screened smaller pools. PancakeSwap USDT endpoints, diagnostic funding pools and rejected candidates do not count. A separate figure reports how many smaller pools participate in priced cycles. Coverage depends on live markets. See [the external review brief](ARCHITECTURE-PROMPT.md).

The optional wallet connection reads a browser balance only. There is no signing, approval, deployed executor or real trading. Never enter a private key.

## Operations

Keep port 8794 on loopback. Use authenticated TLS reverse proxy access with PUBLIC_ORIGIN set to the exact HTTPS origin and the upstream Host set to 127.0.0.1:8794. Keep Jenkins on loopback. The Jenkinsfile tests trusted main and publishes a revision marker. An independent host timer verifies main and a successful build before updating the service. Polling provides fallback if push delivery is unavailable. The host retains its own Dockerfile and Compose configuration. Update those explicitly after review. Restrict main writes to trusted maintainers.
