import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import { it, expect } from 'vitest';
import { normalizeDNSResponses } from '@tracepilot/shared';

const executablePath = process.env.CHROME_PATH;
const ip = '192.0.2.10';
const dns = normalizeDNSResponses(
    ['cloudflare', 'google'].map((resolver) => ({
        resolver,
        recordType: 'A',
        latencyMs: 12,
        response: { Status: 0, Answer: [{ type: 1, name: 'example.test.', data: ip, TTL: 60 }] },
    })),
    'example.test',
);
const when = '2026-01-01T12:00:00.000Z';
const cards = [
    { type: 'dns', payload: dns },
    { type: 'http', payload: { status: 200, timing: { total: 13 } } },
].map(({ type, payload }) => ({
    id: type,
    title: type,
    confidence: 'high',
    timestamp: when,
    sources: [],
    type,
    payload,
}));
const run = {
    id: 'run_mock',
    target: 'example.test',
    createdAt: when,
    evidence: cards,
    messages: [],
    summary: { whatChecked: [], whatFound: [], nextSteps: [] },
};
const frame = (type: string, data: unknown) => 'data: ' + JSON.stringify({ type, data }) + '\r\n\r\n';
const stream =
    frame('run.started', { runId: run.id }) +
    cards.map((evidence) => frame('tool.result', { evidence })).join('') +
    frame('agent.summary', run.summary);

it.runIf(executablePath || process.env.CI)(
    'runs the production app, recovers from interruption and caches only the scoped shell',
    async () => {
        const dir = await mkdtemp(join(tmpdir(), 'tracepilot-'));
        const config = {
            logLevel: 'error' as const,
            build: { outDir: dir, emptyOutDir: true },
            define: { 'import.meta.env.PROD': 'true' },
        };
        await build(config);
        const server = await preview({ ...config, preview: { port: 0, host: '127.0.0.1' } });
        const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
        try {
            const page = await browser.newPage({ viewport: { width: 1366, height: 794 } });
            const ctx = page.context(),
                url = server.resolvedUrls!.local[0];
            const errors: string[] = [];
            page.on('pageerror', (e) => errors.push(e.message));
            let starts = 0,
                approvals = 0;
            await ctx.route('**/api/**', (route) => {
                const req = route.request(),
                    path = new URL(req.url()).pathname;
                if (path.endsWith('/health'))
                    return route.fulfill({ json: { status: 'ok', aiAvailable: true } });
                if (path.endsWith('/tools'))
                    return route.fulfill({
                        json: {
                            tools: [{ category: 'deep', name: 'ripestat', description: 'RIPEstat routing' }],
                        },
                    });
                if (path.endsWith('/chat')) {
                    const data = req.postDataJSON();
                    const body =
                        data.mode === 'agent'
                            ? frame('assistant.delta', { text: 'The **Worker** saw a response.' })
                            : ++starts === 1
                              ? frame('run.started', { runId: 'incomplete' })
                              : stream;
                    return route.fulfill({ contentType: 'text/event-stream', body });
                }
                if (path.endsWith('/confirm')) {
                    approvals++;
                    expect(req.postDataJSON().tools).toEqual(['ripestat']);
                    return route.fulfill({ json: { progress: { ripestat: 'completed' } } });
                }
                if (path.includes('/run/')) return route.fulfill({ json: run });
                if (path.includes('/report/')) return route.fulfill({ body: '## Report' });
                return route.abort();
            });
            await page.goto(url);
            await page.getByText('API online').waitFor();
            await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
            const app = await page.evaluate(async () => {
                const registration = await navigator.serviceWorker.ready;
                const href = document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href;
                const manifest = await (await fetch(href)).json();
                const keys = await caches.keys();
                return {
                    scope: registration.scope,
                    manifest,
                    assets: (await (await caches.open(keys[0])).keys()).map((r) => r.url),
                };
            });
            expect(app.scope).toBe(url);
            expect(app.manifest).toMatchObject({ display: 'standalone', scope: './', start_url: './' });
            expect(app.manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(
                expect.arrayContaining(['192x192', '512x512']),
            );
            for (const icon of app.manifest.icons) {
                const size = await page.evaluate(async (src) => {
                    const img = new Image();
                    img.src = src;
                    await img.decode();
                    return img.naturalWidth;
                }, icon.src);
                expect(size).toBe(parseInt(icon.sizes, 10));
            }
            const button = (name: string) => page.getByRole('button', { name, exact: true });
            const target = page.getByLabel('Diagnostic target', { exact: true });
            await target.fill('example.test');
            await target.press('Enter');
            await page.getByRole('alert').filter({ hasText: 'ended before' }).waitFor();
            await button('Diagnose').click();
            await page.getByText('Reachable from Cloudflare').waitFor();
            expect(await page.locator('.overview').innerText()).not.toContain(ip);
            expect(await page.getByText(/redirect/i).count()).toBe(0);
            await button('DNS').click();
            expect(await page.getByText(ip, { exact: true }).count()).toBe(2);
            await button('Explain the DNS results').click();
            await page.locator('.message strong').waitFor();
            await button('Extended checks').click();
            await page.getByRole('dialog').waitFor();
            expect(approvals).toBe(0);
            await page.keyboard.press('Escape');
            await button('Extended checks').click();
            await page.getByRole('checkbox').check();
            await button('Run selected (1)').click();
            await page
                .locator('.run-log')
                .getByText(/completed/)
                .waitFor();
            expect(approvals).toBe(1);
            const [download] = await Promise.all([
                page.waitForEvent('download'),
                button('Download report').click(),
            ]);
            expect(download.suggestedFilename()).toContain(run.id);
            await button('Overview').click();
            for (const width of [320, 360, 390, 768, 1024, 1366, 1920]) {
                await page.setViewportSize({ width, height: 800 });
                expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
                    width,
                );
            }
            await page.setViewportSize({ width: 360, height: 720 });
            await button('AI copilot').click();
            expect(await page.locator('.transcript').isVisible()).toBe(true);
            await ctx.setOffline(true);
            await page.reload();
            await page.getByText(/You’re offline/).waitFor();
            expect(await button('Diagnose').isDisabled()).toBe(true);
            await button('Attach Capture').click();
            await page
                .locator('input[type=file]')
                .setInputFiles({
                    name: 'summary.json',
                    mimeType: 'application/json',
                    buffer: Buffer.from(
                        JSON.stringify({
                            schemaVersion: 1,
                            captureTool: 'tshark',
                            observationPoint: 'Laptop',
                            targetFilter: 'example.test',
                            totalFramesInspected: 1,
                            timeWindow: { startIso: when, endIso: when, durationMs: 0 },
                            findings: [],
                        }),
                    ),
                });
            await page.getByText('Preview local capture').waitFor();
            await page.keyboard.press('Escape');
            const assets = await page.evaluate(async () =>
                (await (await caches.open((await caches.keys())[0])).keys()).map((r) => r.url),
            );
            expect(assets).toEqual(app.assets);
            expect(assets.every((href) => href.startsWith(url) && !href.includes('/api/'))).toBe(true);
            await ctx.setOffline(false);
            await page.getByText('Reachable from Cloudflare').waitFor();
            await button('New run').click();
            expect(await target.inputValue()).toBe('');
            expect(errors).toEqual([]);
        } finally {
            await browser.close();
            server.httpServer.close();
            await rm(dir, { recursive: true, force: true });
        }
    },
    60000,
);
