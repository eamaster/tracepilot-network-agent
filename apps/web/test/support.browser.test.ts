import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { expect, it } from 'vitest';
import manifest from '../../../package.json';
import { projectLinks } from '../projectLinks';

// CI uses the runner's Chrome. Locally, opt in with CHROME_PATH without a browser download.
const executablePath = process.env.CHROME_PATH;
it.runIf(process.env.CI || executablePath)('keeps support voluntary, keyboard accessible and offline-safe', async () => {
    const links = projectLinks(manifest)!;
    const server = await createServer({
        server: { host: '127.0.0.1', port: 0 },
        define: { __PROJECT_LINKS__: JSON.stringify(links) },
        logLevel: 'error',
    });
    const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
    try {
        await server.listen();
        const page = await browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: 'reduce' });
        const context = page.context();
        const url = server.resolvedUrls!.local[0];
        const outgoing: string[] = [];
        await context.route('**/*', route => {
            const request = route.request();
            const dest = new URL(request.url());
            if (dest.origin === new URL(url).origin) return route.continue();
            if (dest.pathname === '/api/tools') return route.fulfill({ json: { tools: [] } });
            if (dest.pathname === '/api/health') return route.fulfill({ json: { status: 'ok' } });
            outgoing.push(request.method() + ' ' + request.url());
            return route.fulfill({ contentType: 'text/html', body: '<title>External</title>' });
        });
        await page.goto(url);
        const trigger = page.getByRole('button', { name: 'Support this project' });
        const dialog = page.getByRole('dialog');
        await trigger.waitFor();
        expect(await dialog.count()).toBe(0);
        await trigger.press('Enter');
        await dialog.waitFor();
        const panel = dialog.locator('a, button');
        for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [1366, 768], [1920, 1080]]) {
            await page.setViewportSize({ width, height });
            expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
            expect(await panel.evaluateAll(nodes => nodes.every(node => {
                const box = node.getBoundingClientRect();
                return box.width >= 44 && box.height >= 44;
            }))).toBe(true);
        }
        await page.setViewportSize({ width: 320, height: 568 });
        await page.emulateMedia({ colorScheme: 'light' });
        await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.evaluate(() => { document.documentElement.dir = 'ltr'; });
        const focused = () => page.evaluate(() => document.activeElement?.textContent);
        expect(await focused()).toBe('×');
        await page.keyboard.press('Tab');
        expect(await focused()).toContain('Star on GitHub');
        await page.keyboard.press('Escape');
        expect(await focused()).toBe('Support this project');
        await trigger.click();
        await context.setOffline(true);
        await dialog.getByRole('status').waitFor();
        expect(await page.locator('.project-support [href]').count()).toBe(0);
        await context.setOffline(false);
        await dialog.getByRole('status').waitFor({ state: 'hidden' });
        expect(outgoing).toEqual([]);

        for (const [label, destination] of [
            ['Star on GitHub', links.repository],
            ['Support this project', links.donation],
        ] as const) {
            const [tab] = await Promise.all([
                context.waitForEvent('page'),
                dialog.getByRole('link', { name: label }).click(),
            ]);
            await tab.waitForLoadState();
            expect(tab.url()).toBe(destination);
            expect(await tab.evaluate(() => [window.opener, document.referrer])).toEqual([null, '']);
            await tab.close();
        }
        expect(outgoing).toEqual(['GET ' + links.repository, 'GET ' + links.donation]);
        await dialog.getByText('Not now').click();
        expect(await focused()).toBe('Support this project');
        await page.getByRole('button', { name: /Attach Capture/ }).click();
        expect(await page.getByRole('dialog', { name: /Attach local capture/ }).isVisible()).toBe(true);
    } finally {
        await browser.close();
        await server.close();
    }
}, 30000);
