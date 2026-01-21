import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { unstable_dev, type UnstableDevWorker } from 'wrangler';

describe('Deep Confirm Integration Tests', () => {
    let worker: UnstableDevWorker;

    beforeAll(async () => {
        worker = await unstable_dev('src/index.ts', {
            experimental: { disableExperimentalWarning: true },
        });
    }, 30000);

    afterAll(async () => {
        await worker.stop();
    });

    it('should create run with target via /api/chat', async () => {
        const res = await worker.fetch('http://localhost/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                mode: 'playbook',
                symptom: 'google.com',
            }),
        });

        expect(res.status).toBe(200);
        const contentType = res.headers.get('content-type');
        expect(contentType).toContain('text/event-stream');

        // Read SSE stream to get runId
        const text = await res.text();
        expect(text).toContain('run.started');
        expect(text).toMatch(/"runId":"[^"]+"/);
    });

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
        const data = await confirmRes.json();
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
        const data = await confirmRes.json();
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

describe('Guardrails - No Hardcoding', () => {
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
