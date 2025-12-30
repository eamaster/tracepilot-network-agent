# TracePilot Network Troubleshooting Agent

🛰️ **Production-quality network diagnostics agent** running entirely on free-tier infrastructure.

A web-based AI agent that diagnoses network issues through automated checks: DNS resolution, IP/ASN identity, HTTP connectivity, and internet-wide context from Cloudflare Radar.

---

## 🎯 Features

- **Intelligent Diagnostics**: Playbook mode runs deterministic checks (DNS → Identity → HTTP → Radar)
- **Evidence-Based**: All findings backed by provenance tracking from multiple sources
- **Security-First**: SSRF protection, CORS allowlist, rate limiting, secret detection
- **Free Tier Deployment**: GitHub Pages (frontend) + Cloudflare Workers (backend)
- **No Secrets in Code**: Proper secret management via Wrangler CLI

---

## 🏗️ Architecture

```
┌─────────────────┐
│  React Frontend │  GitHub Pages (Static SPA)
│   (HashRouter)  │
└────────┬────────┘
         │ HTTPS
         ▼
┌─────────────────┐
│ Cloudflare      │  Worker API with KV storage
│ Worker Backend  │
└────────┬────────┘
         │
         ├─► Cloudflare DoH + Google DoH
         ├─► IPInfo Lite + Team Cymru + RIPEstat
         ├─► Cloudflare Radar (CC BY-NC 4.0)
         └─► Safe HTTP Probe (SSRF-protected)
```

---

## 📦 Project Structure

```
tracepilot-network-agent/
├── apps/
│   ├── web/              # React + Vite frontend
│   └── worker/           # Cloudflare Worker backend
├── packages/
│   └── shared/           # Shared types, schemas, normalizers
├── .github/workflows/    # CI/CD pipelines
└── docs/                 # Documentation
```

---

##⚙️ Local Development Setup

### Prerequisites

- Node.js 18+
- npm or yarn
- Cloudflare account (free tier)
- API tokens (see below)

### 1. Clone and Install

```bash
git clone https://github.com/YOUR_USERNAME/tracepilot-network-agent.git
cd tracepilot-network-agent
npm install
```

### 2. Configure Worker Secrets (LOCAL)

Create `apps/worker/.dev.vars` (gitignored):

```bash
cd apps/worker
cp .dev.vars.example .dev.vars
```

Edit `.dev.vars` with your actual values:

```env
GEMINI_API_KEY=YOUR_GEMINI_KEY_HERE
CF_RADAR_TOKEN=YOUR_RADAR_TOKEN_HERE
IPINFO_TOKEN=YOUR_IPINFO_TOKEN_HERE
ALLOWED_ORIGINS=http://localhost:5173
```

**🚨 NEVER commit this file!** It's already in `.gitignore`.

### 3. Configure Frontend (LOCAL)

Create `apps/web/.env.local`:

```bash
cd apps/web
cp .env.example .env.local
```

Content:

```env
VITE_API_BASE_URL=http://localhost:8787
```

### 4. Run Locally

Terminal 1 - Worker:

```bash
cd apps/worker
npm run dev
# Worker runs at http://localhost:8787
```

Terminal 2 - Frontend:

```bash
cd apps/web
npm run dev
# Frontend runs at http://localhost:5173
```

Open `http://localhost:5173` and test!

---

## 🚀 Production Deployment

### Step 1: Setup Cloudflare Worker

1. **Create KV namespace**:

```bash
cd apps/worker
npx wrangler kv:namespace create "KV"
npx wrangler kv:namespace create "KV" --preview
```

2. **Update `wrangler.toml`** with the namespace IDs returned above

3. **Set production secrets** (NOT in code!):

```bash
npx wrangler secret put GEMINI_API_KEY
# Paste: YOUR_KEY (not echoed)

npx wrangler secret put CF_RADAR_TOKEN
# Paste: YOUR_TOKEN

npx wrangler secret put IPINFO_TOKEN
# Paste: YOUR_TOKEN

npx wrangler secret put ALLOWED_ORIGINS
# Paste: https://YOUR_USERNAME.github.io
```

4. **Deploy Worker**:

```bash
npx wrangler deploy
```

Note the Worker URL: `https://tracepilot-worker.YOUR_SUBDOMAIN.workers.dev`

### Step 2: Setup GitHub Pages

1. **Update deploy workflow**:

Edit `.github/workflows/deploy-pages.yml` line 39:

```yaml
VITE_API_BASE_URL: https://tracepilot-worker.YOUR_SUBDOMAIN.workers.dev
```

2. **Add GitHub Secrets**:

Go to `Settings` → `Secrets and variables` → `Actions` → `New repository secret`:

- `CLOUDFLARE_API_TOKEN`: Your Cloudflare API token (from dashboard)
- `CLOUDFLARE_ACCOUNT_ID`: Your account ID (from dashboard URL)

3. **Enable GitHub Pages**:

`Settings` → `Pages` → Source: `GitHub Actions`

4. **Push to deploy**:

```bash
git push origin main
```

Frontend deploys to: `https://YOUR_USERNAME.github.io/tracepilot-network-agent/`

---

## 🔐 Security

### Secrets Management

**NEVER hardcode secrets!** Use:

- **Local**: `.dev.vars` (gitignored)
- **Production**: `wrangler secret put` (encrypted in Cloudflare)
- **CI/CD**: GitHub repository secrets

### Token Rotation

If tokens are leaked:

1. **Revoke immediately** in the provider dashboard
2. **Generate new tokens**
3. **Update secrets**:

```bash
npx wrangler secret put CF_RADAR_TOKEN
# Enter new token
```

### SSRF Protection

All targets validated:

- Private IP ranges blocked (RFC1918, localhost, link-local)
- DNS resolution via DoH before requests
- URL validation (http/https only, no credentials)

---

## 📊 Data Attribution

**Cloudflare Radar**: Data used under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) license.

**TracePilot is a demo/non-commercial project.**

For commercial use, obtain appropriate licenses from data providers.

---

## 🧪 Testing

```bash
# Run all tests
npm run test

# Type check
npm run typecheck

# Lint
npm run lint
```

---

## 📚 Documentation

- [Architecture](./docs/architecture.md) - System design and data flow
- [Threat Model](./docs/threat-model.md) - Security considerations
- [API Reference](./docs/api.md) - Worker endpoints
- [Adding Tools](./docs/how-to-add-tool.md) - Extend the diagnostic system

---

## 🛣️ Roadmap (v2)

- [ ] SSE streaming for `/api/chat`
- [ ] SSL Labs async tool (TLS analysis)
- [ ] RIPE Atlas measurements (distributed probes)
- [ ] Deep test confirmation flow
- [ ] Optional Gemini LLM mode

---

## 📝 Privacy Policy

**Data Storage**:

- Run metadata, evidence cards, agent messages stored in KV for 7 days
- Sensitive HTTP headers (auth, cookies) automatically redacted
- No user tracking or analytics

**Data Sharing**: None. All diagnostics run server-side.

---

## 📄 License

MIT License - See [LICENSE](./LICENSE) for details.

**Provider Data Licenses**:

- Cloudflare Radar: CC BY-NC 4.0
- Respect all provider terms of service

---

## 🙏 Acknowledgments

- **Cloudflare Radar** for internet-wide context data
- **IPInfo**, **Team Cymru**, **RIPEstat** for IP/ASN identity
- **Cloudflare DoH** and **Google DoH** for DNS resolution

---

**Built with ❤️ for the network engineering community**
