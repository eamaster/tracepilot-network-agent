import type { LocalCaptureSummary, ChatEvent } from '@tracepilot/shared';
import { API_BASE_URL } from './api.js';

/**
 * SSE client for streaming chat (playbook mode)
 * Yields ChatEvent objects as they arrive
 */
export async function* sendChatMessageStreaming(
    symptom: string,
    sessionId?: string,
    localCapture?: LocalCaptureSummary,
): AsyncGenerator<ChatEvent> {
    yield* streamChat({ mode: 'playbook', symptom, sessionId, localCapture });
}

async function* streamChat(payload: unknown): AsyncGenerator<ChatEvent> {
    const response = await fetch(API_BASE_URL + '/api/chat?stream=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        throw new Error(
            (await response.json().catch(() => ({}))).error || 'Request failed: ' + response.status,
        );
    }

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
        while (true) {
            const { done, value } = await reader.read();

            if (done) break;

            buffer += decoder.decode(value, { stream: true });

            // Split by SSE event delimiter
            const lines = buffer.split('\n\n');
            buffer = lines.pop() || ''; // Keep incomplete event in buffer

            for (const line of lines) {
                if (!line.trim() || line.startsWith(':')) {
                    // Skip empty lines and comments
                    continue;
                }

                if (line.startsWith('data: ')) {
                    const json = line.slice(6); // Remove "data: " prefix
                    try {
                        const event = JSON.parse(json) as ChatEvent;
                        yield event;
                    } catch (error) {
                        console.error('Failed to parse SSE event:', json, error);
                    }
                }
            }
        }
    } finally {
        reader.releaseLock();
    }
}

/**
 * Stream agent mode messages (multi-turn conversation)
 */
export async function* sendAgentMessageStreaming(params: {
    sessionId: string;
    message: string;
    runId?: string;
    confirmedTools?: string[];
}): AsyncGenerator<ChatEvent> {
    yield* streamChat({ mode: 'agent', ...params });
}
