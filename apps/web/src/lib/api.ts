/**
 * API client for TracePilot Worker
 */

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787';

export interface ChatResponse {
    runId: string;
    messages: Array<{
        role: string;
        content: string;
        timestamp: string;
    }>;
    evidence: any[];
    summary: {
        whatChecked: string[];
        whatFound: string[];
        nextSteps: string[];
    };
}

export async function sendChatMessage(symptom: string): Promise<ChatResponse> {
    const response = await fetch(`${API_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            symptom,
            mode: 'playbook',
        }),
    });

    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Chat request failed');
    }

    return await response.json();
}

export async function getRun(runId: string): Promise<any> {
    const response = await fetch(`${API_BASE_URL}/api/run/${runId}`);

    if (!response.ok) {
        throw new Error('Failed to fetch run');
    }

    return await response.json();
}

export async function getReport(runId: string): Promise<string> {
    const response = await fetch(`${API_BASE_URL}/api/report/${runId}`);

    if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`Report fetch failed: ${response.status} ${response.statusText} ${text}`);
    }

    return await response.text();
}
