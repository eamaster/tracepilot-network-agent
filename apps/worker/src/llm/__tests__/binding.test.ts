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

it.each([
    { response: 'The recorded HTTP request timed out.' },
    { response: { action: 'assistant_response', content: 'The recorded HTTP request timed out.' } },
    { choices: [{ message: { content: 'The recorded HTTP request timed out.' } }] },
])('accepts native and compatible answers', async (response) => {
    const run = vi.fn().mockResolvedValue(response);
    const plan = await callLLM({
        messages: [{ role: 'user', content: 'whats problem' }],
        toolCatalog: [],
        env: { AI: { run } } as any,
        logger,
    });
    expect(plan).toEqual({ action: 'assistant_response', content: 'The recorded HTTP request timed out.' });
    expect(Object.keys(run.mock.calls[0][1]).sort()).toEqual(['max_tokens', 'messages', 'temperature']);
});
it.each([
    [{}, 'missing_binding'],
    [
        {
            AI: {
                run: async () => {
                    throw Error('provider failure');
                },
            },
        },
        'model_error',
    ],
    [{ AI: { run: async () => ({ choices: [] }) } }, 'parse_error'],
    [
        {
            AI: {
                run: async () => {
                    throw Error('timed out');
                },
            },
        },
        'timeout',
    ],
])('classifies binding and provider errors', async (env, code) => {
    await expect(callLLM({ messages: [], toolCatalog: [], env: env as any, logger })).rejects.toMatchObject(
        { code },
    );
});
