import { beforeAll, it, expect, vi } from 'vitest';
beforeAll(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});
it('restores the composer and exposes errors when the server cannot answer', async () => {
    const { initialState, reducer } = await import('./sessionState');
    const state = reducer(
        { ...initialState, phase: 'running_playbook' },
        { type: 'SET_ERROR', error: 'Offline' },
    );
    expect(state.phase).toBe('idle');
    expect(state.error).toBe('Offline');
});
