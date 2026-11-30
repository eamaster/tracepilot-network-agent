# Deploy the existing TracePilot Worker

Run from the repository root with Node.js 22 or newer. Install TShark and Python 3 to run the offline capture acceptance test.

1. Run npm ci, npm test, npm run typecheck and npm run build.
2. From apps/worker, run npx --no-install wrangler deploy --dry-run. Verify tracepilot-worker in wrangler.toml. Verify that the bundle lists KV with the existing production namespace ID, AI, and the three model variables. A dry-run does not validate live secrets, model availability or account entitlements.
3. Keep ALLOWED_ORIGINS, CF_RADAR_TOKEN and IPINFO_TOKEN configured on the existing Worker. For Pages, use the actual origin without a repository path. Manage optional provider credentials as Worker secrets. The model settings in wrangler.toml are regular configuration.
4. When ready to release, run the manual **Deploy Worker to Cloudflare** workflow on the verified revision using the existing CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN secrets. It executes Wrangler in apps/worker. Reuse the existing production KV mapping and Worker name.
5. Verify /api/health and a diagnostic on the existing workers.dev endpoint, including one confirmed capture import and a follow-up. Then publish the frontend through this repository's **Deploy Frontend to GitHub Pages** workflow. Main-branch web/shared changes trigger the Pages workflow automatically. Coordinate the Worker rollout before merging such changes.

For a rollback, redeploy the last compatible Worker and Pages revisions through the same workflows. Keep the existing KV and use a new diagnostic to verify the rollback.
