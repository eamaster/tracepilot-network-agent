# Worker Deployment Setup Guide

## ⚠️ Important: Manual Setup Required

The Worker deployment is **disabled by default** because it requires manual configuration that cannot be automated.

## Prerequisites

1. **Cloudflare Account** (free tier works)
2. **Cloudflare API Token** with Workers permissions
3. **Your API tokens** for the diagnostic tools

---

## Step-by-Step Setup

### 1. Create KV Namespace

```bash
cd apps/worker

# Create production KV namespace
npx wrangler kv:namespace create "KV"
# Output: Created namespace with id "abc123def456..."

# Create preview KV namespace
npx wrangler kv:namespace create "KV" --preview
# Output: Created namespace with id "xyz789abc123..."
```

### 2. Update wrangler.toml

Edit `apps/worker/wrangler.toml` and uncomment the KV section, replacing with your IDs:

```toml
[[kv_namespaces]]
binding = "KV"
id = "abc123def456"  # Your production ID from step 1
preview_id = "xyz789abc123"  # Your preview ID from step 1
```

### 3. Set Worker Secrets

```bash
cd apps/worker

# Required secrets
npx wrangler secret put CF_RADAR_TOKEN
# Paste: YOUR_CLOUDFLARE_RADAR_TOKEN

npx wrangler secret put IPINFO_TOKEN
# Paste: YOUR_IPINFO_TOKEN

npx wrangler secret put ALLOWED_ORIGINS
# Paste: https://YOUR_GITHUB_USERNAME.github.io

# Optional secrets
npx wrangler secret put GEMINI_API_KEY  # If using LLM mode
```

### 4. Add GitHub Secrets

Go to your repository on GitHub:
**Settings** → **Secrets and variables** → **Actions** → **New repository secret**

Add these secrets:
- `CLOUDFLARE_API_TOKEN`: Your Cloudflare API token
- `CLOUDFLARE_ACCOUNT_ID`: From your Cloudflare dashboard URL

### 5. Test Manual Deployment

```bash
cd apps/worker
npx wrangler deploy
```

If successful, your Worker will be deployed to:
`https://tracepilot-worker.YOUR_SUBDOMAIN.workers.dev`

### 6. Enable Automatic Deployment (Optional)

Once manual deployment works, enable auto-deployment:

Edit `.github/workflows/deploy-worker.yml` and uncomment the push trigger:

```yaml
on:
  push:  # Uncomment this
    branches: [main]
    paths:
      - 'apps/worker/**'
      - 'packages/shared/**'
      - '.github/workflows/deploy-worker.yml'
```

---

## Troubleshooting

**"KV binding not found"**
- Make sure you uncommented the KV section in wrangler.toml
- Verify the IDs match what `wrangler kv:namespace create` returned

**"Unauthorized"**
- Check your CLOUDFLARE_API_TOKEN has Workers permissions
- Verify CLOUDFLARE_ACCOUNT_ID is correct

**"Missing secrets"**
- Ensure all required secrets are set via `wrangler secret put`

---

## Quick Reference

```bash
# View your KV namespaces
npx wrangler kv:namespace list

# View your secrets (shows names only, not values)
npx wrangler secret list

# Test locally with .dev.vars
npm run dev

# Deploy manually
npx wrangler deploy

# View deployment logs
npx wrangler tail
```
