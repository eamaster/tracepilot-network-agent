import type { ChatResponse } from '../lib/api';
export const UI_STATE_KEY = 'tracepilot_ui_state_v2'; // Bumped for ChatItem migration

type Phase =
    'idle' | 'running_playbook' | 'ready' | 'running_agent' | 'awaiting_confirmation' | 'running_deep';

// ChatItem union types
type ChatMessage = {
    kind: 'text';
    role: 'user' | 'assistant';
    content: string;
    timestamp: string;
    replyTo?: { id: string; timestamp: string; excerpt: string }; // Reply metadata (UI-only)
};

export type ChatConfirmation = {
    kind: 'confirmation';
    id: string;
    runId: string;
    confirmKey: string;
    timestamp: string;
    context: 'playbook' | 'agent';
    tools: string[];
    reason: string;
    estimatedCost?: string;
    status: 'pending' | 'confirmed' | 'canceled';
    progress?: {
        [toolName: string]:
            'queued' | 'pending' | 'in_progress' | 'completed' | 'failed' | 'timed_out' | 'skipped';
    };
    toolNotes?: Record<string, string>; // tool -> reason/note
};

type ChatItem = ChatMessage | ChatConfirmation;

interface State {
    phase: Phase;
    sessionId: string;
    currentRunId: string | null;
    currentTarget: string | null;
    conversationHistory: ChatItem[]; // Updated to ChatItem union
    streamingEvidence: any[];
    streamingMessages: Array<{ role: string; content: string; timestamp: string }>;
    draftAssistant: string;
    result: ChatResponse | null;
    error: string | null;
    notice: string | null; // For non-error notices
    // pendingConfirmation REMOVED - now single source of truth in conversationHistory
    pendingConfirmationId: string | null; // Track confirmation in history
    activeDeep: {
        runId: string;
        tools: string[];
        confirmationId: string;
        approved: boolean;
    } | null;
    pendingAutoConfirm: string[] | null; // Flag for useEffect to handle auto-confirm
    replyTo: { id: string; timestamp: string; excerpt: string } | null; // Include excerpt for persistence
    leftTab: string;
    composerText: string;
}

type Action =
    | {
          type: 'START_PLAYBOOK';
          symptom: string;
          replyTo?: { id: string; timestamp: string; excerpt: string } | null;
      }
    | { type: 'SET_RUN_ID'; runId: string }
    | { type: 'ADD_STREAMING_MSG'; msg: { role: string; content: string; timestamp: string } }
    | { type: 'ADD_STREAMING_EVIDENCE'; evidence: any }
    | { type: 'FINISH_PLAYBOOK'; result: ChatResponse }
    | {
          type: 'START_AGENT';
          content: string;
          replyTo?: { id: string; timestamp: string; excerpt: string } | null;
      }
    | { type: 'SET_DRAFT_ASSISTANT'; text: string }
    | { type: 'ADD_TO_HISTORY'; msg: { role: 'user' | 'assistant'; content: string; timestamp: string } }
    | {
          type: 'REQUEST_CONFIRMATION';
          data: {
              tools: string[];
              reason: string;
              estimatedCost?: string;
              context: 'playbook' | 'agent';
              lastUserMessage?: string;
          };
      }
    | {
          type: 'UPDATE_CONFIRMATION_STATUS';
          confirmationId: string;
          status: 'confirmed' | 'canceled';
          progress?: ChatConfirmation['progress'];
          toolNotes?: Record<string, string>;
      }
    | { type: 'CANCEL_CONFIRMATION' }
    | { type: 'START_DEEP_DIAGNOSTICS'; activeDeep: NonNullable<State['activeDeep']> }
    | { type: 'FINISH_DEEP_DIAGNOSTICS' }
    | { type: 'CLEAR_PENDING_AUTO_CONFIRM' }
    | { type: 'SET_ERROR'; error: string }
    | { type: 'SET_NOTICE'; notice: string | null }
    | { type: 'SET_COMPOSER_TEXT'; text: string }
    | { type: 'SET_LEFT_TAB'; tab: string }
    | { type: 'FINISH_AGENT' }
    | { type: 'SET_REPLY_TO'; replyTo: { id: string; timestamp: string; excerpt: string } | null }
    | {
          type: 'HYDRATE_BASIC';
          data: {
              sessionId: string;
              currentRunId: string | null;
              currentTarget: string | null;
              phase: Phase;
              conversationHistory: ChatItem[];
          };
      }
    | { type: 'HYDRATE_FROM_RUN'; run: { runId: string; target: string; evidence: any[]; summary: any } }
    | { type: 'MERGE_RUN_SNAPSHOT'; evidence: any[]; summary?: any }
    | { type: 'RESET_WITH_SESSION'; sessionId: string }
    | { type: 'RESET' };

const getInitialSessionId = () => {
    const saved = localStorage.getItem('tracepilot_session_id');
    if (saved) return saved;
    const newId = `session_${Date.now()}`;
    localStorage.setItem('tracepilot_session_id', newId);
    return newId;
};

