import {CaptureImport} from './capture/CaptureImport';
import {Observation,Comparison} from './capture/Observation';
import type {LocalCaptureSummary} from '@tracepilot/shared';
import { useReducer, useEffect, useRef, useState } from 'react';
import { getReport, getRun, getTools, type ChatResponse, type ToolMeta, API_BASE_URL } from '../lib/api';
import { sendChatMessageStreaming, sendAgentMessageStreaming } from '../lib/sse-client';
import { parseTarget } from '@tracepilot/shared';
import { Header } from './Header';
import { Footer } from './Footer';

// Simple markdown renderer component
function MarkdownText({ content }: { content: string }) {
    // Convert markdown to HTML
    const renderMarkdown = (text: string) => {
        return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            // Bold: **text** -> <strong>text</strong>
            .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
            // Inline code: `text` -> <code>text</code>
            .replace(/`(.+?)`/g, '<code>$1</code>')
            // Line breaks
            .replace(/\n/g, '<br/>');
    };

    return <span dangerouslySetInnerHTML={{ __html: renderMarkdown(content) }} />;
}

const UI_STATE_KEY = 'tracepilot_ui_state_v2'; // Bumped for ChatItem migration

type Phase = 'idle' | 'running_playbook' | 'ready' | 'running_agent' | 'awaiting_confirmation' | 'running_deep';

// ChatItem union types
type ChatMessage = {
    kind: 'text';
    role: 'user' | 'assistant';
    content: string;
    timestamp: string;
    replyTo?: { id: string; timestamp: string; excerpt: string }; // Reply metadata (UI-only)
};

