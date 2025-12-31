import type { ChatEvent } from '@tracepilot/shared';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787';

/**
 * SSE client for streaming chat
 * Yields ChatEvent objects as they arrive
 */
export async function* sendChatMessageStreaming(
    symptom: string,
    sessionId?: string
): AsyncGenerator<ChatEvent> {
    const response = await fetch(`${API_BASE_URL}/api/chat?stream=1`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            symptom,
            mode: 'playbook',
            sessionId,
        }),
    });

    if (!response.ok) {
        throw new Error(`Streaming failed: ${response.status}`);
    }

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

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
}