export const initialState: State = {
    phase: 'idle',
    sessionId: getInitialSessionId(),
    currentRunId: null,
    currentTarget: null,
    conversationHistory: [],
    streamingEvidence: [],
    streamingMessages: [],
    draftAssistant: '',
    result: null,
    error: null,
    notice: null,

    pendingConfirmationId: null,
    activeDeep: null,
    pendingAutoConfirm: null,
    replyTo: null,
    leftTab: 'summary',
    composerText: '',
};

function createInitialState(): State {
    return {
        phase: 'idle',
        sessionId: getInitialSessionId(),
        currentRunId: null,
        currentTarget: null,
        conversationHistory: [],
        streamingEvidence: [],
        streamingMessages: [],
        draftAssistant: '',
        result: null,
        error: null,
        notice: null,

        pendingConfirmationId: null,
        activeDeep: null,
        pendingAutoConfirm: null,
        replyTo: null,
        leftTab: 'summary',
        composerText: '',
    };
}

export function reducer(state: State, action: Action): State {
    switch (action.type) {
        case 'START_PLAYBOOK':
            return {
                ...state,
                phase: 'running_playbook',
                currentRunId: null,
                conversationHistory: [
                    {
                        kind: 'text',
                        role: 'user',
                        content: action.symptom,
                        timestamp: new Date().toISOString(),
                        ...(action.replyTo && { replyTo: action.replyTo }), // Attach reply metadata if present
                    },
                ],
                streamingEvidence: [],
                streamingMessages: [],
                result: null,
                error: null,
                notice: null,
                pendingConfirmationId: null,
                activeDeep: null,
                pendingAutoConfirm: null,
                replyTo: null,
                leftTab: 'log',
                composerText: '',
            };
        case 'SET_RUN_ID':
            return { ...state, currentRunId: action.runId };
        case 'ADD_STREAMING_MSG':
            return { ...state, streamingMessages: [...state.streamingMessages, action.msg] };
        case 'ADD_STREAMING_EVIDENCE':
            const newState = {
                ...state,
                streamingEvidence: [...state.streamingEvidence, action.evidence],
            };
            if (state.result) {
                newState.result = {
                    ...state.result,
                    evidence: [...state.result.evidence, action.evidence],
                };
            }
            return newState;
        case 'FINISH_PLAYBOOK':
            const playbookSummary =
                `I've analyzed the target. Here is what I found:\n\n` +
                action.result.summary.whatFound.map((f) => `- ${f}`).join('\n');
            return {
                ...state,
                phase: 'ready',
                result: action.result,
                currentRunId: action.result.runId,
                currentTarget: (action.result as any).target || state.currentTarget,
                streamingEvidence: [],
                leftTab: 'summary',
                conversationHistory: [
                    ...state.conversationHistory,
                    {
                        kind: 'text',
                        role: 'assistant',
                        content: playbookSummary,
                        timestamp: new Date().toISOString(),
                    },
                ],
            };
        case 'START_AGENT':
            return {
                ...state,
                phase: 'running_agent',
                draftAssistant: '',
                error: null,
                composerText: '',
                replyTo: null,
                conversationHistory: [
                    ...state.conversationHistory,
                    {
                        kind: 'text',
                        role: 'user',
                        content: action.content,
                        timestamp: new Date().toISOString(),
                        ...(action.replyTo && { replyTo: action.replyTo }), // Attach reply metadata if present
                    },
                ],
            };
        case 'SET_DRAFT_ASSISTANT':
            return { ...state, draftAssistant: action.text };
        case 'ADD_TO_HISTORY':
            return {
                ...state,
                phase: 'ready',
                conversationHistory: [...state.conversationHistory, { kind: 'text', ...action.msg }],
                draftAssistant: action.msg.role === 'assistant' ? '' : state.draftAssistant,
                replyTo: null,
            };
        case 'REQUEST_CONFIRMATION':
            // Guard: Don't create confirmation if currentRunId is missing
            if (!state.currentRunId) {
                return {
                    ...state,
                    notice: 'Preparing run...',
                };
            }

            // Create stable confirmKey
            const toolsKey = [...action.data.tools].sort().join('|');
            const confirmKey = `${state.currentRunId}:${action.data.context}:${toolsKey}`;

            // Dedupe using item.runId and item.confirmKey
            const recentConfirmations = state.conversationHistory
                .filter((item) => item.kind === 'confirmation')
                .slice(-5);

            const isDuplicate = recentConfirmations.some((item) => {
                if (item.kind !== 'confirmation') return false;
                return (
                    item.confirmKey === confirmKey &&
                    item.runId === state.currentRunId &&
                    (item.status === 'pending' || item.status === 'confirmed')
                );
            });

            if (isDuplicate) {
                return state;
            }

            // If deep approved, mark for auto-confirm
            const shouldAutoConfirm =
                state.activeDeep?.approved && state.activeDeep.runId === state.currentRunId;

            if (shouldAutoConfirm && state.activeDeep) {
                const mergedTools = [...new Set([...state.activeDeep!.tools, ...action.data.tools])];
                const updatedHistory = state.conversationHistory.map((item) =>
                    item.kind === 'confirmation' && item.id === state.activeDeep!.confirmationId
                        ? { ...item, tools: mergedTools }
                        : item,
                );

                return {
                    ...state,
                    activeDeep: { ...state.activeDeep!, tools: mergedTools },
                    conversationHistory: updatedHistory,
                    pendingAutoConfirm: action.data.tools,
                };
            }

            const confirmId = `confirm_${confirmKey}_${Date.now()}`;

            return {
                ...state,
                phase: 'awaiting_confirmation',
                pendingConfirmationId: confirmId,
                conversationHistory: [
                    ...state.conversationHistory,
                    {
                        kind: 'confirmation',
                        id: confirmId,
                        runId: state.currentRunId,
                        confirmKey,
                        timestamp: new Date().toISOString(),
                        context: action.data.context,
                        tools: action.data.tools,
                        reason: action.data.reason,
                        estimatedCost: action.data.estimatedCost,
                        status: 'pending',
                    },
                ],
            };
        case 'UPDATE_CONFIRMATION_STATUS':
            return {
                ...state,
                conversationHistory: state.conversationHistory.map((item) =>
                    item.kind === 'confirmation' && item.id === action.confirmationId
                        ? {
                              ...item,
                              status: action.status,
                              progress: action.progress || item.progress,
                              toolNotes: action.toolNotes || item.toolNotes,
                          }
                        : item,
                ),
            };
        case 'CANCEL_CONFIRMATION':
            return {
                ...state,
                phase: state.result ? 'ready' : 'idle',
                pendingConfirmationId: null,
            };
        case 'START_DEEP_DIAGNOSTICS':
            return {
                ...state,
                phase: 'running_deep',
                pendingConfirmationId: null,
                activeDeep: action.activeDeep,
            };
        case 'FINISH_DEEP_DIAGNOSTICS':
            return {
                ...state,
                phase: 'ready',
                draftAssistant: '',
                activeDeep: null,
            };
        case 'CLEAR_PENDING_AUTO_CONFIRM':
            return {
                ...state,
                pendingAutoConfirm: null,
            };
        case 'SET_ERROR':
            return {
                ...state,
                error: action.error,
                phase: state.result ? 'ready' : 'idle',
                draftAssistant: '',
            };
        case 'SET_NOTICE':
            return { ...state, notice: action.notice };
        case 'SET_COMPOSER_TEXT':
            return { ...state, composerText: action.text };
        case 'SET_LEFT_TAB':
            return { ...state, leftTab: action.tab };
        case 'FINISH_AGENT':
            return { ...state, phase: 'ready', draftAssistant: '' };
        case 'SET_REPLY_TO':
            return { ...state, replyTo: action.replyTo };
        case 'HYDRATE_BASIC':
            return {
                ...state,
                sessionId: action.data.sessionId,
                currentRunId: action.data.currentRunId,
                currentTarget: action.data.currentTarget,
                phase:
                    action.data.phase === 'running_playbook' ||
                    action.data.phase === 'running_agent' ||
                    action.data.phase === 'running_deep'
                        ? 'ready'
                        : action.data.phase,
                conversationHistory: action.data.conversationHistory,
            };
        case 'HYDRATE_FROM_RUN':
            return {
                ...state,
                currentRunId: action.run.runId,
                currentTarget: action.run.target,
                phase: 'ready',
                result: {
                    runId: action.run.runId,
                    messages: [],
                    evidence: action.run.evidence,
                    summary: action.run.summary,
                },
                streamingEvidence: action.run.evidence,
            };
        case 'MERGE_RUN_SNAPSHOT': {
            // Data-driven evidence merge for deep polling
            // Dedupe by evidence.id, preserving existing evidence first
            if (!state.result) {
                return state; // No result to merge into
            }

            const existingMap = new Map(state.result.evidence.map((e) => [e.id, e]));

            // Merge new evidence without duplicating
            action.evidence.forEach((newEv) => {
                if (!existingMap.has(newEv.id)) {
                    existingMap.set(newEv.id, newEv);
                }
            });

            const mergedEvidence = Array.from(existingMap.values());

            return {
                ...state,
                result: {
                    ...state.result,
                    evidence: mergedEvidence,
                    summary: action.summary || state.result.summary,
                },
                streamingEvidence: mergedEvidence,
            };
        }
        case 'RESET_WITH_SESSION':
            return {
                ...createInitialState(),
                sessionId: action.sessionId,
            };
        case 'RESET':
            // Purely return initial state with a flag or wait for caller to provide new ID
            // Actually, RESET usually means "full reset", so we can just return createInitialState()
            // and the caller will handle the new session ID generation and localStorage.
            return createInitialState();
        default:
            return state;
    }
}
