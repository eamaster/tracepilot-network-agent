import { it, expect } from 'vitest';
import { initialState, reducer } from './sessionState';

it('restores the composer and exposes errors when the server cannot answer', () => {
    const state = reducer({ ...initialState, phase: 'running' }, { type: 'SET_ERROR', error: 'Offline' });
    expect(state.phase).toBe('idle');
    expect(state.error).toBe('Offline');
});

it('clears a previous result and target when the next run starts', () => {
    const next = reducer(
        {
            ...initialState,
            phase: 'ready',
            runId: 'old',
            target: 'old.test',
            messages: [{ role: 'user', content: 'old' }],
        },
        { type: 'BEGIN', target: 'new.test', sessionId: 'next' },
    );
    expect(next.target).toBe('new.test');
    expect(next.runId).toBeUndefined();
    expect(next.messages).toEqual([]);
});
