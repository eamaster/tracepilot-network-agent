import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { diagnoseEvidence, parseTarget, type LocalCaptureSummary, type ToolMeta } from '@tracepilot/shared';
import { getReport, getRun, getTools } from '../lib/api';
import { streamChat } from '../lib/sse-client';
import { runDeep } from '../lib/deep';
import { useOnline } from './useNetwork';
import { initialState, reducer, type Message } from './sessionState';

const resumeKey = 'tracepilot:tab';
type Resume = { runId: string; sessionId: string; messages: Message[] };
function restore(): Resume | undefined {
    try {
        const data = JSON.parse(sessionStorage.getItem(resumeKey) ?? 'null');
        if (data?.runId && data.sessionId && Array.isArray(data.messages)) return data;
    } catch {
        /* Private browsing can disable tab storage. */
    }
}
function remember(data?: Resume) {
    try {
        if (data) sessionStorage.setItem(resumeKey, JSON.stringify(data));
        else sessionStorage.removeItem(resumeKey);
    } catch {
        /* Live diagnostics still work without storage. */
    }
}

export function useDiagnosticSession() {
    const online = useOnline();
    const [state, dispatch] = useReducer(reducer, initialState);
    const [resume, setResume] = useState(restore);
    const [tools, setTools] = useState<ToolMeta[]>();
    const [input, setInput] = useState('');
    const [capture, setCapture] = useState<LocalCaptureSummary>();
    const [tab, setTab] = useState('summary');
    const [view, setView] = useState<'results' | 'chat'>('results');
    const [retry, setRetry] = useState(0);
    const controller = useRef<AbortController>();
    const targetRef = useRef<HTMLInputElement>(null);
    const { runId, sessionId, phase, messages } = state;
    const busy = phase !== 'idle' && phase !== 'ready';
    const diagnosis = useMemo(() => diagnoseEvidence(state.evidence), [state.evidence]);
    const deepTools = tools?.filter((t) => t.category === 'deep') ?? [];

    useEffect(() => {
        if (!online) return;
        const task = new AbortController();
        getTools(task.signal)
            .then(setTools)
            .catch(() => {
                if (!task.signal.aborted) setTools([]);
            });
        return () => task.abort();
    }, [online, retry]);

    useEffect(() => {
        if (!resume || !online) return;
        const task = new AbortController();
        getRun(resume.runId, task.signal)
            .then((run) => {
                if (task.signal.aborted) return;
                dispatch({ type: 'SNAPSHOT', run, restored: resume });
                setInput(run.target ?? run.symptom);
                setResume(undefined);
            })
            .catch(() => {
                if (!task.signal.aborted)
                    dispatch({
                        type: 'SET_ERROR',
                        error: 'Could not restore the last run. It may have expired. Retry or start a new check.',
                    });
            });
        return () => task.abort();
    }, [online, resume, retry]);

    useEffect(() => {
        if (runId && phase === 'ready') remember({ runId, sessionId, messages });
    }, [runId, sessionId, phase, messages]);
    useEffect(() => () => controller.current?.abort(), []);
    useEffect(() => {
        if (!online) controller.current?.abort();
    }, [online]);

    function error(reason: unknown) {
        dispatch({
            type: 'SET_ERROR',
            error: reason instanceof Error ? reason.message : 'Request interrupted. Please retry.',
        });
    }
    function clear() {
        setResume(undefined);
        remember();
        setView('results');
        setTab('summary');
    }
    function newRun() {
        controller.current?.abort();
        controller.current = undefined;
        clear();
        setInput('');
        setCapture(undefined);
        dispatch({ type: 'RESET' });
        targetRef.current?.focus();
    }
    function start() {
        const task = new AbortController();
        controller.current = task;
        return task;
    }
    async function diagnose() {
        if (busy || !online || state.confirmation) return;
        const target = parseTarget(input);
        if (!target)
            return error(
                Error('Enter a public domain, IPv4 address or full HTTP(S) URL without credentials.'),
            );
        clear();
        const id = crypto.randomUUID(),
            task = start();
        dispatch({ type: 'BEGIN', target, sessionId: id });
        let started = false;
        try {
            for await (const event of streamChat(
                { mode: 'playbook', symptom: input.trim(), sessionId: id, localCapture: capture },
                task.signal,
            )) {
                if (task.signal.aborted) throw Error('Connection interrupted. Please retry.');
                switch (event.type) {
                    case 'run.started':
                        started = true;
                        dispatch({ type: 'RUN_ID', id: event.data.runId });
                        break;
                    case 'tool.result':
                        dispatch({ type: 'CARD', card: event.data.evidence });
                        break;
                    case 'assistant.delta':
                        dispatch({ type: 'LOG', line: event.data.text });
                        break;
                    case 'agent.summary':
                        if (!started) throw Error('Missing run identifier. Please retry.');
                        setCapture(undefined);
                        dispatch({ type: 'DONE' });
                        return;
                }
            }
            throw Error('The response ended before the diagnostic finished. Please retry.');
        } catch (reason) {
            if (controller.current === task) error(reason);
        }
    }

    function requestDeep() {
        if (!deepTools.length) {
            setRetry((n) => n + 1);
            return error(Error('Reloading available checks. Try again in a moment.'));
        }
        dispatch({
            type: 'CONFIRM',
            confirmation: {
                tools: deepTools.map((t) => t.name),
                reason: 'Select checks for this target. External providers may receive its hostname or IP and use your configured quota.',
            },
        });
    }
    const download = () => runId && getReport(runId).catch(error);
    async function ask(text: string, quote?: string) {
        const question = text.trim();
        if (!runId || !online || !question || busy || state.confirmation) return;
        const message = quote ? 'Regarding “' + quote + '”\n' + question : question;
        const task = start();
        dispatch({ type: 'ASK', message: { role: 'user', content: question, quote } });
        try {
            let answer = '',
                acted = false;
            for await (const event of streamChat({ mode: 'agent', sessionId, runId, message }, task.signal)) {
                if (task.signal.aborted) throw Error('Connection interrupted. Please retry.');
                switch (event.type) {
                    case 'assistant.delta':
                        answer += event.data.text;
                        dispatch({ type: 'DELTA', text: event.data.text });
                        break;
                    case 'tool.result':
                        dispatch({ type: 'CARD', card: event.data.evidence });
                        break;
                    case 'agent.needs_confirmation':
                        dispatch({ type: 'CONFIRM', confirmation: event.data });
                        acted = true;
                        break;
                    case 'app.action':
                        if (event.data.type === 'new_diagnostic') return newRun();
                        if (event.data.type === 'download_report') void download();
                        if (event.data.type === 'run_deep_diagnostics') requestDeep();
                        acted = true;
                }
            }
            if (answer) dispatch({ type: 'ANSWER', text: answer });
            else if (!acted) throw Error('The assistant returned no answer. Please try again.');
            dispatch({ type: 'DONE' });
        } catch (reason) {
            if (controller.current === task) error(reason);
        }
    }
    async function confirm(selected: string[]) {
        if (
            !runId ||
            busy ||
            !online ||
            !selected.length ||
            !selected.every((t) => state.confirmation?.tools.includes(t))
        )
            return;
        const task = start();
        const progress = Object.fromEntries(selected.map((t) => [t, 'pending']));
        dispatch({ type: 'PROGRESS', progress, notes: {} });
        setTab('log');
        setView('results');
        try {
            await runDeep(runId, sessionId, selected, task.signal, (run, progress, notes) => {
                if (!task.signal.aborted) {
                    dispatch({ type: 'SNAPSHOT', run });
                    dispatch({ type: 'PROGRESS', progress, notes });
                }
            });
            if (controller.current === task) dispatch({ type: 'DONE' });
        } catch (reason) {
            if (controller.current !== task) return;
            dispatch({
                type: 'PROGRESS',
                progress: Object.fromEntries(selected.map((t) => [t, 'unknown'])),
                notes: {},
            });
            error(reason);
        }
    }
    return {
        state,
        online,
        tools,
        input,
        setInput,
        targetRef,
        capture,
        setCapture,
        busy,
        diagnose,
        diagnosis,
        newRun,
        ask,
        tab,
        setTab,
        view,
        setView,
        requestDeep,
        confirm,
        cancel: () => dispatch({ type: 'CONFIRM' }),
        download,
        resume,
        retry: () => setRetry((n) => n + 1),
    };
}
export type DiagnosticSession = ReturnType<typeof useDiagnosticSession>;
