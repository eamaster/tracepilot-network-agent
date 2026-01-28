import { useReducer, useEffect, useRef, useState } from 'react';
import { getReport, getRun, getTools, type ChatResponse, type ToolMeta, API_BASE_URL } from '../lib/api';
import { sendChatMessageStreaming, sendAgentMessageStreaming } from '../lib/sse-client';
import { parseTarget } from '@tracepilot/shared';

const UI_STATE_KEY = 'tracepilot_ui_state_v1';

type Phase = 'idle' | 'running_playbook' | 'ready' | 'running_agent' | 'awaiting_confirmation';

interface State {
    phase: Phase;
    sessionId: string;
    currentRunId: string | null;
    currentTarget: string | null; // NEW: explicit target tracking
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>;
    streamingEvidence: any[];
    streamingMessages: Array<{ role: string; content: string; timestamp: string }>;
    draftAssistant: string;
    result: ChatResponse | null;
    error: string | null;
    pendingConfirmation: {
        tools: string[];
        reason: string;
        estimatedCost?: string;
        context: 'playbook' | 'agent';
        lastUserMessage?: string;
    } | null;
    replyTo: { id: string; timestamp: string } | null; // NEW: Reply UX state
    leftTab: string;
    composerText: string;
}

type Action =
    | { type: 'START_PLAYBOOK'; symptom: string }
    | { type: 'SET_RUN_ID'; runId: string }
    | { type: 'ADD_STREAMING_MSG'; msg: { role: string; content: string; timestamp: string } }
    | { type: 'ADD_STREAMING_EVIDENCE'; evidence: any }
    | { type: 'FINISH_PLAYBOOK'; result: ChatResponse }
    | { type: 'START_AGENT'; content: string }
    | { type: 'SET_DRAFT_ASSISTANT'; text: string }
    | { type: 'ADD_TO_HISTORY'; msg: { role: 'user' | 'assistant'; content: string; timestamp: string } }
    | { type: 'REQUEST_CONFIRMATION'; data: NonNullable<State['pendingConfirmation']> }
    | { type: 'CANCEL_CONFIRMATION' }
    | { type: 'SET_ERROR'; error: string }
    | { type: 'SET_COMPOSER_TEXT'; text: string }
    | { type: 'SET_LEFT_TAB'; tab: string }
    | { type: 'FINISH_AGENT' }
    | { type: 'SET_REPLY_TO'; replyTo: { id: string; timestamp: string } | null } // NEW
    | { type: 'HYDRATE_BASIC'; data: { sessionId: string; currentRunId: string | null; currentTarget: string | null; phase: Phase; conversationHistory: any[] } } // NEW
    | { type: 'HYDRATE_FROM_RUN'; run: { runId: string; target: string; evidence: any[]; summary: any } } // NEW
    | { type: 'RESET_WITH_SESSION'; sessionId: string } // NEW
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
    pendingConfirmation: null,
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
        pendingConfirmation: null,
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
                conversationHistory: [{ role: 'user', content: action.symptom, timestamp: new Date().toISOString() }],
                streamingEvidence: [],
                streamingMessages: [],
                result: null,
                error: null,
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
                currentTarget: (action.result as any).target || state.currentTarget, // Track target
                streamingEvidence: [], // Clear streaming evidence
                leftTab: 'summary',
                conversationHistory: [
                    ...state.conversationHistory,
                    { role: 'assistant', content: playbookSummary, timestamp: new Date().toISOString() }
                ]
            };
        case 'START_AGENT':
            return {
                ...state,
                phase: 'running_agent',
                draftAssistant: '',
                error: null,
                composerText: '',
                conversationHistory: [
                    ...state.conversationHistory,
                    { role: 'user', content: action.content, timestamp: new Date().toISOString() }
                ]
            };
        case 'SET_DRAFT_ASSISTANT':
            return { ...state, draftAssistant: action.text };
        case 'ADD_TO_HISTORY':
            return {
                ...state,
                phase: 'ready',
                conversationHistory: [...state.conversationHistory, action.msg],
                draftAssistant: action.msg.role === 'assistant' ? '' : state.draftAssistant
            };
        case 'REQUEST_CONFIRMATION':
            return { ...state, phase: 'awaiting_confirmation', pendingConfirmation: action.data };
        case 'CANCEL_CONFIRMATION':
            return { ...state, phase: state.result ? 'ready' : 'idle', pendingConfirmation: null };
        case 'SET_ERROR':
            return { ...state, error: action.error, phase: state.result ? 'ready' : 'idle' };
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
                phase: action.data.phase === 'running_playbook' || action.data.phase === 'running_agent' ? 'ready' : action.data.phase,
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
        case 'RESET_WITH_SESSION':
            return {
                ...createInitialState(),
                sessionId: action.sessionId,
            };
        case 'RESET':
            const newId = `session_${Date.now()}`;
            localStorage.setItem('tracepilot_session_id', newId);
            localStorage.removeItem('tracepilot_ui_state_v1'); // Clear persisted state
            return { ...createInitialState(), sessionId: newId };
        default:
            return state;
    }
}

