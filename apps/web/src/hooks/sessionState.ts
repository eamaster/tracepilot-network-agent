import { mergeEvidence, type EvidenceCard, type Run } from '@tracepilot/shared';

export type Message = { role: 'user' | 'assistant'; content: string; quote?: string };
export type Progress = Record<string, string>;
export type Confirmation = { tools: string[]; reason: string; estimatedCost?: string };
type Phase = 'idle' | 'running' | 'ready' | 'asking' | 'deep';
export interface State {
    phase: Phase;
    sessionId: string;
    runId?: string;
    target: string;
    started?: string;
    evidence: EvidenceCard[];
    log: string[];
    messages: Message[];
    draft: string;
    error?: string;
    confirmation?: Confirmation;
    progress?: Progress;
    notes?: Progress;
}

export const initialState: State = {
    phase: 'idle',
    sessionId: '',
    target: '',
    evidence: [],
    log: [],
    messages: [],
    draft: '',
};
type Action =
    | { type: 'BEGIN'; target: string; sessionId: string }
    | { type: 'RUN_ID'; id: string }
    | { type: 'SNAPSHOT'; run: Run; restored?: { sessionId: string; messages: Message[] } }
    | { type: 'LOG'; line: string }
    | { type: 'CARD'; card: EvidenceCard }
    | { type: 'ASK'; message: Message }
    | { type: 'DELTA'; text: string }
    | { type: 'ANSWER'; text: string }
    | { type: 'CONFIRM'; confirmation?: Confirmation }
    | { type: 'PROGRESS'; progress: Progress; notes: Progress }
    | { type: 'DONE' }
    | { type: 'SET_ERROR'; error: string }
    | { type: 'RESET' };

export function reducer(state: State, action: Action): State {
    switch (action.type) {
        case 'RESET':
            return initialState;
        case 'BEGIN':
            return {
                ...initialState,
                phase: 'running',
                sessionId: action.sessionId,
                target: action.target,
                started: new Date().toISOString(),
            };
        case 'RUN_ID':
            return { ...state, runId: action.id };
        case 'SNAPSHOT': {
            const { run, restored } = action;
            if (!restored && state.runId !== run.id) return state;
            return {
                ...state,
                runId: run.id,
                error: undefined,
                target: run.target ?? run.symptom,
                started: run.createdAt,
                evidence: mergeEvidence(state.evidence, run.evidence),
                ...(restored && { ...restored, phase: 'ready', log: run.messages.map((msg) => msg.content) }),
            };
        }
        case 'LOG':
            return { ...state, log: [...state.log, action.line] };
        case 'CARD':
            return { ...state, evidence: mergeEvidence(state.evidence, [action.card]) };
        case 'ASK':
            return {
                ...state,
                phase: 'asking',
                messages: [...state.messages, action.message],
                error: undefined,
            };
        case 'DELTA':
            return { ...state, draft: state.draft + action.text };
        case 'ANSWER':
            return {
                ...state,
                draft: '',
                messages: [...state.messages, { role: 'assistant', content: action.text }],
            };
        case 'CONFIRM':
            return { ...state, error: undefined, confirmation: action.confirmation };
        case 'PROGRESS':
            return {
                ...state,
                phase: 'deep',
                progress: action.progress,
                notes: action.notes,
                confirmation: undefined,
                error: undefined,
            };
        case 'DONE':
            return { ...state, phase: state.runId ? 'ready' : 'idle', draft: '' };
        case 'SET_ERROR':
            return state.phase === 'running'
                ? { ...initialState, error: action.error }
                : { ...state, phase: state.runId ? 'ready' : 'idle', draft: '', error: action.error };
    }
}
