import { expect, it, vi } from 'vitest';
import { callLLM } from '../client';
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
it('uses configured models in order on transient failure', async () => {
    const run = vi
        .fn()
        .mockRejectedValueOnce(new Error('503 capacity'))
        .mockRejectedValueOnce(new Error('timeout'))
        .mockResolvedValue({ response: { action: 'assistant_response', content: 'OK' } });
    const plan = await callLLM({
        messages: [],
        toolCatalog: [],
        env: {
            AI: { run },
            AI_MODEL_PRIMARY: 'one',
            AI_MODEL_FALLBACK: 'two',
            AI_MODEL_LIGHT: 'three',
        } as any,
        logger,
    });
    expect(run.mock.calls.map((args) => args[0])).toEqual(['one', 'two', 'three']);
    expect(plan.action).toBe('assistant_response');
});
it('stops on a daily quota error', async () => {
    const run = vi.fn().mockRejectedValue(new Error('429 daily quota exceeded'));
    await expect(
        callLLM({ messages: [], toolCatalog: [], env: { AI: { run } } as any, logger }),
    ).rejects.toThrow('quota');
    expect(run).toHaveBeenCalledTimes(1);
});
