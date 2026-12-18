import type { ChatRequest, ChatEvent } from '@tracepilot/shared';
import { request } from './api';

export async function* streamChat(payload: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const response = await request('chat?stream=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
    });
    if (!response.body) throw new Error('No response stream. Please retry.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            buffer += decoder.decode(value, { stream: !done });
            const frames = buffer.split(/\r?\n\r?\n/);
            buffer = done ? '' : frames.pop()!;
            for (const frame of frames) {
                const data = frame
                    .split(/\r?\n/)
                    .filter((line) => line.startsWith('data:'))
                    .map((line) => line.slice(5).trimStart())
                    .join('\n');
                if (!data) continue;
                const event: ChatEvent = JSON.parse(data);
                if (event.type === 'error') throw new Error(event.data.message);
                yield event;
            }
            if (done) break;
        }
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}