type ChatConfirmation = {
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
        [toolName: string]: 'queued' | 'pending' | 'in_progress' | 'completed' | 'failed' | 'timed_out' | 'skipped';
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
    | { type: 'START_PLAYBOOK'; symptom: string; replyTo?: { id: string; timestamp: string; excerpt: string } | null }
    | { type: 'SET_RUN_ID'; runId: string }
    | { type: 'ADD_STREAMING_MSG'; msg: { role: string; content: string; timestamp: string } }
    | { type: 'ADD_STREAMING_EVIDENCE'; evidence: any }
    | { type: 'FINISH_PLAYBOOK'; result: ChatResponse }
    | { type: 'START_AGENT'; content: string; replyTo?: { id: string; timestamp: string; excerpt: string } | null }
    | { type: 'SET_DRAFT_ASSISTANT'; text: string }
    | { type: 'ADD_TO_HISTORY'; msg: { role: 'user' | 'assistant'; content: string; timestamp: string } }
    | { type: 'REQUEST_CONFIRMATION'; data: { tools: string[]; reason: string; estimatedCost?: string; context: 'playbook' | 'agent'; lastUserMessage?: string } }
    | { type: 'UPDATE_CONFIRMATION_STATUS'; confirmationId: string; status: 'confirmed' | 'canceled'; progress?: ChatConfirmation['progress']; toolNotes?: Record<string, string> }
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
    | { type: 'HYDRATE_BASIC'; data: { sessionId: string; currentRunId: string | null; currentTarget: string | null; phase: Phase; conversationHistory: ChatItem[] } }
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

const initialState: State = {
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

function reducer(state: State, action: Action): State {
    switch (action.type) {
        case 'START_PLAYBOOK':
            return {
                ...state,
                phase: 'running_playbook',
                currentRunId: null,
                conversationHistory: [{
                    kind: 'text',
                    role: 'user',
                    content: action.symptom,
                    timestamp: new Date().toISOString(),
                    ...(action.replyTo && { replyTo: action.replyTo })  // Attach reply metadata if present
                }],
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
                streamingEvidence: [...state.streamingEvidence, action.evidence]
            };
            if (state.result) {
                newState.result = {
                    ...state.result,
                    evidence: [...state.result.evidence, action.evidence]
                };
            }
            return newState;
        case 'FINISH_PLAYBOOK':
            const playbookSummary = `I've analyzed the target. Here is what I found:\n\n` +
                action.result.summary.whatFound.map(f => `- ${f}`).join('\n');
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
                    { kind: 'text', role: 'assistant', content: playbookSummary, timestamp: new Date().toISOString() }
                ]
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
                        ...(action.replyTo && { replyTo: action.replyTo })  // Attach reply metadata if present
                    }
                ]
            };
        case 'SET_DRAFT_ASSISTANT':
            return { ...state, draftAssistant: action.text };
        case 'ADD_TO_HISTORY':
            return {
                ...state,
                phase: 'ready',
                conversationHistory: [...state.conversationHistory, { kind: 'text', ...action.msg }],
                draftAssistant: action.msg.role === 'assistant' ? '' : state.draftAssistant,
                replyTo: null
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
                .filter(item => item.kind === 'confirmation')
                .slice(-5);

            const isDuplicate = recentConfirmations.some(item => {
                if (item.kind !== 'confirmation') return false;
                return item.confirmKey === confirmKey &&
                    item.runId === state.currentRunId &&
                    (item.status === 'pending' || item.status === 'confirmed');
            });

            if (isDuplicate) {
                return state;
            }

            // If deep approved, mark for auto-confirm
            const shouldAutoConfirm = state.activeDeep?.approved &&
                state.activeDeep.runId === state.currentRunId;

            if (shouldAutoConfirm && state.activeDeep) {
                const mergedTools = [...new Set([...state.activeDeep!.tools, ...action.data.tools])];
                const updatedHistory = state.conversationHistory.map(item =>
                    item.kind === 'confirmation' && item.id === state.activeDeep!.confirmationId
                        ? { ...item, tools: mergedTools }
                        : item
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
                    }
                ]
            };
        case 'UPDATE_CONFIRMATION_STATUS':
            return {
                ...state,
                conversationHistory: state.conversationHistory.map(item =>
                    item.kind === 'confirmation' && item.id === action.confirmationId
                        ? { ...item, status: action.status, progress: action.progress || item.progress, toolNotes: action.toolNotes || item.toolNotes }
                        : item
                )
            };
        case 'CANCEL_CONFIRMATION':
            return {
                ...state,
                phase: state.result ? 'ready' : 'idle',
                pendingConfirmationId: null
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
                phase: action.data.phase === 'running_playbook' || action.data.phase === 'running_agent' || action.data.phase === 'running_deep' ? 'ready' : action.data.phase,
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

            const existingMap = new Map(
                state.result.evidence.map(e => [e.id, e])
            );

            // Merge new evidence without duplicating
            action.evidence.forEach(newEv => {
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
                    summary: action.summary || state.result.summary
                },
                streamingEvidence: mergedEvidence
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

export function ChatPanel() {
    const [capture,setCapture]=useState<LocalCaptureSummary>();
    const [state, dispatch] = useReducer(reducer, initialState);
    const { phase, result, error, notice, currentRunId, currentTarget, replyTo, conversationHistory, streamingMessages, draftAssistant, activeDeep, pendingAutoConfirm, leftTab, composerText, sessionId } = state;

    const [tools, setTools] = useState<ToolMeta[]>([]);
    const [toolsLoading, setToolsLoading] = useState(true);
    const [toolsError, setToolsError] = useState<string | null>(null);
    const [deepToolsLoading, setDeepToolsLoading] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const conversationEndRef = useRef<HTMLDivElement>(null);
    const conversationContainerRef = useRef<HTMLDivElement>(null);

    // v6: Autoscroll lock state - only scroll when user is near bottom
    const [isNearBottom, setIsNearBottom] = useState(true);
    const prevConversationLength = useRef(conversationHistory.length);

    // Refs for deep diagnostics polling
    const deepPollingTimerRef = useRef<number | null>(null);
    const activeDeepToolsRef = useRef<string[]>([]);

    // v6: Handle scroll events to detect if user has scrolled up
    const handleScroll = () => {
        const container = conversationContainerRef.current;
        if (container) {
            const { scrollTop, scrollHeight, clientHeight } = container;
            // User is near bottom if within 100px of bottom
            const nearBottom = scrollHeight - scrollTop - clientHeight < 100;
            setIsNearBottom(nearBottom);
        }
    };

    // v6: Jump to latest button handler
    const jumpToLatest = () => {
        conversationEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        setIsNearBottom(true);
    };

    // v6: Auto-scroll only when user is near bottom and new messages arrive
    useEffect(() => {
        const newLength = conversationHistory.length;
        if (newLength > prevConversationLength.current && isNearBottom) {
            conversationEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        }
        prevConversationLength.current = newLength;
    }, [conversationHistory.length, isNearBottom]);

    // Also scroll on draftAssistant changes if near bottom
    useEffect(() => {
        if (draftAssistant && isNearBottom) {
            conversationEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        }
    }, [draftAssistant, isNearBottom]);

    // v6: Auto-focus composer when replying
    useEffect(() => {
        if (replyTo && inputRef.current) {
            inputRef.current.focus();
        }
    }, [replyTo]);

    // Fetch tools on mount
    useEffect(() => {
        getTools()
            .then(setTools)
            .catch((err) => setToolsError(err instanceof Error ? err.message : 'Failed to load capabilities'))
            .finally(() => setToolsLoading(false));
    }, []);

    // Persist UI state to localStorage
    useEffect(() => {
        const stateToSave = {
            sessionId,
            currentRunId,
            currentTarget,
            phase: (phase === 'awaiting_confirmation' || phase === 'running_deep') ? 'ready' : phase,
            conversationHistory,
        };
        localStorage.setItem(UI_STATE_KEY, JSON.stringify(stateToSave));
    }, [sessionId, currentRunId, currentTarget, phase, conversationHistory]);

    // Hydrate state on mount with v2 migration
    useEffect(() => {
        const hydrateState = async () => {
            // Try v2 first
            let saved = localStorage.getItem('tracepilot_ui_state_v2');
            let needsMigration = false;

            if (!saved) {
                // Fall back to v1 and migrate
                saved = localStorage.getItem('tracepilot_ui_state_v1');
                needsMigration = true;

                if (saved) {
                    localStorage.removeItem('tracepilot_ui_state_v1');
                }
            }

            if (!saved) return;

            try {
                const parsed = JSON.parse(saved);

                // Migrate v1 -> v2: add kind:'text' if missing
                let history = parsed.conversationHistory || [];
                if (needsMigration) {
                    history = history.map((item: any) =>
                        item.kind ? item : { kind: 'text', ...item }
                    );
                }

                // Force phase to ready if it was running_deep
                const phase = parsed.phase === 'running_deep' ? 'ready' : parsed.phase;

                // Hydrate basic state first
                dispatch({
                    type: 'HYDRATE_BASIC',
                    data: {
                        sessionId: parsed.sessionId,
                        currentRunId: parsed.currentRunId,
                        currentTarget: parsed.currentTarget,
                        phase,
                        conversationHistory: history
                    }
                });

                // Fetch run details if currentRunId exists
                if (parsed.currentRunId) {
                    const run = await getRun(parsed.currentRunId);

                    // Hydrate from run without creating new messages
                    dispatch({
                        type: 'HYDRATE_FROM_RUN',
                        run: {
                            runId: run.id,
                            target: run.target,
                            evidence: run.evidence || [],
                            summary: run.summary || { whatChecked: [], whatFound: [], nextSteps: [] }
                        }
                    });
                }
            } catch (err) {
                // Hydration failed - clean reset
                console.error('Hydration failed:', err);
                localStorage.removeItem('tracepilot_ui_state_v1');
                localStorage.removeItem('tracepilot_ui_state_v2');
                localStorage.removeItem('tracepilot_session_id');
                dispatch({ type: 'RESET' });
            }
        };

        hydrateState();
    }, []); // Run once on mount

    // Handle example chip click
    const handleExampleClick = (example: string) => {
        dispatch({ type: 'SET_COMPOSER_TEXT', text: example });
        inputRef.current?.focus();
    };

    // Helper to format duration from ms
    const formatDuration = (ms: number): string => {
        const seconds = Math.floor(ms / 1000);
        const minutes = Math.floor(seconds / 60);
        if (minutes > 0) {
            const remainingSeconds = seconds % 60;
            return remainingSeconds > 0 ? `~${minutes}m ${remainingSeconds}s` : `~${minutes}m`;
        }
        return `~${seconds}s`;
    };

    // Helper to stop deep diagnostics polling
    const stopDeepPolling = () => {
        if (deepPollingTimerRef.current) {
            clearTimeout(deepPollingTimerRef.current);
            deepPollingTimerRef.current = null;
        }
    };

    // Auto-confirm helper (called via useEffect)
    const handleAutoConfirm = async (runId: string, newTools: string[]) => {
        // Merge tools (from activeDeep state)
        if (!activeDeep) return;

        const mergedTools = [...new Set([...activeDeep.tools, ...newTools])];
        activeDeepToolsRef.current = mergedTools;

        // IMMEDIATE FEEDBACK: Update UI before API call to prevent "stuck" feeling
        const optimisticProgress: NonNullable<ChatConfirmation['progress']> = {};
        mergedTools.forEach(tool => {
            optimisticProgress[tool] = 'pending'; // All tools start as pending
        });

        dispatch({
            type: 'UPDATE_CONFIRMATION_STATUS',
            confirmationId: activeDeep.confirmationId,
            status: 'confirmed',
            progress: optimisticProgress,
            toolNotes: {}
        });

        try {
            const response = await fetch(`${API_BASE_URL}/api/deep/confirm`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    runId,
                    sessionId,
                    confirmed: true,
                    tools: newTools,
                }),
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                console.error('Auto-confirm failed:', errorData.error || response.statusText);
                return; // Keep polling stopped or at least don't restart with bad state
            }

            const result = await response.json();

            // Use new worker response format: result.progress and result.toolNotes
            const initialProgress: NonNullable<ChatConfirmation['progress']> = {};
            const toolNotes: Record<string, string> = {};

            // Seed from worker's authoritative progress map
            if (result.progress) {
                Object.assign(initialProgress, result.progress);
            }

            // Seed from worker's toolNotes
            if (result.toolNotes) {
                Object.assign(toolNotes, result.toolNotes);
            }

            // Ensure all tools have a status (fallback to queued)
            mergedTools.forEach(tool => {
                if (!initialProgress[tool]) {
                    initialProgress[tool] = 'queued';
                }
            });

            // Update confirmation status in history with authoritative data
            dispatch({
                type: 'UPDATE_CONFIRMATION_STATUS',
                confirmationId: activeDeep.confirmationId,
                status: 'confirmed',
                progress: initialProgress,
                toolNotes
            });

            // Restart polling with merged tools and initial seed
            stopDeepPolling();
            startDeepDiagnosticsPolling(runId, mergedTools, activeDeep.confirmationId, initialProgress);
        } catch (err) {
            console.error('Auto-confirm exception:', err);
        }
    };

    // Generate truthful plain-text summary from run evidence and tool statuses
    const generateDeepSummary = (run: any, confirmationItem: ChatConfirmation): string => {
        const progress = confirmationItem.progress || {};

        const completed = Object.keys(progress).filter(t => progress[t] === 'completed');
        const failed = Object.keys(progress).filter(t => progress[t] === 'failed');
        const skipped = Object.keys(progress).filter(t => progress[t] === 'skipped');
        const timedOut = Object.keys(progress).filter(t => progress[t] === 'timed_out');

        const allTerminal = Object.values(progress).every(status =>
            ['completed', 'failed', 'skipped', 'timed_out'].includes(status)
        );
        const allSuccessful = failed.length === 0 && skipped.length === 0 && timedOut.length === 0;

        let summary = 'Deep Diagnostics Summary\n\n';

        if (allSuccessful && allTerminal) {
            summary += '✅ All tools completed successfully.\n\n';
        } else {
            summary += '⚠️ Partial completion:\n';
            if (completed.length) summary += `  ✅ Completed: ${completed.join(', ')}\n`;
            if (failed.length) summary += `  ❌ Failed: ${failed.join(', ')}\n`;
            if (skipped.length) summary += `  ⏭️ Skipped: ${skipped.join(', ')}\n`;
            if (timedOut.length) summary += `  ⏱️ Timed out: ${timedOut.join(', ')}\n`;
            summary += '\n';
        }

        // Handle whatFound as array or string
        if (run.summary?.whatFound) {
            const findings = Array.isArray(run.summary.whatFound)
                ? run.summary.whatFound.map((f: string) => `- ${f}`).join('\n')
                : String(run.summary.whatFound).replace(/\\n/g, '\n');
            summary += 'Findings:\n' + findings + '\n\n';
        }

        if (run.evidence?.length) {
            const evidenceList = run.evidence
                .map((e: any) => `- ${e.title || e.type}`)
                .join('\n');
            summary += `Evidence (${run.evidence.length}):\n${evidenceList}\n\n`;
        }

        // Add Next Steps (with backend fallback)
        if (run.summary?.nextSteps?.length) {
            summary += 'Recommended Next Steps:\n';
            summary += run.summary.nextSteps.map((s: string) => `- ${s}`).join('\n');
            summary += '\n\n';
        }

        return summary;
    };

    // Helper to derive overall status from a confirmation item
    const getDerivedStatus = (item: ChatConfirmation): 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED' => {
        if (item.status === 'pending') return 'PENDING';
        if (item.status === 'canceled') return 'FAILED';

        const progress = item.progress || {};
        const statuses = Object.values(progress);

        if (statuses.length === 0) return 'RUNNING';

        const hasActive = statuses.some(s => ['pending', 'in_progress', 'queued'].includes(s));
        const hasFailed = statuses.some(s => ['failed', 'skipped', 'timed_out'].includes(s));
        const allTerminal = statuses.every(s => ['completed', 'failed', 'skipped', 'timed_out'].includes(s));

        if (hasActive) return 'RUNNING';
        if (allTerminal && !hasFailed) return 'DONE';
        if (hasFailed) return 'FAILED';
        return 'RUNNING'; // Default
    };

    // Card-based confirmation handlers (single source of truth)
    const startDeepDiagnosticsPolling = (runId: string, confirmedTools: string[], confirmationId: string, initialProgress: ChatConfirmation['progress'] = {}) => {
        const maxDuration = 5 * 60 * 1000; // 5 min timeout
        const pollInterval = 3000; // 3s
        const startTime = Date.now();

        // Closure variable (not state/ref) for the polling loop
        // Seeded with initialProgress from the confirm response
        let lastProgress: NonNullable<ChatConfirmation['progress']> = { ...initialProgress };

        const isTerminalStatus = (status: string): boolean => {
            return ['completed', 'failed', 'skipped', 'timed_out'].includes(status);
        };

        const poll = async () => {
            const elapsedTime = Date.now() - startTime;

            // Polling budget check (don't force terminal statuses - worker is source of truth)
            if (elapsedTime > maxDuration) {
                console.warn(`Deep polling exceeded ${maxDuration}ms budget. Pausing polling - jobs may still be running on worker.`);

                // Generate summary with current progress (don't mutate statuses)
                try {
                    const run = await getRun(runId);
                    if (run) {
                        const confirmItem = { progress: lastProgress } as ChatConfirmation;
                        const summary = generateDeepSummary(run, confirmItem);
                        dispatch({
                            type: 'ADD_TO_HISTORY',
                            msg: {
                                role: 'assistant',
                                content: summary + '\n\n⏸️ *Polling paused after 5 minutes. Some jobs may still be running on the server. You can resume polling or check back later.*',
                                timestamp: new Date().toISOString()
                            }
                        });
                    }
                } catch (e) {
                    console.error('Summary generation failed on polling pause:', e);
                }

                dispatch({ type: 'FINISH_DEEP_DIAGNOSTICS' });
                stopDeepPolling();
                return;
            }

            try {
                const run = await getRun(runId);
                if (!run) {
                    stopDeepPolling();
                    return;
                }

                // MERGE EVIDENCE FROM RUN (data-driven, no hardcoding)
                if (run.evidence && run.evidence.length > 0) {
                    dispatch({
                        type: 'MERGE_RUN_SNAPSHOT',
                        evidence: run.evidence,
                        summary: run.summary
                    });
                }

                const refTools = activeDeepToolsRef.current;
                const currentTools = (refTools && refTools.length > 0) ? refTools : confirmedTools;

                const newProgress: NonNullable<ChatConfirmation['progress']> = {};

                // 1. Preserve terminal statuses (never regress)
                Object.entries(lastProgress).forEach(([tool, status]) => {
                    if (isTerminalStatus(status)) {
                        newProgress[tool] = status;
                    }
                });

                // 2. Update from run.asyncJobs (object map from backend)
                const newToolNotes: Record<string, string> = {};
                if (run.asyncJobs) {
                    for (const [tool, job] of Object.entries(run.asyncJobs)) {
                        if (!newProgress[tool]) { // Only if not already terminal
                            newProgress[tool] = (job as any).status || 'pending';
                        }

                        // Extract error/skip reasons for toolNotes
                        const jobAny = job as any;
                        if (jobAny.status === 'failed' && jobAny.error) {
                            newToolNotes[tool] = jobAny.error;
                        } else if (jobAny.status === 'skipped' && jobAny.skipReason) {
                            newToolNotes[tool] = jobAny.skipReason;
                        } else if (jobAny.status === 'timed_out') {
                            newToolNotes[tool] = jobAny.error || 'Check timed out';
                        }
                    }
                }

                // 3. Ensure all current tools have a status
                currentTools.forEach(tool => {
                    if (!newProgress[tool]) {
                        newProgress[tool] = 'queued';
                    }
                });

                // Update closure variable
                lastProgress = newProgress;

                // Update state
                dispatch({
                    type: 'UPDATE_CONFIRMATION_STATUS',
                    confirmationId,
                    status: 'confirmed',
                    progress: newProgress,
                    toolNotes: newToolNotes
                });

                // 4. Check if all tools are terminal
                const allTerminal = currentTools.every(tool =>
                    isTerminalStatus(newProgress[tool] || 'queued')
                );

                if (allTerminal) {
                    const confirmItem = { progress: newProgress } as ChatConfirmation;
                    const summary = generateDeepSummary(run, confirmItem);
                    dispatch({
                        type: 'ADD_TO_HISTORY',
                        msg: {
                            role: 'assistant',
                            content: summary,
                            timestamp: new Date().toISOString()
                        }
                    });

                    dispatch({ type: 'FINISH_DEEP_DIAGNOSTICS' });
                    stopDeepPolling();
                    return;
                }

                // Schedule next poll
                deepPollingTimerRef.current = window.setTimeout(poll, pollInterval);
            } catch (err) {
                console.error('Deep polling error:', err);
                // Keep polling or stop after X consecutive errors?
                // For now, retry
                deepPollingTimerRef.current = window.setTimeout(poll, pollInterval);
            }
        };

        // Start polling loop
        poll();
    };

    // Auto-confirm effect
    useEffect(() => {
        if (pendingAutoConfirm && currentRunId) {
            handleAutoConfirm(currentRunId, pendingAutoConfirm);
            dispatch({ type: 'CLEAR_PENDING_AUTO_CONFIRM' });
        }
    }, [pendingAutoConfirm, currentRunId]);

    // Cleanup polling on unmount
    useEffect(() => {
        return () => stopDeepPolling();
    }, []);


    const onSendMessage = async (text?: string) => {
        const messageText = text || composerText;
        if (!messageText.trim() || phase === 'running_playbook' || phase === 'running_agent' || phase === 'awaiting_confirmation') {
            return;
        }

        // Block sending during running_deep with notice
        if (phase === 'running_deep') {
            dispatch({ type: 'SET_NOTICE', notice: 'Deep diagnostics running; please wait...' });
            setTimeout(() => dispatch({ type: 'SET_NOTICE', notice: null }), 3000);
            return;
        }

        // Capture replyTo before clearing
        const capturedReplyTo = replyTo;
        dispatch({ type: 'SET_REPLY_TO', replyTo: null });

        // Check if message contains a new target
        const detectedTarget = parseTarget(messageText);

        // Smart intent detection - only auto-reset for diagnostic commands
        const isDiagnosticIntent =
            /^(check|test|diagnose|scan|analyze)\s/i.test(messageText.trim()) ||
            phase === 'idle';

        if (isDiagnosticIntent && detectedTarget && detectedTarget !== currentTarget) {
            // NEW TARGET DETECTED - start fresh diagnostic
            const newId = `session_${Date.now()}`;
            localStorage.setItem('tracepilot_session_id', newId);
            localStorage.removeItem(UI_STATE_KEY); // Clear stale persisted state

            dispatch({
                type: 'RESET_WITH_SESSION',
                sessionId: newId
            });

            // Pass new sessionId and replyTo to handlePlaybookStart
            await handlePlaybookStart(messageText, newId, detectedTarget, capturedReplyTo);
            return;
        }

        if (phase === 'idle') {
            await handlePlaybookStart(messageText, undefined, undefined, capturedReplyTo);
        } else {
            await handleAgentTurn(messageText, undefined, capturedReplyTo); // ✅ PASS IT
        }
    };

    const handlePlaybookStart = async (symptom: string, overrideSessionId?: string, detectedTarget?: string | null, replyTo?: typeof state.replyTo) => {
        const useSessionId = overrideSessionId || sessionId;
        dispatch({ type: 'START_PLAYBOOK', symptom, replyTo });

        try {
            let activeRunId: string | null = null; // Local variable to avoid closure staleness
            let accEvidence: any[] = []; // LOCAL ACCUMULATOR (not state)
            const evidenceKeys = new Set<string>(); // Track evidence for deduplication

            // Always use streaming for playbook now to match the "unified log" experience
            for await (const event of sendChatMessageStreaming(symptom, useSessionId, capture)) {
                if (event.type === 'run.started') {
                    setCapture(undefined);
                    activeRunId = event.data.runId;
                    dispatch({ type: 'SET_RUN_ID', runId: activeRunId });
                } else if (event.type === 'assistant.delta') {
                    dispatch({
                        type: 'ADD_STREAMING_MSG', msg: {
                            role: 'assistant',
                            content: event.data.text,
                            timestamp: new Date().toISOString()
                        }
                    });
                } else if (event.type === 'tool.result') {
                    // Dedupe using same strategy as worker
                    const evidence = event.data.evidence;
                    const key = evidence.id || `${evidence.type}:${evidence.title}:${evidence.timestamp}`;

                    if (!evidenceKeys.has(key)) {
                        accEvidence.push(evidence);
                        evidenceKeys.add(key);

                        // Also dispatch to state for UI updates
                        dispatch({ type: 'ADD_STREAMING_EVIDENCE', evidence });
                    }
                } else if (event.type === 'agent.summary') {
                    dispatch({
                        type: 'FINISH_PLAYBOOK', result: {
                            runId: activeRunId || 'unknown', // Use local var, not closure
                            target: (event.data as any).target || detectedTarget || currentTarget || null,
                            messages: [], // Will be handled by history
                            evidence: accEvidence, // USE LOCAL ACCUMULATOR
                            summary: event.data,
                        }
                    });
                } else if (event.type === 'agent.needs_confirmation') {
                    dispatch({
                        type: 'REQUEST_CONFIRMATION', data: {
                            tools: event.data.tools,
                            estimatedCost: event.data.estimatedCost,
                            reason: event.data.reason,
                            context: 'playbook'
                        }
                    });
                } else if (event.type === 'error') {
                    // Set error state
                    dispatch({ type: 'SET_ERROR', error: event.data.message });

                    // Also add as streaming message for visibility
                    dispatch({
                        type: 'ADD_STREAMING_MSG',
                        msg: {
                            role: 'assistant',
                            content: `⚠️ ${event.data.message}`,
                            timestamp: new Date().toISOString()
                        }
                    });
                }
            }
        } catch (err) {
            dispatch({ type: 'SET_ERROR', error: err instanceof Error ? err.message : 'Diagnostics failed' });
        }
    };

    const handleAgentTurn = async (message: string, confirmedTools?: string[], replyTo?: typeof state.replyTo) => {
        dispatch({ type: 'START_AGENT', content: message, replyTo });

        try {
            const events = sendAgentMessageStreaming({
                sessionId,
                message,
                runId: currentRunId || undefined,
                confirmedTools,
            });

            let assistantResponse = '';

            for await (const event of events) {
                if (event.type === 'assistant.delta') {
                    assistantResponse += event.data.text;
                    dispatch({ type: 'SET_DRAFT_ASSISTANT', text: assistantResponse });
                } else if (event.type === 'tool.started') {
                    // Update log or show tool activity
                    dispatch({
                        type: 'ADD_STREAMING_MSG', msg: {
                            role: 'assistant',
                            content: `📡 Running tool: ${event.data.tool} on ${event.data.target}`,
                            timestamp: new Date().toISOString()
                        }
                    });
                } else if (event.type === 'tool.result') {
                    dispatch({ type: 'ADD_STREAMING_EVIDENCE', evidence: event.data.evidence });
                } else if (event.type === 'app.action') {
                    handleAppAction(event.data);
                } else if (event.type === 'agent.needs_confirmation') {
                    dispatch({
                        type: 'REQUEST_CONFIRMATION', data: {
                            tools: event.data.tools,
                            estimatedCost: event.data.estimatedCost,
                            reason: event.data.reason,
                            context: 'agent',
                            lastUserMessage: message
                        }
                    });
                    return; // Stop processing this turn
                } else if (event.type === 'error') {
                    // Set error state (for error box display)
                    dispatch({ type: 'SET_ERROR', error: event.data.message });

                    // ALSO append error as assistant message to prevent silent failure
                    const errorText = `⚠️ ${event.data.message}`;
                    assistantResponse += errorText;
                    dispatch({ type: 'SET_DRAFT_ASSISTANT', text: assistantResponse });
                }
            }

            if (assistantResponse) {
                dispatch({
                    type: 'ADD_TO_HISTORY', msg: {
                        role: 'assistant',
                        content: assistantResponse,
                        timestamp: new Date().toISOString()
                    }
                });
            }
            dispatch({ type: 'FINISH_AGENT' });
            dispatch({ type: 'SET_LEFT_TAB', tab: 'summary' });
        } catch (err) {
            dispatch({ type: 'SET_ERROR', error: err instanceof Error ? err.message : 'Agent request failed' });
        }
    };

    const handleAppAction = (action: { type: string; params?: any }) => {
        if (action.type === 'download_report') {
            handleDownloadReport();
        } else if (action.type === 'new_diagnostic') {
            dispatch({ type: 'RESET' });
        } else if (action.type === 'run_deep_diagnostics') {
            handleDeepDiagnostics();
        }
    };

    const handleDownloadReport = async () => {
        if (!result) return;

        try {
            const runId = currentRunId || result.runId;
            if (!runId) throw new Error('Missing runId for report download');
            const markdown = await getReport(runId);
            const blob = new Blob([markdown], { type: 'text/markdown' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `tracepilot-report-${runId}.md`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (err) {
            dispatch({ type: 'SET_ERROR', error: err instanceof Error ? err.message : 'Failed to download report' });
        }
    };

    // Card-based confirmation handlers (single source of truth)
    const [confirmingId, setConfirmingId] = useState<string | null>(null); // Track which confirmation is in progress

    const handleConfirmFromCard = async (confirmationId: string, tools: string[]) => {
        if (!currentRunId) return;

        // IMMEDIATE FEEDBACK: Show "Starting..." state
        setConfirmingId(confirmationId);

        // Immediate optimistic UI update
        const optimisticProgress: NonNullable<ChatConfirmation['progress']> = {};
        tools.forEach(tool => {
            optimisticProgress[tool] = 'pending';
        });

        dispatch({
            type: 'UPDATE_CONFIRMATION_STATUS',
            confirmationId,
            status: 'confirmed',
            progress: optimisticProgress,
            toolNotes: {}
        });

        // Transition to running_deep BEFORE API call
        dispatch({
            type: 'START_DEEP_DIAGNOSTICS',
            activeDeep: {
                runId: currentRunId,
                tools,
                confirmationId,
                approved: true
            }
        });

        // Start polling immediately (before API completes)
        activeDeepToolsRef.current = tools;
        stopDeepPolling();
        startDeepDiagnosticsPolling(currentRunId, tools, confirmationId, optimisticProgress);

        try {
            // API call in background
            const response = await fetch(`${API_BASE_URL}/api/deep/confirm`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    runId: currentRunId,
                    sessionId,
                    tools,
                    confirmed: true,
                }),
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.error || 'Confirmation failed');
            }

            const result = await response.json();

            // Use new worker response format: result.progress and result.toolNotes
            const initialProgress: NonNullable<ChatConfirmation['progress']> = {};
            const toolNotes: Record<string, string> = {};

            // Seed from worker's authoritative progress map
            if (result.progress) {
                Object.assign(initialProgress, result.progress);
            }

            // Seed from worker's toolNotes
            if (result.toolNotes) {
                Object.assign(toolNotes, result.toolNotes);
            }

            // Ensure all tools have a status (fallback to queued)
            tools.forEach(tool => {
                if (!initialProgress[tool]) {
                    initialProgress[tool] = 'queued';
                }
            });

            // Update confirmation with authoritative data from worker
            dispatch({
                type: 'UPDATE_CONFIRMATION_STATUS',
                confirmationId,
                status: 'confirmed',
                progress: initialProgress,
                toolNotes
            });
        } catch (err) {
            stopDeepPolling();
            dispatch({ type: 'FINISH_DEEP_DIAGNOSTICS' });
            dispatch({ type: 'SET_ERROR', error: err instanceof Error ? err.message : 'Failed to confirm deep tests' });
        } finally {
            setConfirmingId(null);
        }
    };

    const handleCancelFromCard = (confirmationId: string) => {
        stopDeepPolling();
        dispatch({ type: 'UPDATE_CONFIRMATION_STATUS', confirmationId, status: 'canceled' });
        dispatch({ type: 'CANCEL_CONFIRMATION' });
    };





    // Handle Run Deep Diagnostics button click
    const handleDeepDiagnostics = async () => {
        if (!currentRunId) return;

        setDeepToolsLoading(true);

        try {
            // Fetch available deep tools from worker
            const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8787';
            const response = await fetch(`${API_BASE_URL}/api/tools`);

            if (!response.ok) {
                throw new Error('Failed to fetch tools');
            }

            const { tools } = await response.json();

            // Filter to deep tools only
            const deepTools = tools.filter((t: any) => t.category === 'deep');

            if (deepTools.length === 0) {
                dispatch({ type: 'SET_ERROR', error: 'No deep diagnostic tools available' });
                setDeepToolsLoading(false);
                return;
            }

            // Show confirmation modal with deep tools (playbook context)
            dispatch({
                type: 'REQUEST_CONFIRMATION', data: {
                    tools: deepTools.map((t: any) => t.name),
                    reason: 'Run additional deep diagnostics to gather more evidence about the network issue.',
                    context: 'playbook'
                }
            });
        } catch (err) {
            dispatch({ type: 'SET_ERROR', error: err instanceof Error ? err.message : 'Failed to load deep tools' });
        } finally {
            setDeepToolsLoading(false);
        }
    };


    // Unified handleFollowUpSubmit is now handled by onSendMessage and handleAgentTurn

    return (
        <div className="app">
            <Header />

            <div className="main-container">
                {/* Left panel: Results & Conversation */}
                <div className="chat-panel">
                    {/* Onboarding section */}
                    {phase === 'idle' && (
                        <div className="onboarding">
                            <div className="onboarding-hero">
                                <h2>Diagnose domain, IP, or URL in one run</h2>
                                <p>Produces a summary + evidence tabs, with optional deep diagnostics.</p>
                            </div>

                            {/* Example chips */}
                            <div className="example-chips">
                                <button className="chip" onClick={() => handleExampleClick('google.com')}>
                                    google.com
                                </button>
                                <button className="chip" onClick={() => handleExampleClick('1.1.1.1')}>
                                    1.1.1.1
                                </button>
                                <button className="chip" onClick={() => handleExampleClick('https://example.com')}>
                                    https://example.com
                                </button>
                                <button className="chip" onClick={() => handleExampleClick('google.com slow in Asia')}>
                                    google.com slow in Asia
                                </button>
                            </div>

                            {/* Capabilities section */}
                            <details className="capabilities">
                                <summary>What TracePilot checks</summary>

                                {toolsLoading && (
                                    <div className="capabilities-loading">Loading available diagnostics...</div>
                                )}

                                {toolsError && (
                                    <div className="capabilities-error">
                                        <p>Failed to load capabilities: {toolsError}</p>
                                        <button
                                            className="retry-btn"
                                            onClick={() => {
                                                setToolsLoading(true);
                                                setToolsError(null);
                                                getTools()
                                                    .then(setTools)
                                                    .catch((err) => setToolsError(err instanceof Error ? err.message : 'Failed to load'))
                                                    .finally(() => setToolsLoading(false));
                                            }}
                                        >
                                            Retry
                                        </button>
                                    </div>
                                )}

                                {!toolsLoading && !toolsError && (
                                    <>
                                        {/* Default checks */}
                                        <div className="tool-category">
                                            <h4>Default checks</h4>
                                            <div className="tool-list">
                                                {tools.filter(t => t.category === 'default').map(tool => (
                                                    <div key={tool.name} className="tool-item">
                                                        <div className="tool-description">{tool.description}</div>
                                                        <div className="tool-meta">
                                                            <code>Tool ID: {tool.name}</code>
                                                            {tool.estimatedDuration && (
                                                                <span className="badge badge-duration">
                                                                    {formatDuration(tool.estimatedDuration)}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>

                                        {/* Deep diagnostics */}
                                        {tools.filter(t => t.category === 'deep').length > 0 && (
                                            <div className="tool-category">
                                                <h4>Deep diagnostics</h4>
                                                <div className="tool-list">
                                                    {tools.filter(t => t.category === 'deep').map(tool => (
                                                        <div key={tool.name} className="tool-item">
                                                            <div className="tool-description">{tool.description}</div>
                                                            <div className="tool-meta">
                                                                <code>Tool ID: {tool.name}</code>
                                                                {tool.requiresSecret && (
                                                                    <span className="badge badge-key">Requires key</span>
                                                                )}
                                                                {tool.estimatedDuration && (
                                                                    <span className="badge badge-duration">
                                                                        {formatDuration(tool.estimatedDuration)}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                                <p className="deep-note">
                                                    Deep diagnostics may require confirmation and optional API keys.
                                                </p>
                                            </div>
                                        )}
                                    </>
                                )}
                            </details>
                        </div>
                    )}

                    {error && (
                        <div className="error-box">
                            <strong>Error:</strong> {error}
                        </div>
                    )}

                    {/* Show Log during playbook/agent run */}
                    {(phase === 'running_playbook' || phase === 'running_agent') && (
                        <div className="results">
                            <div className="messages">
                                <h2>Diagnostic Log (Running...)</h2>
                                {streamingMessages.map((msg, idx) => (
                                    <div key={idx} className="message">
                                        <pre>{msg.content}</pre>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {error && (
                        <div className="error-box">
                            <strong>Error:</strong> {error}
                        </div>
                    )}

                    {/* Show streaming messages in real-time */}
                    {!result && streamingMessages.length > 0 && (
                        <div className="results">
                            <div className="messages">
                                <h2>Diagnostic Log (Streaming...)</h2>
                                {streamingMessages.map((msg, idx) => (
                                    <div key={idx} className="message">
                                        <pre>{msg.content}</pre>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Unified single panel with all tabs */}
                    {result && (
                        <div className="unified-results">
                            <Comparison cards={result.evidence}/>
                            {/* Single tab bar with all tabs */}
                            <div className="unified-tabs">
                                {/* System tabs */}
                                <button
                                    className={`unified-tab ${leftTab === 'summary' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'SET_LEFT_TAB', tab: 'summary' })}
                                >
                                    Summary
                                </button>
                                <button
                                    className={`unified-tab ${leftTab === 'log' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'SET_LEFT_TAB', tab: 'log' })}
                                >
                                    Log
                                </button>
                                <button
                                    className={`unified-tab ${leftTab === 'actions' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'SET_LEFT_TAB', tab: 'actions' })}
                                >
                                    Actions
                                </button>

                                {/* Evidence tabs - grouped by type to avoid duplicates */}
                                {(() => {
                                    // Type definition for grouped evidence
                                    type EvidenceGroup = { cards: Array<{ card: typeof result.evidence[0]; idx: number }> };

                                    // Group evidence by type
                                    const evidenceByType = result.evidence.reduce((acc, card, idx) => {
                                        const type = card.type;
                                        if (!acc[type]) {
                                            acc[type] = { cards: [] };
                                        }
                                        acc[type].cards.push({ card, idx });
                                        return acc;
                                    }, {} as Record<string, EvidenceGroup>);

                                    return Object.entries(evidenceByType).map(([type, group]) => {
                                        const { cards } = group as EvidenceGroup;
                                        // Find best confidence for badge
                                        const confidences = ['high', 'medium', 'low'] as const;
                                        const bestConfidence = confidences.find(c =>
                                            cards.some((item: { card: typeof result.evidence[0]; idx: number }) => item.card.confidence === c)
                                        ) || 'low';

                                        return (
                                            <button
                                                key={type}
                                                className={`unified-tab unified-tab-${type} ${leftTab === `evidence-${type}` ? 'active' : ''}`}
                                                onClick={() => dispatch({ type: 'SET_LEFT_TAB', tab: `evidence-${type}` })}
                                            >
                                                <span className="tab-type">{type.toUpperCase()}</span>
                                                <span className={`tab-badge confidence-${bestConfidence}`}>
                                                    {cards.length}
                                                </span>
                                            </button>
                                        );
                                    });
                                })()}
                            </div>

                            {/* Tab content area */}
                            <div className="unified-content">
                                {/* Summary tab content */}
                                {leftTab === 'summary' && (
                                    <div className="summary-card">
                                        <h3>📋 Diagnostic Summary</h3>
                                        <div className="summary-grid">
                                            <div className="summary-item">
                                                <strong>What I checked:</strong>
                                                <ul>
                                                    {result.summary.whatChecked.map((item, i) => (
                                                        <li key={i}>{item}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                            <div className="summary-item">
                                                <strong>What I found:</strong>
                                                <ul>
                                                    {result.summary.whatFound.map((item, i) => (
                                                        <li key={i}>{item}</li>
                                                    ))}
                                                </ul>
                                            </div>
                                        </div>

                                        <div className="next-steps-box">
                                            <strong>🚀 Recommended Next Steps:</strong>
                                            <ul>
                                                {result.summary.nextSteps.map((step, i) => (
                                                    <li key={i} className="next-step-item">
                                                        {step}
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    </div>
                                )}

                                {/* Log tab content */}
                                {leftTab === 'log' && (
                                    <div className="messages">
                                        <h2>Full Diagnostic Log</h2>
                                        {(result.messages.length > 0 ? result.messages : streamingMessages).map(
                                            (msg, idx) => (
                                                <div key={idx} className="message">
                                                    <div className="message-header">
                                                        Assistant • {new Date(msg.timestamp).toLocaleTimeString()}
                                                    </div>
                                                    <pre>{msg.content}</pre>
                                                </div>
                                            )
                                        )}
                                    </div>
                                )}

                                {/* Actions tab content */}
                                {leftTab === 'actions' && (
                                    <div className="actions">
                                        <h2>Actions</h2>
                                        <div className="action-buttons">
                                            <button onClick={handleDownloadReport} className="report-btn">
                                                📄 Download Report
                                            </button>
                                            <button
                                                onClick={() => {
                                                    const newId = `session_${Date.now()}`;
                                                    localStorage.setItem('tracepilot_session_id', newId);
                                                    localStorage.removeItem(UI_STATE_KEY);
                                                    dispatch({ type: 'RESET' });
                                                }}
                                                className="reset-btn"
                                            >
                                                🔄 New Diagnostic
                                            </button>
                                            {currentRunId && (
                                                <button
                                                    onClick={handleDeepDiagnostics}
                                                    disabled={deepToolsLoading || phase === 'running_playbook' || phase === 'running_agent'}
                                                    className="deep-btn"
                                                >
                                                    {deepToolsLoading ? '⏳ Loading...' : '🔍 Run Deep Diagnostics'}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                )}

                                {/* Evidence card content - show all cards of selected type */}
                                {leftTab.startsWith('evidence-') && (() => {
                                    const selectedType = leftTab.replace('evidence-', '');
                                    const cardsOfType = result.evidence.filter(card => card.type === selectedType);
                                    if (cardsOfType.length === 0) return null;

                                    return cardsOfType.map((card) => (
                                        <div key={card.id} className={`evidence-card-content evidence-${card.type}`}>
                                            <h3>{card.title}</h3><Observation card={card}/>

                                            <div className="evidence-meta">
                                                <span className={`confidence confidence-${card.confidence}`}>
                                                    Confidence: {card.confidence.toUpperCase()}
                                                </span>
                                                <span className="timestamp">
                                                    {new Date(card.timestamp).toLocaleTimeString()}
                                                </span>
                                            </div>

                                            {card.notes && (
                                                <div className="evidence-notes">
                                                    <strong>Notes:</strong> {card.notes}
                                                </div>
                                            )}

                                            <div className="evidence-sources">
                                                <strong>Sources:</strong>
                                                <ul>
                                                    {card.sources.map((source: any, sidx: number) => (
                                                        <li key={sidx}>{source.provider}</li>
                                                    ))}
                                                </ul>
                                            </div>

                                            <details className="evidence-payload" open>
                                                <summary>View Details</summary>
                                                <pre>{JSON.stringify(card.payload, null, 2)}</pre>
                                            </details>
                                        </div>
                                    ));
                                })()}
                            </div>
                        </div>
                    )}

                    {/* Unified Conversation Thread & Composer */}
                    <div className="conversation-container">
                        <div
                            className="chat-transcript"
                            ref={conversationContainerRef}
                            onScroll={handleScroll}
                        >
                            {conversationHistory.length === 0 && phase === 'idle' && (
                                <div className="empty-message">Enter a target above to start diagnostics.</div>
                            )}


                            {conversationHistory.map((item, idx) => {
                                if (item.kind === 'text') {
                                    return (
                                        <div key={idx} className={`message-bubble ${item.role}`}>
                                            <div className="message-header">
                                                {item.role === 'assistant' ? 'TracePilot' : 'You'} • {new Date(item.timestamp).toLocaleTimeString()}
                                            </div>
                                            {item.replyTo && (
                                                <div
                                                    className="reply-indicator clickable"
                                                    onClick={() => {
                                                        const el = document.getElementById(item.replyTo!.id);
                                                        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                                    }}
                                                >
                                                    ↩ Replying to: "{item.replyTo.excerpt}"
                                                </div>
                                            )}
                                            <div className="message-content">
                                                <MarkdownText content={item.content} />
                                            </div>
                                            {item.role === 'assistant' && (
                                                <button
                                                    className="reply-action"
                                                    onClick={() => {
                                                        const excerpt = item.content.slice(0, 120).trim() + (item.content.length > 120 ? '...' : '');
                                                        dispatch({
                                                            type: 'SET_REPLY_TO',
                                                            replyTo: { id: `msg-${idx}`, timestamp: item.timestamp, excerpt }
                                                        });
                                                    }}
                                                    id={`msg-${idx}`}
                                                >
                                                    ↩ Reply
                                                </button>
                                            )}
                                        </div>
                                    );
                                } else if (item.kind === 'confirmation') {
                                    return (
                                        <div key={item.id} className="confirmation-card" id={item.id}>
                                            <div className="confirmation-header">
                                                <strong>Deep Diagnostics Request</strong>
                                                <span className={`status-badge status-${getDerivedStatus(item).toLowerCase()}`}>
                                                    {getDerivedStatus(item)}
                                                </span>
                                            </div>
                                            <div className="confirmation-body">
                                                <p>{item.reason}</p>
                                                <div className="tools-list">
                                                    <strong>Tools:</strong> {item.tools.join(', ')}
                                                </div>
                                                {item.estimatedCost && <div className="estimated-cost">Est. cost: {item.estimatedCost}</div>}
                                                {item.progress && (
                                                    <div className="progress-list">
                                                        {Object.entries(item.progress).map(([tool, status]) => (
                                                            <div key={tool} className="progress-item-container">
                                                                <div className="progress-item">
                                                                    <span>{tool}:</span>
                                                                    <span className={`status-${status}`}>{status}</span>
                                                                </div>
                                                                {item.toolNotes?.[tool] && (
                                                                    <div className="tool-note">{item.toolNotes[tool]}</div>
                                                                )}
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                                {item.status === 'pending' && (
                                                    <div className="confirmation-buttons">
                                                        <button
                                                            className="confirm-btn"
                                                            disabled={confirmingId === item.id}
                                                            onClick={() => handleConfirmFromCard(item.id, item.tools)}
                                                        >
                                                            {confirmingId === item.id ? '⏳ Starting...' : '✅ Confirm & Run'}
                                                        </button>
                                                        <button
                                                            className="cancel-btn"
                                                            onClick={() => handleCancelFromCard(item.id)}
                                                        >
                                                            ❌ Cancel
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    );
                                }
                                return null;
                            })}


                            {/* Show draft assistant message while streaming */}
                            {draftAssistant && (
                                <div className="message-bubble assistant draft">
                                    <div className="message-header">TracePilot • Streaming...</div>
                                    <div className="message-content">
                                        <MarkdownText content={draftAssistant} />
                                    </div>
                                </div>
                            )}





                            <div ref={conversationEndRef} />
                        </div>

                        {/* v6: Jump to Latest button - shown when user scrolls up */}
                        {!isNearBottom && (
                            <button
                                className="jump-to-latest"
                                onClick={jumpToLatest}
                            >
                                ↓ Jump to Latest
                            </button>
                        )}

                        {/* Reply Chip - shown when replying */}
                        {
                            replyTo && (
                                <div className="reply-chip">
                                    <span>↩ Replying to message from {new Date(replyTo.timestamp).toLocaleTimeString()}</span>
                                    <button
                                        className="reply-chip-clear"
                                        onClick={() => dispatch({ type: 'SET_REPLY_TO', replyTo: null })}
                                    >
                                        ✕
                                    </button>
                                </div>
                            )
                        }

                        {/* Notice Display */}
                        {
                            notice && (
                                <div className="notice-banner">
                                    {notice}
                                </div>
                            )
                        }

                        {phase==='idle' && <CaptureImport value={capture} onChange={setCapture}/>}
                        {/* Single Unified Composer */}
                        <form
                            onSubmit={(e) => { e.preventDefault(); onSendMessage(); }}
                            className={`composer-container ${phase === 'running_playbook' || phase === 'running_agent' || phase === 'running_deep' || phase === 'awaiting_confirmation' ? 'disabled' : ''}`}
                        >
                            <input
                                ref={inputRef}
                                type="text"
                                value={composerText}
                                onChange={(e) => dispatch({ type: 'SET_COMPOSER_TEXT', text: e.target.value })}
                                placeholder={
                                    phase === 'awaiting_confirmation'
                                        ? "Confirm or cancel the deep test request above…"
                                        : phase === 'running_deep'
                                            ? "Deep diagnostics running..."
                                            : phase === 'idle'
                                                ? "Enter a domain, IP, or URL..."
                                                : "Ask a follow-up or request deeper checks..."
                                }
                                className="composer-input"
                                disabled={phase === 'running_playbook' || phase === 'running_agent' || phase === 'running_deep' || phase === 'awaiting_confirmation'}
                            />
                            <button
                                type="submit"
                                className="composer-submit"
                                disabled={phase === 'running_playbook' || phase === 'running_agent' || phase === 'running_deep' || phase === 'awaiting_confirmation' || !composerText.trim()}
                            >
                                {phase.startsWith('running') || phase === 'running_deep' ? 'Processing...' : 'Send'}
                            </button>
                        </form>
                    </div>


                </div>
                <Footer />
            </div>
        </div>
    );
}
