import { getRun, request } from './api';
import type { Progress } from '../hooks/sessionState';
import { CONFIG, type Run } from '@tracepilot/shared';

const terminal = new Set(['completed', 'failed', 'skipped', 'timed_out']);
const { INTERVAL_MS: pollMs, TIMEOUT_WINDOW_MS: timeoutMs } = CONFIG.POLLING;

export async function runDeep(
    runId: string,
    sessionId: string,
    tools: string[],
    signal: AbortSignal,
    update: (run: Run, progress: Progress, notes: Progress) => void,
) {
    const response = await request('deep/confirm', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId, sessionId, tools, confirmed: true }),
    });
    const result = await response.json();
    const progress: Progress = { ...result.progress },
        notes: Progress = { ...result.toolNotes };
    const deadline = Date.now() + timeoutMs;
    // Wait for confirmation before polling, so an older snapshot cannot win the race.
    while (!signal.aborted) {
        const run = await getRun(runId, signal);
        for (const tool of tools) {
            const job = run.asyncJobs?.[tool];
            if (job && !terminal.has(progress[tool])) progress[tool] = job.status;
            const reason = job?.error ?? job?.skipReason;
            if (reason) notes[tool] = reason;
        }
        const selected = Object.fromEntries(tools.map((t) => [t, progress[t] ?? 'pending']));
        update(run, selected, { ...notes });
        if (Object.values(selected).every((status) => terminal.has(status))) return;
        if (Date.now() >= deadline)
            throw new Error('Stopped waiting for extended checks. Reload to check the latest results.');
        await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
}
