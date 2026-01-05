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

/**
 * Tool metadata (subset of ToolDefinition returned by /api/tools)
 * /api/tools does not return inputSchema, so we use a narrower type
 */
export interface ToolMeta {
    name: string;
    description: string;
    category: 'default' | 'deep';
    estimatedDuration?: number;
    requiresSecret?: string;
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

export async function getTools(): Promise<ToolMeta[]> {
    const response = await fetch(`${API_BASE_URL}/api/tools`);

    if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`Tools fetch failed: ${response.status} ${response.statusText} ${text}`);
    }

    const data = await response.json();
    return data.tools || [];
}
