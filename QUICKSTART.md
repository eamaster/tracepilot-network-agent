# Quick Start Guide

## ⚡ Fastest Path to Running TracePilot

### 1. Create Your Secret Files

**Worker secrets** (`apps/worker/.dev.vars`):

```env
GEMINI_API_KEY=AIzaSyDe9KKnuRq1DHkM2SzWbxHdOgvduRpde0k
CF_RADAR_TOKEN=eK63CvWojIx0pTLzF1NK8yJv683kq14YgSUz-XEp
IPINFO_TOKEN=83674648f67879
ALLOWED_ORIGINS=http://localhost:5173
```

**Frontend config** (`apps/web/.env.local`):

```env
VITE_API_BASE_URL=http://localhost:8787
```

### 2. Install & Run

```bash
# Install all dependencies
npm install

# Terminal 1: Start Worker
cd apps/worker
npm run dev

# Terminal 2: Start Frontend
cd apps/web
npm run dev
```

###3. Test

Open `http://localhost:5173` and enter:

```
google.com not resolving
```

You should see the diagnostic agent run DNS, Identity, HTTP, and Radar checks!

---

## 🚀 Deploy to Production

### A. Setup Cloudflare Worker

```bash
cd apps/worker

# Create KV namespace
npx wrangler kv:namespace create "KV"
# Copy the ID to wrangler.toml

# Set secrets (paste when prompted)
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put CF_RADAR_TOKEN
npx wrangler secret put IPINFO_TOKEN
npx wrangler secret put ALLOWED_ORIGINS
# Enter: https://YOUR_USERNAME.github.io

# Deploy
npx wrangler deploy
```

### B. Setup GitHub Pages

1. Update `.github/workflows/deploy-pages.yml` line 39 with your Worker URL
2. Add GitHub secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`)
3. Enable Pages in repo settings
4. Push to main branch

Done! 🎉

---

## 📋 Manual Test Checklist

Test these scenarios locally before deploying:

- [ ] DNS check: "github.com" → shows A records
- [ ] Identity: "8.8.8.8" → shows Google ASN
- [ ] HTTP probe: "https://google.com" → HTTP 200
- [ ] Radar: "google.com" → shows ranking
- [ ] SSRF protection: "http://localhost" → blocked
- [ ] Rate limit: Make 35 requests in 60s → 429 error
- [ ] CORS: Call from wrong origin → 403 error
- [ ] Report download → generates markdown

---

**THIS FILE CONTAINS YOUR ACTUAL SECRETS - KEEP IT SAFE AND NEVER COMMIT IT!**
