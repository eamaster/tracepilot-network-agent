# TracePilot

[Open TracePilot](https://hesam.me/tracepilot-network-agent/) · [Releases](https://github.com/eamaster/tracepilot-network-agent/releases)

TracePilot helps explain why a public site is reachable from one network and fails from another. Run external DNS and HTTP checks from a Cloudflare Worker, then compare the results with observations extracted from a saved Wireshark capture on the affected device. Each packet finding links back to the original frames through a Wireshark display filter.

## Run a diagnosis

Enter a public domain, IPv4 address or HTTP(S) URL in the web interface. The playbook streams progress and saves the run. The summary, evidence tabs, follow-up conversation and downloadable Markdown report refer to the same run.

| Observation | What TracePilot records |
| --- | --- |
| External DNS | Cloudflare and Google DNS-over-HTTPS answers for A and AAAA, grouped by resolver and query type, with record TTLs, response codes, errors and query times. Differences may reflect CDN or geographic routing. |
| External HTTP | Status and selected headers from a Worker request. Redirects are recorded without following them. A connection failure has a null status and an error reason. |
| External context | IP/ASN ownership and Cloudflare Radar. The tool catalog also includes RIPEstat, RDAP, PeeringDB, TCP connectivity, Certificate Transparency, Spamhaus DROP, URLhaus, SSL Labs and RIPE Atlas. Provider availability, credentials and user confirmation determine which checks run. |
| Device capture | Visible DNS queries/replies, TCP setup/reset observations and visible TLS alerts, each with a timestamp, observation point and 1-based Wireshark frame numbers. |

A missing reply is reported as **no reply observed during this capture**. Encrypted DNS, encrypted TLS alerts, captures started mid-connection and asymmetric observations can leave gaps. A Worker request measures the external path at run time. A saved capture may represent a different time or network. TracePilot cannot identify the router that dropped a packet from these two observations alone.

## Analyze a Wireshark file locally

Use Node.js 22 or newer, npm and a local TShark installation. Run the following from a checkout of this repository. The CLI is a private workspace executable.

```sh
npm ci
npm run build --workspace=tracepilot-capture
npx --no-install tracepilot-capture analyze capture.pcapng --target example.com --observer Laptop --out summary.json
```

1. Save a short capture covering the failed connection. The helper accepts readable .pcap, .pcapng and .cap files. It runs TShark once with name resolution disabled. Set TSHARK_PATH to the executable's full path if it is outside PATH.
2. In the diagnostic command bar, select **Attach Capture** and choose **summary.json**. Review the device label, time window, DNS/TCP/TLS counts and exact JSON. Cancel discards the preview. Confirm stages the summary until you submit the target.
3. Enter the same hostname or IP and send the run. The comparison identifies the first supported difference in protocol order. Open a packet evidence card, copy its Wireshark filter and paste it into the display-filter bar of the original capture.

Without --out the helper prints JSON to stdout. Output files are created exclusively, so choose a new filename on each export. Without --target the summary can include multiple destinations. Prefer a target filter to reduce both unrelated traffic and the metadata you disclose. For hostnames, TCP correlation needs a matching visible DNS answer or server name. An empty result can mean that the capture lacks sufficient identifying evidence.

### Optional loopback preview

Add --serve to the analyze command to serve the generated summary from an ephemeral port on 127.0.0.1. Paste the printed /summary URL into **Generate or connect a local summary**. The preview and confirmation steps also apply to this path. Stop the process with Ctrl+C.

The default allowed browser origin is https://eamaster.github.io. For local development, set TRACEPILOT_ORIGIN to http://localhost:5173 before starting the helper. For a custom Pages domain use its exact origin. If your browser blocks HTTPS-to-loopback requests, use the JSON file workflow.

### Privacy and limits

The capture file stays on the device. The summary can contain hostnames, IP addresses, ports, timestamps, an interface/device label, DNS results and frame numbers. Review these before sending. Confirmed evidence is stored with the run in KV and can be included in Workers AI requests, browser state and the Markdown report. Run storage expires after seven days and conversation sessions after 24 hours. Keep run IDs and exported reports private.

The Worker accepts JSON requests up to 256 KiB including the request envelope. The v1 schema accepts up to 256 findings and 512 frame references per finding. The helper limits decoder output to 32 MiB and decoding time to two minutes. Use a shorter capture if a limit is reached. Analysis covers saved files and the visible protocols above. It does not decrypt TLS or monitor traffic continuously.

## Local web and Worker development

```sh
npm ci
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
cp apps/web/.env.example apps/web/.env.local
```

Set ALLOWED_ORIGINS to the exact browser origin, CF_RADAR_TOKEN and IPINFO_TOKEN in the Worker development file. Set VITE_API_BASE_URL to http://localhost:8787 for local development. RIPE_ATLAS_KEY enables Atlas measurements. URLHAUS_AUTH_KEY is available for the URLhaus integration. Keep credentials outside version control.

```sh
# Terminal 1
npm run dev:worker
# Terminal 2
npm run dev:web
```

Open http://localhost:5173/tracepilot-network-agent/. The Vite base path matches this repository's GitHub Pages project.

## Diagnostic workspace

1. Type a hostname, IPv4 address or HTTP(S) URL. Select **Diagnose** to check it. A bare hostname uses HTTPS. For a specific page, enter its full URL. Leave credentials, tokens and sensitive query parameters out of the input.
2. Read **Overview** for the observation point, outcome and a suggested next step. Select DNS, HTTP or Network for the underlying records, sources and timestamps. A 403 applies to the Worker’s request. A 200 does not establish availability from your device. HTTP time measures the request up to the response headers. DNS address counts are unique per family. An AAAA record alone cannot prove IPv6 connectivity.
3. Use **AI copilot** to ask about the active run. On narrow screens switch between **Results** and **AI copilot**. Enter sends a question and Shift+Enter adds a line. The suggested questions follow the available evidence.
4. Use **Extended checks** to choose individual tools. Review which providers will receive the target before confirming. **Run log** shows progress and **Tool status** records skipped or failed checks. An unavailable provider is not a negative reputation result.
5. Select **Report** to download the saved run as Markdown. **Run again** starts a fresh diagnostic. **New run** clears this tab's current run and staged capture. Neither action deletes prior runs from the Worker.

DNS, HTTP and Radar can run concurrently. Network ownership uses the first available public IPv4 result selected by the playbook. A literal IPv4 target skips forward DNS and domain ranking. The HTTP check separately validates an IPv4 DNS result before contacting a hostname. An IPv6-only site can therefore have AAAA answers but no HTTP measurement. DNS, network ownership and Radar can come from provider caches with different timestamps.

## Install and offline use

In a supported browser open the live site over HTTPS and select **Install app**. If your browser does not provide an install prompt, use its install menu. On iPhone or iPad use **Share → Add to Home Screen** in Safari. Install support depends on the browser.

After a successful online load and service worker installation, you can reopen the interface offline and preview a local TShark summary. Results already open in the tab remain visible. Live diagnostics, agent answers, saved runs and report downloads need a connection. The app never queues diagnostics or uploads on reconnect.

The production build creates a scope-relative manifest, Apple touch icon, 192 px and 512 px icons and a maskable icon from one SVG. The service worker precaches only the versioned application shell under the configured Pages path. API responses, reports, capture files and third-party destinations are excluded. Close all open TracePilot tabs and reopen to activate a downloaded update. Vite development mode does not register a service worker.

The tab uses session storage for the current run and session IDs and the follow-up transcript. An online refresh can restore the saved evidence from the Worker. Select **New run** to clear the current tab’s saved reference. Tab storage and downloaded reports can contain private information.

## Workers AI

The existing Worker uses its native AI binding for agent planning and synthesis. The playbook and deterministic capture comparison remain available if inference fails. Capture runs compute the comparison before requesting an explanation. Model output is an interpretation of the observations.

| Wrangler variable | Configured value |
| --- | --- |
| AI_MODEL_PRIMARY | @cf/meta/llama-3.3-70b-instruct-fp8-fast |
| AI_MODEL_FALLBACK | @cf/meta/llama-4-scout-17b-16e-instruct |
| AI_MODEL_LIGHT | @cf/meta/llama-3.1-8b-instruct-fp8 |

The header reads /api/health (also available at /health). API online means the health request succeeded. Workers AI in the copilot indicates that the binding is configured. Only a completed AI turn verifies inference. The manual Worker deployment workflow checks the deployed package version, then follows a completed example.com diagnostic with a real AI request and checks its answer for a unique marker. This consumes inference quota. To repeat that check, run `node scripts/verify-live-ai.mjs https://tracepilot-worker.smah0085.workers.dev`.

Planning and synthesis accept native text, structured JSON plans, and compatible choices responses. Failure codes distinguish missing_binding, model_error, parse_error, rate_limited, and timeout. The fallback chain handles transient capacity, timeout and unavailable-model errors. A daily-quota error stops further attempts. Prompts use bounded evidence and conversation history, temperature 0.1, and a 640-token output limit. The free allocation is account-wide. These limits reduce usage but do not impose an account-wide billing ceiling on a paid plan. Check model availability before rollout; Cloudflare marks the configured light model deprecated. Model IDs can be changed in Wrangler variables without editing the client. [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) · [Light model status](https://developers.cloudflare.com/workers-ai/models/llama-3.1-8b-instruct-fp8/)

## Repository and API

| Path | Responsibility |
| --- | --- |
| apps/web | React/Vite UI, run streaming, capture preview, comparison, evidence and export controls |
| apps/worker | Playbooks, tool registry, providers, capture ingestion, deterministic comparison, Workers AI and KV storage |
| packages/shared | Zod contracts, target parsing, resolver normalization, evidence interpretation and shared configuration |
| packages/local-capture | Local CLI, restricted loopback server, TShark field correlation and synthetic PCAPNG acceptance test |

POST /api/chat accepts a playbook request with mode, symptom, optional sessionId and optional localCapture. Supply the parsed summary object as localCapture. The same request supports JSON and streaming via ?stream=1. Binary bodies, unknown capture fields, oversized requests and conflicting target filters are rejected. Agent follow-ups use mode agent and the existing session/run IDs.

GET /api/run/:id reads a run. GET /api/report/:id returns Markdown. GET /api/tools lists registered tool metadata. POST /api/deep/confirm handles confirmed deep checks. GET /api/health returns service health.

## Verify and deploy

Install TShark and Python 3 for the generated capture fixture. The route suite uses a local Worker runtime, isolated KV and deterministic provider responses. The acceptance test builds the CLI, decodes an 11-frame PCAPNG using real TShark, and checks DNS at frames 1–2, repeated SYNs at 3–5, a reset at 6–7, a handshake at 8–10 and a fatal TLS alert at 11.

```sh
npm test
npm run typecheck
npm run build
(cd apps/worker && npx --no-install wrangler deploy --dry-run)
```

The workspace and support browser tests run on CI with the runner’s Chrome. To run it locally, set `CHROME_PATH` to the full path of a Chrome or Chromium executable before running `npm test`. The tests intercept external requests. They cover mobile and desktop layouts, interrupted streams, chat, extended checks, report downloads, offline reloading, capture previews and reconnecting. They never submit a payment or star a repository. To try the built PWA locally, run `npm run preview --workspace=apps/web` after building and open the localhost URL that Vite prints.

The frontend deploy workflow publishes to this repository's existing **GitHub Pages** site. Its build targets https://tracepilot-worker.smah0085.workers.dev. The manual Worker deploy workflow runs Wrangler from apps/worker against **tracepilot-worker**. Its KV binding points to the existing production namespace and AI is a native binding. Deploy the compatible Worker before publishing a frontend that submits capture summaries. See the [deployment guide](apps/worker/DEPLOYMENT.md).

## Support this project

If TracePilot helped you diagnose a connection problem, you can support its development in two ways.

- ⭐ [Star on GitHub](https://github.com/eamaster/tracepilot-network-agent) to help others discover TracePilot.
- ❤️ [Support this project](https://nowpayments.io/donation/hesam_innovation) with an optional contribution. Choose the amount on NOWPayments, which lists **Dreamwebapp** as the recipient.

All diagnostic tools remain available without contributing. Contributions do not guarantee features or services.

## Attribution

See [LICENSE](LICENSE) for the code license and data notices. Cloudflare Radar data carries CC BY-NC 4.0 attribution. Other upstream data retain their respective provider terms.
