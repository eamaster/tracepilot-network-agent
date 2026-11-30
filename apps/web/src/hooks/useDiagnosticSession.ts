import { useReducer, useState, useRef, useEffect } from 'react';
import { getRun, getTools, getReport, API_BASE_URL, type ToolMeta } from '../lib/api';
import { sendChatMessageStreaming, sendAgentMessageStreaming } from '../lib/sse-client';
import { parseTarget, type LocalCaptureSummary } from '@tracepilot/shared';
import { reducer, initialState, UI_STATE_KEY, type ChatConfirmation } from './sessionState';
export function useDiagnosticSession() {
    const [capture, setCapture] = useState<LocalCaptureSummary>();
    const [hydrated, setHydrated] = useState(false);
    const [state, dispatch] = useReducer(reducer, initialState);
    const {
        phase,
        result,
        currentRunId,
        currentTarget,
        replyTo,
        conversationHistory,
        draftAssistant,
        activeDeep,
        pendingAutoConfirm,
        composerText,
        sessionId,
    } = state;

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
        conversationContainerRef.current?.scrollTo({
            top: conversationContainerRef.current.scrollHeight,
            behavior: 'smooth',
        });
        setIsNearBottom(true);
    };

    // v6: Auto-scroll only when user is near bottom and new messages arrive
    useEffect(() => {
        const newLength = conversationHistory.length;
        if (newLength > prevConversationLength.current && isNearBottom) {
            conversationContainerRef.current?.scrollTo({
                top: conversationContainerRef.current.scrollHeight,
                behavior: 'smooth',
            });
        }
        prevConversationLength.current = newLength;
    }, [conversationHistory.length, isNearBottom]);

    // Also scroll on draftAssistant changes if near bottom
    useEffect(() => {
        if (draftAssistant && isNearBottom) {
            conversationContainerRef.current?.scrollTo({
                top: conversationContainerRef.current.scrollHeight,
                behavior: 'smooth',
            });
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
            .catch((err) =>
                setToolsError(err instanceof Error ? err.message : 'Failed to load capabilities'),
            )
            .finally(() => setToolsLoading(false));
    }, []);

    // Persist UI state to localStorage
    useEffect(() => {
        if (!hydrated) return;
        const stateToSave = {
            sessionId,
            currentRunId,
            currentTarget,
            phase: phase === 'awaiting_confirmation' || phase === 'running_deep' ? 'ready' : phase,
            conversationHistory,
        };
        localStorage.setItem(UI_STATE_KEY, JSON.stringify(stateToSave));
    }, [hydrated, sessionId, currentRunId, currentTarget, phase, conversationHistory]);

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
                    history = history.map((item: any) => (item.kind ? item : { kind: 'text', ...item }));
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
                        conversationHistory: history,
                    },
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
                            summary: run.summary || { whatChecked: [], whatFound: [], nextSteps: [] },
                        },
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

        void hydrateState().finally(() => setHydrated(true));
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
        mergedTools.forEach((tool) => {
            optimisticProgress[tool] = 'pending'; // All tools start as pending
        });

        dispatch({
            type: 'UPDATE_CONFIRMATION_STATUS',
            confirmationId: activeDeep.confirmationId,
            status: 'confirmed',
            progress: optimisticProgress,
            toolNotes: {},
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
            mergedTools.forEach((tool) => {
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
                toolNotes,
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

        const completed = Object.keys(progress).filter((t) => progress[t] === 'completed');
        const failed = Object.keys(progress).filter((t) => progress[t] === 'failed');
        const skipped = Object.keys(progress).filter((t) => progress[t] === 'skipped');
        const timedOut = Object.keys(progress).filter((t) => progress[t] === 'timed_out');

        const allTerminal = Object.values(progress).every((status) =>
            ['completed', 'failed', 'skipped', 'timed_out'].includes(status),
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
            const evidenceList = run.evidence.map((e: any) => `- ${e.title || e.type}`).join('\n');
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

        const hasActive = statuses.some((s) => ['pending', 'in_progress', 'queued'].includes(s));
        const hasFailed = statuses.some((s) => ['failed', 'skipped', 'timed_out'].includes(s));
        const allTerminal = statuses.every((s) =>
            ['completed', 'failed', 'skipped', 'timed_out'].includes(s),
        );

        if (hasActive) return 'RUNNING';
        if (allTerminal && !hasFailed) return 'DONE';
        if (hasFailed) return 'FAILED';
        return 'RUNNING'; // Default
    };

    // Card-based confirmation handlers (single source of truth)
    const startDeepDiagnosticsPolling = (
        runId: string,
        confirmedTools: string[],
        confirmationId: string,
        initialProgress: ChatConfirmation['progress'] = {},
    ) => {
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
                console.warn(
                    `Deep polling exceeded ${maxDuration}ms budget. Pausing polling - jobs may still be running on worker.`,
                );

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
                                content:
                                    summary +
                                    '\n\n⏸️ *Polling paused after 5 minutes. Some jobs may still be running on the server. You can resume polling or check back later.*',
                                timestamp: new Date().toISOString(),
                            },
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
                        summary: run.summary,
                    });
                }

                const refTools = activeDeepToolsRef.current;
                const currentTools = refTools && refTools.length > 0 ? refTools : confirmedTools;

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
                        if (!newProgress[tool]) {
                            // Only if not already terminal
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
                currentTools.forEach((tool) => {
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
                    toolNotes: newToolNotes,
                });

                // 4. Check if all tools are terminal
                const allTerminal = currentTools.every((tool) =>
                    isTerminalStatus(newProgress[tool] || 'queued'),
                );

                if (allTerminal) {
                    const confirmItem = { progress: newProgress } as ChatConfirmation;
                    const summary = generateDeepSummary(run, confirmItem);
                    dispatch({
                        type: 'ADD_TO_HISTORY',
                        msg: {
                            role: 'assistant',
                            content: summary,
                            timestamp: new Date().toISOString(),
                        },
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
        if (
            !messageText.trim() ||
            phase === 'running_playbook' ||
            phase === 'running_agent' ||
            phase === 'awaiting_confirmation'
        ) {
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
            /^(check|test|diagnose|scan|analyze)\s/i.test(messageText.trim()) || phase === 'idle';

        if (isDiagnosticIntent && detectedTarget && detectedTarget !== currentTarget) {
            // NEW TARGET DETECTED - start fresh diagnostic
            const newId = `session_${Date.now()}`;
            localStorage.setItem('tracepilot_session_id', newId);
            localStorage.removeItem(UI_STATE_KEY); // Clear stale persisted state

            dispatch({
                type: 'RESET_WITH_SESSION',
                sessionId: newId,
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

    const handlePlaybookStart = async (
        symptom: string,
        overrideSessionId?: string,
        detectedTarget?: string | null,
        replyTo?: typeof state.replyTo,
    ) => {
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
                        type: 'ADD_STREAMING_MSG',
                        msg: {
                            role: 'assistant',
                            content: event.data.text,
                            timestamp: new Date().toISOString(),
                        },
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
                        type: 'FINISH_PLAYBOOK',
                        result: {
                            runId: activeRunId || 'unknown', // Use local var, not closure
                            target: (event.data as any).target || detectedTarget || currentTarget || null,
                            messages: [], // Will be handled by history
                            evidence: accEvidence, // USE LOCAL ACCUMULATOR
                            summary: event.data,
                        },
                    });
                } else if (event.type === 'agent.needs_confirmation') {
                    dispatch({
                        type: 'REQUEST_CONFIRMATION',
                        data: {
                            tools: event.data.tools,
                            estimatedCost: event.data.estimatedCost,
                            reason: event.data.reason,
                            context: 'playbook',
                        },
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
                            timestamp: new Date().toISOString(),
                        },
                    });
                }
            }
        } catch (err) {
            dispatch({
                type: 'SET_ERROR',
                error: err instanceof Error ? err.message : 'Diagnostics failed',
            });
        }
    };

    const handleAgentTurn = async (
        message: string,
        confirmedTools?: string[],
        replyTo?: typeof state.replyTo,
    ) => {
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
                        type: 'ADD_STREAMING_MSG',
                        msg: {
                            role: 'assistant',
                            content: `📡 Running tool: ${event.data.tool} on ${event.data.target}`,
                            timestamp: new Date().toISOString(),
                        },
                    });
                } else if (event.type === 'tool.result') {
                    dispatch({ type: 'ADD_STREAMING_EVIDENCE', evidence: event.data.evidence });
                } else if (event.type === 'app.action') {
                    handleAppAction(event.data);
                } else if (event.type === 'agent.needs_confirmation') {
                    dispatch({
                        type: 'REQUEST_CONFIRMATION',
                        data: {
                            tools: event.data.tools,
                            estimatedCost: event.data.estimatedCost,
                            reason: event.data.reason,
                            context: 'agent',
                            lastUserMessage: message,
                        },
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
                    type: 'ADD_TO_HISTORY',
                    msg: {
                        role: 'assistant',
                        content: assistantResponse,
                        timestamp: new Date().toISOString(),
                    },
                });
            }
            dispatch({ type: 'FINISH_AGENT' });
            dispatch({ type: 'SET_LEFT_TAB', tab: 'summary' });
        } catch (err) {
            dispatch({
                type: 'SET_ERROR',
                error: err instanceof Error ? err.message : 'Agent request failed',
            });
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
            dispatch({
                type: 'SET_ERROR',
                error: err instanceof Error ? err.message : 'Failed to download report',
            });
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
        tools.forEach((tool) => {
            optimisticProgress[tool] = 'pending';
        });

        dispatch({
            type: 'UPDATE_CONFIRMATION_STATUS',
            confirmationId,
            status: 'confirmed',
            progress: optimisticProgress,
            toolNotes: {},
        });

        // Transition to running_deep BEFORE API call
        dispatch({
            type: 'START_DEEP_DIAGNOSTICS',
            activeDeep: {
                runId: currentRunId,
                tools,
                confirmationId,
                approved: true,
            },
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
            tools.forEach((tool) => {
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
                toolNotes,
            });
        } catch (err) {
            stopDeepPolling();
            dispatch({ type: 'FINISH_DEEP_DIAGNOSTICS' });
            dispatch({
                type: 'SET_ERROR',
                error: err instanceof Error ? err.message : 'Failed to confirm deep tests',
            });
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

            const tools = await getTools();
            // Filter to deep tools only
            const deepTools = tools.filter((t: any) => t.category === 'deep');

            if (deepTools.length === 0) {
                dispatch({ type: 'SET_ERROR', error: 'No deep diagnostic tools available' });
                setDeepToolsLoading(false);
                return;
            }

            // Show confirmation modal with deep tools (playbook context)
            dispatch({
                type: 'REQUEST_CONFIRMATION',
                data: {
                    tools: deepTools.map((t: any) => t.name),
                    reason: 'Run additional deep diagnostics to gather more evidence about the network issue.',
                    context: 'playbook',
                },
            });
        } catch (err) {
            dispatch({
                type: 'SET_ERROR',
                error: err instanceof Error ? err.message : 'Failed to load deep tools',
            });
        } finally {
            setDeepToolsLoading(false);
        }
    };

    function newRun() {
        if (phase.startsWith('running')) return;
        stopDeepPolling();
        const id = crypto.randomUUID();
        localStorage.setItem('tracepilot_session_id', id);
        dispatch({ type: 'RESET_WITH_SESSION', sessionId: id });
        setCapture(undefined);
    }
    async function diagnose(target: string) {
        if (!target.trim() || state.phase.startsWith('running') || state.phase === 'awaiting_confirmation')
            return;
        const id = crypto.randomUUID();
        localStorage.setItem('tracepilot_session_id', id);
        dispatch({ type: 'RESET_WITH_SESSION', sessionId: id });
        await handlePlaybookStart(target, id, parseTarget(target));
    }
    return {
        diagnose,
        state,
        dispatch,
        capture,
        setCapture,
        inputRef,
        tools,
        toolsLoading,
        toolsError,
        handleExampleClick,
        formatDuration,
        newRun,
        onSendMessage,
        handleDownloadReport,
        handleDeepDiagnostics,
        deepToolsLoading,
        conversationContainerRef,
        conversationEndRef,
        handleScroll,
        isNearBottom,
        jumpToLatest,
        getDerivedStatus,
        confirmingId,
        handleConfirmFromCard,
        handleCancelFromCard,
    };
}
export type DiagnosticSession = ReturnType<typeof useDiagnosticSession>;
