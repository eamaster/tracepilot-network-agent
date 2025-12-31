# GitHub Actions Deployment Setup Guide

## Problem
GitHub Actions deployment is failing because required secrets are not configured in the repository.

## Solution: Set Up GitHub Secrets

### Step 1: Get Your Cloudflare Account ID
Find your account ID in your Cloudflare dashboard URL:
`https://dash.cloudflare.com/YOUR_ACCOUNT_ID/home/developer-platform`

### Step 2: Create a Cloudflare API Token

1. Go to: https://dash.cloudflare.com/profile/api-tokens
2. Click **"Create Token"**
3. Use the **"Edit Cloudflare Workers"** template
4. Configure:
   - **Token name**: `GitHub Actions - TracePilot Worker`
   - **Permissions**: 
     - Account > Workers Scripts > Edit
     - Account > Workers KV Storage > Edit
   - **Account Resources**: Include > Your Account (use your account ID)
5. Click **"Continue to summary"** → **"Create Token"**
6. **COPY THE TOKEN** (you won't see it again!)

### Step 3: Add Secrets to GitHub Repository

1. Go to: `https://github.com/YOUR_USERNAME/tracepilot-network-agent/settings/secrets/actions`
2. Click **"New repository secret"**
3. Add these secrets:

**Secret 1: CLOUDFLARE_API_TOKEN**
- Name: `CLOUDFLARE_API_TOKEN`
- Value: `<paste the token from Step 2>`

**Secret 2: CLOUDFLARE_ACCOUNT_ID**
- Name: `CLOUDFLARE_ACCOUNT_ID`
- Value: `<your Cloudflare account ID>`

**Secret 3: ALLOWED_ORIGINS** (Worker secret)
- Name: `ALLOWED_ORIGINS`
- Value: `https://YOUR_USERNAME.github.io,http://localhost:5173`

**Secret 4: CF_RADAR_TOKEN** (Worker secret)  
- Name: `CF_RADAR_TOKEN`
- Value: Get from https://dash.cloudflare.com/profile/api-tokens
  - Create token with "Cloudflare Radar API" permission

**Secret 5: IPINFO_TOKEN** (Worker secret)
- Name: `IPINFO_TOKEN`
- Value: Get from https://ipinfo.io/account/token (free tier works)

### Step 4: Set Worker Secrets in Cloudflare

The GitHub Action will deploy the worker, but you still need to set the runtime secrets:

```powershell
cd apps/worker

# Set worker runtime secrets
npx wrangler secret put ALLOWED_ORIGINS
# Enter: https://YOUR_USERNAME.github.io,http://localhost:5173

npx wrangler secret put CF_RADAR_TOKEN
# Enter your Cloudflare Radar token

npx wrangler secret put IPINFO_TOKEN  
# Enter your IPInfo token

# Optional secrets
npx wrangler secret put RIPE_ATLAS_KEY
# Enter your RIPE Atlas key (if you have one)
```

### Step 5: Trigger Deployment

**Option A: Push to main branch**
```powershell
git add .
git commit -m "fix: configure KV namespaces and update deployment workflow"
git push origin main
```

**Option B: Manual deployment**
```powershell
cd apps/worker
npx wrangler deploy
```

**Option C: Trigger GitHub Action manually**
1. Go to: https://github.com/eamaster/tracepilot-network-agent/actions/workflows/deploy-worker.yml
2. Click **"Run workflow"** → **"Run workflow"**

---

## Verification

After deployment:

1. **Check deployment status**:
   - GitHub Actions: `https://github.com/YOUR_USERNAME/tracepilot-network-agent/actions`
   - Cloudflare Dashboard: `https://dash.cloudflare.com/YOUR_ACCOUNT_ID/workers`

2. **Get your worker URL**:
   ```powershell
   npx wrangler deployments list
   ```
   
   Or check Cloudflare dashboard for the URL (typically):
   `https://tracepilot-worker.<your-subdomain>.workers.dev`

3. **Test the worker**:
   ```powershell
   curl https://tracepilot-worker.<your-subdomain>.workers.dev/api/health
   ```

4. **Update frontend** (if using deployed worker):
   
   Create `apps/web/.env.production`:
   ```
   VITE_API_BASE_URL=https://tracepilot-worker.<your-subdomain>.workers.dev
   ```

---

## Troubleshooting

### "No Access-Control-Allow-Origin header"
- Make sure `ALLOWED_ORIGINS` secret includes your frontend URL
- Format: `https://YOUR_USERNAME.github.io` (no trailing slash)

### "Missing required environment variables"
- Set all 3 required secrets: `ALLOWED_ORIGINS`, `CF_RADAR_TOKEN`, `IPINFO_TOKEN`
- Use `npx wrangler secret put <NAME>` for each

### "KV namespace not found"
- Wrangler.toml should have the correct KV namespace IDs
- Create KV namespaces using: `npx wrangler kv:namespace create KV` and `npx wrangler kv:namespace create KV --preview`
- Update wrangler.toml with the generated IDs

### GitHub Action still failing
- Check you added both `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to GitHub secrets
- Verify API token has "Edit Cloudflare Workers" permissions
- Check the action logs for specific error messages

---

## Quick Start (Local Testing)

If you just want to test locally first:

1. Create `apps/worker/.dev.vars`:
   ```
   ALLOWED_ORIGINS=http://localhost:5173
   CF_RADAR_TOKEN=your_token
   IPINFO_TOKEN=your_token
   ```

2. Restart worker dev server:
   ```powershell
   # Stop current server (Ctrl+C in the terminal)
   cd apps/worker
   npm run dev
   ```

3. Frontend should now connect without CORS errors!