export function ChatPanel() {
    const [state, dispatch] = useReducer(reducer, initialState);
    const { phase, result, error, currentRunId, currentTarget, /* replyTo, */ conversationHistory, streamingEvidence, streamingMessages, draftAssistant, pendingConfirmation, leftTab, composerText, sessionId } = state;

    const [tools, setTools] = useState<ToolMeta[]>([]);
    const [toolsLoading, setToolsLoading] = useState(true);
    const [toolsError, setToolsError] = useState<string | null>(null);
    const [deepToolsLoading, setDeepToolsLoading] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const conversationEndRef = useRef<HTMLDivElement>(null);

    // Auto-scroll conversation
    useEffect(() => {
        conversationEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [conversationHistory, draftAssistant]);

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
            phase: phase === 'awaiting_confirmation' ? 'ready' : phase, // Don't persist transient states
            conversationHistory,
        };
        localStorage.setItem(UI_STATE_KEY, JSON.stringify(stateToSave));
    }, [sessionId, currentRunId, currentTarget, phase, conversationHistory]);

    // Hydrate state on mount
    useEffect(() => {
        const hydrateState = async () => {
            const saved = localStorage.getItem(UI_STATE_KEY);
            if (!saved) return;

            try {
                const parsed = JSON.parse(saved);

                // Hydrate basic state first
                dispatch({
                    type: 'HYDRATE_BASIC',
                    data: {
                        sessionId: parsed.sessionId,
                        currentRunId: parsed.currentRunId,
                        currentTarget: parsed.currentTarget,
                        phase: parsed.phase,
                        conversationHistory: parsed.conversationHistory || []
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
                localStorage.removeItem(UI_STATE_KEY);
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

    const onSendMessage = async (text?: string) => {
        const messageText = text || composerText;
        if (!messageText.trim() || phase === 'running_playbook' || phase === 'running_agent' || phase === 'awaiting_confirmation') {
            return;
        }

        // Clear reply state
        dispatch({ type: 'SET_REPLY_TO', replyTo: null });

        // Check if message contains a new target
        const detectedTarget = parseTarget(messageText);

        // Smart intent detection - only auto-reset for diagnostic commands
        const isDiagnosticIntent =
            /^(check|test|diagnose|scan|analyze)\s/i.test(messageText.trim()) ||
            phase === 'idle';

        if (isDiagnosticIntent && detectedTarget && detectedTarget !== currentTarget) {
            // NEW TARGET DETECTED - start fresh diagnostic
            const newSessionId = `session_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
            localStorage.setItem('tracepilot_session_id', newSessionId);
            localStorage.removeItem(UI_STATE_KEY); // Clear stale persisted state

            dispatch({
                type: 'RESET_WITH_SESSION',
                sessionId: newSessionId
            });

            // Pass new sessionId to handlePlaybookStart
            await handlePlaybookStart(messageText, newSessionId, detectedTarget);
            return;
        }

        if (phase === 'idle') {
            await handlePlaybookStart(messageText);
        } else {
            await handleAgentTurn(messageText);
        }
    };

    const handlePlaybookStart = async (symptom: string, overrideSessionId?: string, detectedTarget?: string | null) => {
        const useSessionId = overrideSessionId || sessionId;
        dispatch({ type: 'START_PLAYBOOK', symptom });

        try {
            let activeRunId: string | null = null; // Local variable to avoid closure staleness
            let accEvidence: any[] = []; // LOCAL ACCUMULATOR (not state)
            const evidenceKeys = new Set<string>(); // Track evidence for deduplication

            // Always use streaming for playbook now to match the "unified log" experience
            for await (const event of sendChatMessageStreaming(symptom, useSessionId)) {
                if (event.type === 'run.started') {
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
                    dispatch({ type: 'SET_ERROR', error: event.data.message });
                }
            }
        } catch (err) {
            dispatch({ type: 'SET_ERROR', error: err instanceof Error ? err.message : 'Diagnostics failed' });
        }
    };

    const handleAgentTurn = async (message: string, confirmedTools?: string[]) => {
        dispatch({ type: 'START_AGENT', content: message });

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
                    dispatch({ type: 'SET_ERROR', error: event.data.message });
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

    const handleConfirm = async () => {
        if (!pendingConfirmation) return;

        const { context, tools, lastUserMessage } = pendingConfirmation;
        dispatch({ type: 'CANCEL_CONFIRMATION' }); // Close modal and set phase

        if (context === 'playbook') {
            await handlePlaybookConfirm(tools);
        } else if (lastUserMessage) {
            await handleAgentTurn(lastUserMessage, tools);
        }
    };

    const handlePlaybookConfirm = async (confirmedTools: string[]) => {
        if (!currentRunId) return;

        try {
            const response = await fetch(`${API_BASE_URL}/api/deep/confirm`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    runId: currentRunId,
                    sessionId,
                    tools: confirmedTools,
                    confirmed: true,
                }),
            });

            if (!response.ok) {
                throw new Error('Confirmation failed');
            }

            // Immediately refresh to show synchronous deep tool results
            const updatedRun = await getRun(currentRunId);
            dispatch({
                type: 'FINISH_PLAYBOOK', result: {
                    runId: updatedRun.id,
                    messages: updatedRun.messages ?? [],
                    evidence: updatedRun.evidence ?? [],
                    summary: updatedRun.summary ?? { whatChecked: [], whatFound: [], nextSteps: [] },
                }
            });

            // Start polling for async deep test results
            await pollRunUntilComplete(currentRunId);
        } catch (err) {
            dispatch({ type: 'SET_ERROR', error: err instanceof Error ? err.message : 'Failed to confirm deep tests' });
        }
    };

    const handleCancelConfirm = () => {
        dispatch({
            type: 'ADD_TO_HISTORY',
            msg: {
                role: 'assistant',
                content: 'Okay — I won\'t run deep tests.',
                timestamp: new Date().toISOString()
            }
        });
        dispatch({ type: 'CANCEL_CONFIRMATION' });
    };

    const pollRunUntilComplete = async (runId: string) => {
        const maxPolls = 60; // 5 minutes at 5-second intervals
        let attempts = 0;

        const interval = setInterval(async () => {
            attempts++;

            if (attempts > maxPolls) {
                clearInterval(interval);
                dispatch({ type: 'SET_ERROR', error: 'Deep test timed out after 5 minutes' });
                return;
            }

            try {
                const run = await getRun(runId);

                // Check if all async jobs completed or timed out
                const allDone =
                    !run.asyncJobs ||
                    Object.values(run.asyncJobs).every(
                        (job: any) =>
                            job.status === 'completed' ||
                            job.status === 'timed_out' ||
                            job.status === 'failed'
                    );

                if (allDone) {
                    clearInterval(interval);
                    dispatch({
                        type: 'FINISH_PLAYBOOK', result: {
                            runId: run.id,
                            messages: [],
                            evidence: run.evidence,
                            summary: run.summary,
                        }
                    });
                } else {
                    // Update streaming evidence with any new results
                    run.evidence.forEach((e: any) => {
                        if (!streamingEvidence.find((se: any) => se.id === e.id)) {
                            dispatch({ type: 'ADD_STREAMING_EVIDENCE', evidence: e });
                        }
                    });
                }
            } catch (err) {
                clearInterval(interval);
                dispatch({ type: 'SET_ERROR', error: 'Failed to poll deep test status' });
            }
        }, 5000); // Poll every 5 seconds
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
            <header className="header">
                <h1>🛰️ TracePilot</h1>
                <p>Network Troubleshooting Agent</p>
            </header>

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

                                {/* Evidence tabs */}
                                {result.evidence.map((card, idx) => (
                                    <button
                                        key={card.id}
                                        className={`unified-tab unified-tab-${card.type} ${leftTab === `evidence-${idx}` ? 'active' : ''
                                            }`}
                                        onClick={() => dispatch({ type: 'SET_LEFT_TAB', tab: `evidence-${idx}` })}
                                    >

                                        <span className="tab-type">{card.type.toUpperCase()}</span>
                                        <span className={`tab-badge confidence-${card.confidence}`}>
                                            {card.confidence}
                                        </span>
                                    </button>
                                ))}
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
                                            <button onClick={() => dispatch({ type: 'RESET' })} className="reset-btn">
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


                                {/* Evidence card content */}
                                {result.evidence.map((card, idx) => {
                                    if (leftTab !== `evidence-${idx}`) return null;

                                    return (
                                        <div key={card.id} className={`evidence-card-content evidence-${card.type}`}>
                                            <h3>{card.title}</h3>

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
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Unified Conversation Thread & Composer */}
            <div className="conversation-container">
                <div className="chat-transcript">
                    {conversationHistory.length === 0 && phase === 'idle' && (
                        <div className="empty-message">Enter a target above to start diagnostics.</div>
                    )}

                    {conversationHistory.map((msg, idx) => (
                        <div key={idx} className={`message-bubble ${msg.role}`}>
                            <div className="message-header">
                                {msg.role === 'assistant' ? 'TracePilot' : 'You'} • {new Date(msg.timestamp).toLocaleTimeString()}
                            </div>
                            <div className="message-content">{msg.content}</div>
                        </div>
                    ))}

                    {/* Show draft assistant message while streaming */}
                    {draftAssistant && (
                        <div className="message-bubble assistant draft">
                            <div className="message-header">TracePilot • Streaming...</div>
                            <div className="message-content">{draftAssistant}</div>
                        </div>
                    )}

                    {/* Inline Confirmation Card (replaces modal) */}
                    {pendingConfirmation && (
                        <div className="message-bubble assistant confirmation-card">
                            <div className="message-header">TracePilot • Confirmation Required</div>
                            <div className="message-content">
                                <h4>🔍 Deep Test Confirmation Required</h4>
                                <p><strong>Reason:</strong> {pendingConfirmation.reason}</p>
                                <div className="confirmation-tools">
                                    <strong>Tools to run:</strong>
                                    <ul>
                                        {pendingConfirmation.tools.map((tool, idx) => (
                                            <li key={idx}>{tool}</li>
                                        ))}
                                    </ul>
                                </div>
                                {pendingConfirmation.estimatedCost && (
                                    <p className="confirmation-cost">
                                        <strong>Estimated cost:</strong> {pendingConfirmation.estimatedCost}
                                    </p>
                                )}
                                <div className="confirmation-buttons">
                                    <button
                                        className="confirm-btn"
                                        onClick={handleConfirm}
                                    >
                                        ✅ Confirm & Run
                                    </button>
                                    <button
                                        className="cancel-btn"
                                        onClick={handleCancelConfirm}
                                    >
                                        ❌ Cancel
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    <div ref={conversationEndRef} />
                </div>

                {/* Single Unified Composer */}
                <form
                    onSubmit={(e) => { e.preventDefault(); onSendMessage(); }}
                    className={`composer-container ${phase === 'running_playbook' || phase === 'running_agent' || phase === 'awaiting_confirmation' ? 'disabled' : ''}`}
                >
                    <input
                        ref={inputRef}
                        type="text"
                        value={composerText}
                        onChange={(e) => dispatch({ type: 'SET_COMPOSER_TEXT', text: e.target.value })}
                        placeholder={
                            phase === 'awaiting_confirmation'
                                ? "Confirm or cancel the deep test request above…"
                                : phase === 'idle'
                                    ? "Enter a domain, IP, or URL..."
                                    : "Ask a follow-up or request deeper checks..."
                        }
                        className="composer-input"
                        disabled={phase === 'running_playbook' || phase === 'running_agent' || phase === 'awaiting_confirmation'}
                    />
                    <button
                        type="submit"
                        className="composer-submit"
                        disabled={phase === 'running_playbook' || phase === 'running_agent' || phase === 'awaiting_confirmation' || !composerText.trim()}
                    >
                        {phase.startsWith('running') ? 'Processing...' : 'Send'}
                    </button>
                </form>
            </div>


            <footer className="footer">
                <p>
                    <strong>Attribution:</strong> Cloudflare Radar data used under CC BY-NC 4.0 license.
                </p>
                <p>TracePilot is a demo/non-commercial project.</p>
            </footer>

        </div>
    );
}
