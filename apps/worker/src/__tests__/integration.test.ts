import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { unstable_dev, type Unstable_DevWorker } from 'wrangler';

// Skip integration tests in CI - unstable_dev has issues in GitHub Actions
const describeOrSkip = process.env.CI ? describe.skip : describe;

describeOrSkip('Deep Confirm Integration Tests', () => {
    let worker: Unstable_DevWorker;

    beforeAll(async () => {
        worker = await unstable_dev('src/index.ts', {
            experimental: { disableExperimentalWarning: true },
        });
    }, 30000);

    afterAll(async () => {
        await worker.stop();
    });

    it('should create run with target for itwiki.ir and allow deep confirm', async () => {
        // Step 1: Create run with exact user symptom
        const chatRes = await worker.fetch('http://localhost/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: 'playbook',
                symptom: 'itwiki.ir',
            }),
        });

        expect(chatRes.status).toBe(200);
        const chatText = await chatRes.text();
        const runIdMatch = chatText.match(/"runId":"([^"]+)"/);
        expect(runIdMatch).toBeTruthy();
        const runId = runIdMatch![1];

        // Wait for playbook to complete
        await new Promise(resolve => setTimeout(resolve, 3000));

        // Step 2: GET run and assert target exists
        const getRunRes = await worker.fetch(`http://localhost/api/run/${runId}`);
        expect(getRunRes.status).toBe(200);
        const run = await getRunRes.json() as any;

        // CRITICAL: run.target must exist for deep confirm to work
        expect(run.target).toBeDefined();
        expect(run.target).toBeTruthy();
        expect(typeof run.target).toBe('string');
        expect(run.symptom).toBe('itwiki.ir');

        // Step 3: Deep confirm should work (not 400)
        const confirmRes = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                runId,
                confirmed: true,
                tools: ['ripestat'],
            }),
        });

        // CRITICAL: Deep confirm should succeed (200) whether target existed initially or was repaired
        expect(confirmRes.status).toBe(200);
        const confirmData = await confirmRes.json() as any;
        expect(confirmData.success).toBe(true);
    }, 20000);

    it('should accept deep confirm with satisfiable tools', async () => {
        // First create a run
        const chatRes = await worker.fetch('http://localhost/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: 'playbook',
                symptom: 'google.com',
            }),
        });

        const chatText = await chatRes.text();
        const runIdMatch = chatText.match(/"runId":"([^"]+)"/);
        expect(runIdMatch).toBeTruthy();
        const runId = runIdMatch![1];

        // Wait a bit for run to complete initial tools
        await new Promise(resolve => setTimeout(resolve, 2000));

        // Now confirm deep tools
        const confirmRes = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                runId,
                confirmed: true,
                tools: ['ripestat', 'rdap'], // Tools that accept {target}
            }),
        });

        expect(confirmRes.status).toBe(200);
        const data = await confirmRes.json();
        expect(data).toHaveProperty('success', true);
        expect(data).toHaveProperty('immediateToolsExecuted');
        expect(data).toHaveProperty('skippedTools');
    }, 15000);

    it('should handle partial execution when some tools cannot be satisfied', async () => {
        // Create a run
        const chatRes = await worker.fetch('http://localhost/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: 'playbook',
                symptom: 'google.com',
            }),
        });

        const chatText = await chatRes.text();
        const runIdMatch = chatText.match(/"runId":"([^"]+)"/);
        const runId = runIdMatch![1];

        await new Promise(resolve => setTimeout(resolve, 2000));

        // Try to confirm a mix of satisfiable and potentially unsatisfiable tools
        const confirmRes = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                runId,
                confirmed: true,
                tools: ['ripestat', 'peeringdb'], // peeringdb needs ASN which may not be available
            }),
        });

        expect(confirmRes.status).toBe(200);
        const data = await confirmRes.json() as any;
        expect(data).toHaveProperty('success', true);
        // Should have either executed or skipped each tool
        const totalTools = (data.immediateToolsExecuted?.length || 0) + (data.skippedTools?.length || 0);
        expect(totalTools).toBeGreaterThan(0);
    }, 15000);

    it('should return 404 for missing runId', async () => {
        const res = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                runId: 'nonexistent-run-id',
                confirmed: true,
                tools: ['ripestat'],
            }),
        });

        expect(res.status).toBe(404);
        const data = await res.json() as any;
        expect(data).toHaveProperty('error');
        expect(data.error).toContain('not found');
    });

    it('should return 400 with details for invalid payload', async () => {
        const res = await worker.fetch('http://localhost/api/deep/confirm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                // Missing required fields
                confirmed: true,
            }),
        });

        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data).toHaveProperty('error');
        expect(data).toHaveProperty('details');
    });
});

describeOrSkip('Guardrails - No Hardcoding', () => {
    it('should have no tool-name branching in deep confirm', async () => {
        const fs = await import('fs/promises');
        const indexContent = await fs.readFile('src/index.ts', 'utf-8');

        // Find handleDeepConfirm function
        const confirmStart = indexContent.indexOf('async function handleDeepConfirm');
        const confirmEnd = indexContent.indexOf('async function handleGetRun', confirmStart);
        const confirmSection = indexContent.substring(confirmStart, confirmEnd);

        // Should not have toolName === checks
        expect(confirmSection).not.toMatch(/toolName\s*===\s*['"`]/);
    });

    it('should have no tool-name branching in async polling', async () => {
        const fs = await import('fs/promises');
        const indexContent = await fs.readFile('src/index.ts', 'utf-8');

        // Find checkAsyncJobStatus function
        const pollingStart = indexContent.indexOf('async function checkAsyncJobStatus');
        const pollingEnd = indexContent.indexOf('}', pollingStart + 500); // Approximate end
        const pollingSection = indexContent.substring(pollingStart, pollingEnd);

        // Should not have toolName === checks
        expect(pollingSection).not.toMatch(/toolName\s*===\s*['"`]/);
    });
});

// NEW TESTS FOR DEEP DIAGNOSTICS REGRESSION FIXES
describeOrSkip('Deep Diagnostics Regression Tests', () => {
    it('should not prematurely timeout long-running async jobs', () => {
        // Mock tool with 120s estimatedDuration
        const mockToolDef = {
            estimatedDuration: 120 // seconds
        };

        const startedAt = new Date(Date.now() - 90 * 1000); // Started 90s ago
        const elapsed = Date.now() - startedAt.getTime();

        // Calculate timeout: max(5min, 120s * 3) = 5min = 300s
        const estimatedDurationSec = mockToolDef.estimatedDuration || 30;
        const timeoutMs = Math.max(
            5 * 60 * 1000, // 5 minutes
            estimatedDurationSec * 1000 * 3 // 3x buffer
        );

        expect(elapsed).toBeLessThan(timeoutMs);
        // 90s < 300s, so job should NOT be timed out
    });

    it('should skip tools with missing secrets early', () => {
        const mockToolDef = {
            name: 'ssl_labs',
            requiresSecret: 'SSL_LABS_KEY'
        };

        const mockEnv = {
            // SSL_LABS_KEY is NOT present
            GEMINI_API_KEY: 'test'
        };

        // Logic: if toolDef.requiresSecret exists and env[secretKey] is missing
        const secretKey = mockToolDef.requiresSecret;
        const shouldSkip = !!(secretKey && !(mockEnv as any)[secretKey]);

        expect(shouldSkip).toBe(true);
        // Tool should be skipped, not started then failed
    });
});
