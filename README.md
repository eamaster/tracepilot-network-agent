# TracePilot Network Troubleshooting Agent

🛰️ **Production-quality network diagnostics agent** running entirely on free-tier infrastructure.

A web-based AI agent that diagnoses network issues through automated checks: DNS resolution, IP/ASN identity, HTTP connectivity, and internet-wide context from Cloudflare Radar.

---

## 🎯 Features

- **Intelligent Diagnostics**: Playbook mode runs deterministic checks (DNS → Identity → HTTP → Radar).
- **Deep Diagnostics**: Extended toolset for deep dives (TCP/UDP, SSL, Traceroute) with confirmation flow.
- **Evidence-Based**: All findings backed by provenance tracking from multiple sources.
- **Security-First**: SSRF protection, CORS allowlist, rate limiting, and secret detection.
- **Free Tier Deployment**: GitHub Pages (frontend) + Cloudflare Workers (backend).
- **No Secrets in Code**: Proper management via Wrangler CLI and Cloudflare Secrets.

---

## 🏗️ Architecture

```mermaid
graph TD
    A[React Frontend - GitHub Pages] -->|HTTPS| B[Cloudflare Worker Backend]
    B --> C[KV Store - Run Metadata]
    B --> D[Cloudflare DoH / Google DoH]
    B --> E[IPInfo / Team Cymru / RIPEstat]
    B --> F[Cloudflare Radar API]
    B --> G[Safe HTTP Probe - SSRF Protected]
```

---

## 🚀 Quick Start (Local)

### 1. Configure Secrets
Create `apps/worker/.dev.vars` (gitignored):
```env
GEMINI_API_KEY=YOUR_GEMINI_API_KEY
CF_RADAR_TOKEN=YOUR_CLOUDFLARE_RADAR_TOKEN
IPINFO_TOKEN=YOUR_IPINFO_TOKEN
ALLOWED_ORIGINS=http://localhost:5173
```

Create `apps/web/.env.local` (gitignored):
```env
VITE_API_BASE_URL=http://localhost:8787
```

### 2. Install & Run
```bash
# Install dependencies
npm install

# Start Worker (Terminal 1)
cd apps/worker
npm run dev

# Start Frontend (Terminal 2)
cd apps/web
npm run dev
```

Visit `http://localhost:5173` to start!

---

## 📦 Project Structure

```
tracepilot-network-agent/
├── apps/
│   ├── web/              # React + Vite frontend
│   └── worker/           # Cloudflare Worker backend
├── packages/
│   └── shared/           # Shared types, schemas, and normalizers
├── .github/workflows/    # CI/CD pipelines (GitHub Pages + Workers)
└── docs/                 # Detailed architecture and security docs
```

---

## 🧪 Verification & Testing

Run all tests, type checks, and guardrail validations with one command:
```bash
npm run verify
```

### What gets verified:
- **Unit Tests**: Agent parsing, normalizers, and schema validation.
- **Integration Tests**: Deep confirmation flow and tool input satisfaction.
- **Type Checking**: Full workspace TypeScript validation.
- **Guardrails**: Grep-based checks to prevent hardcoding of tool logic in the UI or polling modules.

---

## 🚢 Production Deployment

### 1. Setup Cloudflare Worker
1. **Create KV Namespace**:
   ```bash
   cd apps/worker
   npx wrangler kv:namespace create "KV"
   ```
2. **Set Production Secrets**:
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put CF_RADAR_TOKEN
   npx wrangler secret put IPINFO_TOKEN
   npx wrangler secret put ALLOWED_ORIGINS # https://YOUR_USER.github.io
   ```
3. **Deploy**: `npx wrangler deploy`

### 2. Setup GitHub Actions
Go to your repository **Settings** → **Secrets and variables** → **Actions** and add:
- `CLOUDFLARE_API_TOKEN`: Token with 'Edit Workers' and 'Edit KV' permissions.
- `CLOUDFLARE_ACCOUNT_ID`: Your Cloudflare account ID.

The workflow in `.github/workflows/deploy-pages.yml` will automatically build and deploy the frontend when pushing to `main`.

---

## 🔐 Security & Privacy

### SSRF Protection
- **VPC Protection**: Private IP ranges (RFC1918) are blocked before requests.
- **DoH Resolution**: DNS is resolved via Cloudflare/Google DoH to verify targets server-side.
- **Protocol Guard**: Only `http:` and `https:` schemes are allowed.

### Data Privacy
- **Redaction**: Sensitive HTTP headers (Auth, Cookies) are automatically redacted in logs and evidence.
- **Short Retention**: Run metadata and evidence are stored in KV for 7 days then automatically purged.

---

## 🛣️ Status & Roadmap

### ✅ MVP (Ready)
- Playbook mode with DNS, Identity, HTTP, and Radar tools.
- Evidence aggregation and confidence indicators.
- SSRF and Secret detection guardrails.
- Markdown report download.

### 🚧 V2 (In Progress / Backlog)
- [ ] SSE Streaming for real-time agent responses.
- [ ] SSL Labs / Moz TLS analysis tool.
- [ ] RIPE Atlas distributed network measurements.
- [ ] IPv6 support throughout the stack.
- [ ] Advanced result comparison (e.g., "What changed since yesterday?").

---

## 📊 Data Attribution
- **Cloudflare Radar**: Data used under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) license.
- **IPInfo / Team Cymru / RIPEstat**: Used for IP/ASN metadata.

*TracePilot is a non-commercial demo project for the network engineering community.*

---
**Built with ❤️ for the network engineering community**
