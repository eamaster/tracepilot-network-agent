import { it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalCaptureSummarySchema } from '@tracepilot/shared';
import { captureCards } from '../../../apps/worker/src/capture/ingest';

it('maps real PCAPNG observations to exact Wireshark frames and compares the two views', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tracepilot-'));
    try {
        const file = join(dir, 'fixture.pcapng');
        execFileSync('python3', ['test/fixture.py', file]);
        execFileSync('npm', ['run', 'build']);
        const raw = execFileSync(
            process.execPath,
            ['dist/cli.js', 'analyze', file, '--target', 'example.test'],
            { encoding: 'utf8' },
        );
        const capture = LocalCaptureSummarySchema.parse(JSON.parse(raw));
        expect(capture.findings.map((f) => [f.category, f.frameNumbers])).toEqual([
            ['dns', [1, 2]],
            ['tcp', [3, 4, 5]],
            ['tcp', [6, 7]],
            ['tcp', [8, 9, 10]],
            ['tls', [11]],
        ]);
        expect(capture.findings[1]).toMatchObject({
            status: 'no_reply',
            synCount: 3,
            summaryText: 'TCP: no reply observed during this capture',
        });
        expect(capture.findings[2]).toMatchObject({ status: 'reset', rstBy: 'remote' });
        expect(capture.findings[4]).toMatchObject({ alertLevel: 'fatal', alertCode: 40 });
        const cards = captureCards(
            'example.test',
            [
                {
                    id: 'external',
                    type: 'http',
                    observer: 'cloudflare-worker',
                    title: 'HTTP',
                    sources: [],
                    timestamp: capture.timeWindow.endIso,
                    confidence: 'high',
                    payload: { status: 200 },
                },
            ],
            capture,
        );
        expect(cards.at(-1)?.payload.conclusion).toBe(
            'Cloudflare Worker received HTTP 200. First observed difference at TCP: TCP: no reply observed during this capture (frames 3, 4, 5). The capture alone cannot locate the cause along the path.',
        );
        expect(LocalCaptureSummarySchema.safeParse({ ...capture, raw: 'data' }).success).toBe(false);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
