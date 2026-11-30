import {httpFinding} from '@tracepilot/shared';
import type { Run } from '@tracepilot/shared';
import { CONFIG } from '@tracepilot/shared';

/**
 * Storage interface for run persistence
 * Implemented with KV, can be swapped to D1 later
 */

export interface Session {
    sessionId: string;
    createdAt: string;
    updatedAt: string;
    conversationHistory: Array<{
        role: 'user' | 'assistant';
        content: string;
        timestamp: string;
    }>;
    currentRunId?: string; // Link to active run if any
    target?: string; // Current diagnostic target (domain, IP, URL)
    evidence: any[]; // Cumulative evidence across conversation (EvidenceCard[])
    lastSummary?: { // Cache of last playbook summary
        whatChecked: string[];
        whatFound: string[];
        nextSteps: string[];
    };
}

export interface IStorage {
    saveRun(runId: string, run: Run): Promise<void>;
    getRun(runId: string): Promise<Run | null>;
    updateRun(runId: string, updates: Partial<Run>): Promise<void>;
    listRuns(limit?: number): Promise<Run[]>;
    // Session management
    getSession(sessionId: string): Promise<Session | null>;
    saveSession(sessionId: string, session: Session): Promise<void>;
}

/**
 * KV implementation with privacy controls and TTL
 */
export class KVStorage implements IStorage {
    constructor(private kv: KVNamespace) { }

    private redactHeaders(headers: Record<string, string>): Record<string, string> {
        const redacted: Record<string, string> = {};

        for (const [key, value] of Object.entries(headers)) {
            const lowerKey = key.toLowerCase();
            if ((CONFIG.SENSITIVE_HEADERS as readonly string[]).includes(lowerKey)) {
                redacted[key] = '[REDACTED]';
            } else {
                redacted[key] = value;
            }
        }

        return redacted;
    }

    async saveRun(runId: string, run: Run): Promise<void> {
        const key = `run:${runId}`;

        // Deep copy and redact sensitive data
        const sanitizedRun = JSON.parse(JSON.stringify(run));

        // Redact headers from evidence cards
        for (const evidence of sanitizedRun.evidence || []) {
            if (evidence.payload?.headers) {
                evidence.payload.headers = this.redactHeaders(evidence.payload.headers);
            }
        }

        await this.kv.put(key, JSON.stringify(sanitizedRun), {
            expirationTtl: CONFIG.CACHE_TTL.RUN_STORAGE,
        });
    }

    async getRun(runId: string): Promise<Run | null> {
        const key = `run:${runId}`;
        const data = await this.kv.get(key);

        if (!data) {
            return null;
        }

        const run: Run = JSON.parse(data);
        const http = run.evidence.find(card=>card.type==='http' && !card.payload.tcpProbe);
        if (http && !(http.payload.status >= 100) && run.summary) {
            run.summary.whatFound = run.summary.whatFound.map(line=>
                line.startsWith('Site responding with HTTP 0 (') ? httpFinding(http.payload) : line
            );
        }
        return run;
    }

    async updateRun(runId: string, updates: Partial<Run>): Promise<void> {
        const existing = await this.getRun(runId);

        if (!existing) {
            throw new Error(`Run ${runId} not found`);
        }

        const updated = { ...existing, ...updates, updatedAt: new Date().toISOString() };
        await this.saveRun(runId, updated);
    }

    async listRuns(limit: number = 10): Promise<Run[]> {
        // Note: KV list is eventually consistent and has limitations
        // For production, consider D1 for better querying
        const list = await this.kv.list({ prefix: 'run:', limit });

        const runs: Run[] = [];
        for (const key of list.keys) {
            const data = await this.kv.get(key.name);
            if (data) {
                runs.push(JSON.parse(data));
            }
        }

        return runs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }

    async getSession(sessionId: string): Promise<Session | null> {
        const key = `session:${sessionId}`;
        const data = await this.kv.get(key);

        if (!data) {
            return null;
        }

        return JSON.parse(data);
    }

    async saveSession(sessionId: string, session: Session): Promise<void> {
        const key = `session:${sessionId}`;

        // Session data doesn't need redaction (no sensitive headers)
        await this.kv.put(key, JSON.stringify(session), {
            expirationTtl: CONFIG.CACHE_TTL.SESSION,
        });
    }
}
