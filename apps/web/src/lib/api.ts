/**
 * API client for worker endpoints
 */

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787';

export interface ChatResponse {
    runId: string;
    target?: string; // Optional target for tracking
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

export async function sendChatMessage(symptom: string, sessionId?: string): Promise<ChatResponse> {
    const response = await fetch(`${API_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            symptom,
            mode: 'playbook',
            sessionId, // Include sessionId if provided for session seeding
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

/**
 * Send agent mode message (multi-turn conversation)
 */
export async function sendAgentMessage(params: {
    sessionId: string;
    message: string;
    runId?: string;
    confirmedTools?: string[];
}): Promise<{
    sessionId: string;
    response: string;
    evidence?: any[];
    needsConfirmation?: {
        tools: string[];
        reason: string;
    };
}> {
    const response = await fetch(`${API_BASE_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            mode: 'agent',
            sessionId: params.sessionId,
            message: params.message,
            runId: params.runId,
            confirmedTools: params.confirmedTools,
        }),
    });

    if (!response.ok) {
        throw new Error(`Agent request failed: ${response.statusText}`);
    }

    return await response.json();
}
