# TLC Loads backend

A self-hostable load board with optional payment and escrow modules. The software
is a dispatch tool, not a freight broker. A self-hoster is the operator and is
responsible for the data, users, payment providers, and legal compliance of their
own instance.

## Defaults and safety

- Posting, searching, and reading loads are free and do not require an account.
- `BTC_PROVIDER=demo`, `ESCROW_LIVE=false`, and `ESCROW_COPY_STATE=/not_live/`
  are the shipped defaults. Escrow is **not live** until an operator deliberately
  arms a real provider and changes the copy state.
- Payment, factoring, route, rate, and USDC features are optional. The core board
  must work without them.
- No rate, load, payment, or release is promised by the software.

## License

Apache-2.0. See `LICENSE`. Geo-data attribution and the `qrcode.js` MIT notice are
in `NOTICE`, `LICENSE-GEO.txt`, and `NOTICE-GEO.txt`.

## Prerequisites

- Node.js and npm
- A Cloudflare account with Pages and D1
- Wrangler (`npx wrangler`)
- Optional: a Valhalla routing endpoint, an explorer/price endpoint, and payment
  providers you have independently authorized

No paid service is required for the core board.

## Configure

```sh
cp wrangler.toml.example wrangler.toml
```

Set your Pages project name, the `DB` binding, your D1 database id, and any
non-secret variables. Never commit the real `wrangler.toml`; it is ignored.

Create the database:

```sh
npx wrangler d1 create tlc-loads-db
```

Copy the returned database id into `wrangler.toml`. For a fresh database apply
`schema.sql` **or** the ordered migrations, not both blindly. For upgrades apply
only migrations newer than the deployed schema.

## Local development

```sh
npx wrangler d1 execute tlc-loads-db --local --file=schema.sql
npx wrangler pages dev public --port 8788 --persist-to .wrangler/state
```

The optional Python mock server serves synthetic loads and config:

```sh
python3 mock/serve.py
```

Set local secrets only in your shell or an ignored file; never commit them.

## Deploy

```sh
npx wrangler pages deploy public --project-name <your-project>
```

Functions under `functions/` deploy with Pages. Set secrets with
`npx wrangler pages secret put <NAME> --project-name <your-project>`. Add a custom
domain and HTTPS at the edge.

## Environment

Required:

- `DB` — D1 binding used by the Functions
- `ADMIN_SECRET` — required for `/api/admin/*`
- `TURNSTILE_SECRET` and `TURNSTILE_SITE_KEY` — required if public write forms are
  exposed. If `TURNSTILE_SECRET` is unset, the current code skips verification;
  **that is unsafe for a public deployment**.

Optional:

- Routing: `VALHALLA_URL`, `VALHALLA_TOKEN`, `OSM_EXTRACT_DATE`,
  `ROUTING_PROFILE_VERSION`
- BTC/Lightning: `BTC_PROVIDER`, `BTCPAY_*`, `LND_*`, `LIGHTNING_REST_*`,
  `LNBITS_URL`, `INVOICE_KEY`
- On-chain: `ONCHAIN_*`, `ESCROW_ONCHAIN_KEY`, `ESCROW_PREIMAGE_KEY`
- USDC: `USDC_BASE_ADDRESS`, `USDC_BASE_CONFIRMATIONS`, `USDC_WATCHER_SECRET`,
  `BASE_RPC_URLS`, `BASE_RPC_URL_PRIMARY`
- Operator links: `PAY_LINK_ALLOWED_HOSTS`, `FACTORING_ALLOWED_HOSTS`,
  `FACTORING_URL`, `USD_PAY_LINK_BANNER`, `USD_PAY_LINK_RECTANGLE`
- Endpoints: `TURNSTILE_VERIFY_URL`, `MEMPOOL_API_URL`

Empty allowlists disable the related payment or factoring links. Use only
providers and endpoints you are authorized to use.

## Tests

The repository includes offline Node unit tests:

```sh
node --test tests/*.test.mjs
```

`tests/escrow-api.test.mjs` and `tests/local-api.test.mjs` are integration probes
and skip cleanly when no local Wrangler server is running on port 8788. The
`tests/headless*.py` scripts require a local server and Chromium. No live D1,
payment rail, network, or funds are required for the unit tests.

## Operations

Back up D1, restrict admin access, rotate secrets, and keep escrow disabled until
you have reviewed the code and your legal/payment obligations. This project is not
legal, tax, or payment advice.

#
## Support

Built in public. The build log is a six-minute podcast: https://tlcloads.com/podcast/
Send sats directly: https://tlcloads.com/podcast/#send-sats — tips/boosts only, not a freight payment, dispatch fee, or escrow.
Lightning Address: podcast@tlcloads.com
Lightning node (keysend): 0229bdcd00af49f5f8467fb16f5cd1c85c2cd50a3913744e7f17fb5d3834a167ca
The show's Podcasting 2.0 value block splits to the same node, so a boost is the tip jar.
No sponsorship, no paid tier — the software stays free.
