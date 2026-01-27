import type { Env } from '../env.js';
import { Logger } from '../middleware/logging.js';
import { type AgentPlan, type ToolDefinition } from '@tracepilot/shared';
import { parseAgentPlan } from './parse.js';

/**
 * Provider-agnostic LLM client for agent planning
 * 
 * Uses Google Gemini API to generate agent plans based on:
 * - Conversation history
 * - Available tool catalog (from ToolRegistry)
 * - System prompt with strict output schema
 */

interface LLMMessage {
    role: 'user' | 'model';  // Gemini uses 'model' instead of 'assistant'
    parts: Array<{ text: string }>;
}

/**
 * Call LLM to generate an agent plan
 * 
 * @throws Error if GEMINI_API_KEY not configured
 */
export async function callLLM(params: {
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    toolCatalog: ToolDefinition[];
    evidence?: any[];
    env: Env;
    logger: Logger;
}): Promise<AgentPlan> {
    const { messages, toolCatalog, evidence, env, logger } = params;

    // Validate required environment variable
    if (!env.GEMINI_API_KEY) {
        throw new Error('Agent mode requires GEMINI_API_KEY configuration. Get your key from https://makersuite.google.com/app/apikey');
    }

    // Get model from env or use default
    const model = env.GEMINI_MODEL || 'gemini-3-flash-preview';

    // Build system prompt with tool catalog and output schema
    const systemPrompt = buildSystemPrompt(toolCatalog);

    // Convert messages to Gemini format
    const geminiMessages: LLMMessage[] = [];

    // Combine system prompt with any system messages from input
    let systemInstruction = systemPrompt;

    for (const msg of messages) {
        if (msg.role === 'system') {
            // Concatenate all system messages
            systemInstruction += '\n\n' + msg.content;
            continue;
        }
        geminiMessages.push({
            role: msg.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: msg.content }],
        });
    }

    // Add raw evidence context to the last user message to ensure the agent "sees" the data
    if (evidence && evidence.length > 0 && geminiMessages.length > 0) {
        const lastMsg = geminiMessages[geminiMessages.length - 1];
        if (lastMsg.role === 'user') {
            lastMsg.parts[0].text += `\n\n[CONTEXT] Current evidence available for analysis:\n${JSON.stringify(evidence, null, 2)}`;
        } else {
            // If last msg was model, append a new user msg with context (Gemini requires user/model swap)
            geminiMessages.push({
                role: 'user',
                parts: [{ text: `[CONTEXT] Current evidence available for analysis:\n${JSON.stringify(evidence, null, 2)}` }]
            });
        }
    }

    logger.info('Calling Gemini for agent plan', {
        model,
        messageCount: geminiMessages.length,
        toolCount: toolCatalog.length,
    });

    try {
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    systemInstruction: {
                        parts: [{ text: systemInstruction }],
                    },
                    contents: geminiMessages,
                    generationConfig: {
                        temperature: 0.7,
                        maxOutputTokens: 1500,
                        responseMimeType: 'application/json',
                    },
                }),
                // @ts-ignore - Cloudflare Workers specific option
                cf: {
                    // Force request to originate from Asia-Pacific region
                    // This ensures Gemini API sees request from supported region
                    resolveOverride: 'generativelanguage.googleapis.com',
                },
            }
        );

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`Gemini API error: ${response.status} ${errorText}`);
        }

        const data = await response.json() as any;
        const assistantMessage = data.candidates?.[0]?.content?.parts?.[0]?.text;

        if (!assistantMessage) {
            throw new Error('Gemini returned empty response');
        }

        // Parse and validate output schema
        const plan = parseAgentPlan(assistantMessage, logger);

        logger.info('Gemini plan generated', { action: plan.action });

        return plan;
    } catch (error) {
        logger.error('Gemini call failed', { error: String(error) });
        throw error;
    }
}

/**
 * Call LLM to synthesize tool results into a natural language answer
 */
export async function callLLMSynthesis(params: {
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    evidence: any[];
    env: Env;
    logger: Logger;
}): Promise<string> {
    const { messages, evidence, env, logger } = params;

    if (!env.GEMINI_API_KEY) {
        throw new Error('Synthesis requires GEMINI_API_KEY');
    }

    const model = env.GEMINI_MODEL || 'gemini-3-flash-preview';
    const systemInstruction = buildSynthesisPrompt();

    // Convert history to Gemini format
    const contents: LLMMessage[] = messages.map((msg) => ({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
    }));

    // Add evidence as a context message from the "user" (system-like)
    contents.push({
        role: 'user',
        parts: [
            {
                text: `SYSTEM NOTE: The following evidence has been gathered. Use it to answer the user's question. Output ONLY a JSON object with "action": "assistant_response" and "content".\n\nEVIDENCE:\n${JSON.stringify(evidence, null, 2)}`,
            },
        ],
    });

    try {
        const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env.GEMINI_API_KEY}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    systemInstruction: { parts: [{ text: systemInstruction }] },
                    contents,
                    generationConfig: {
                        temperature: 0.3, // Lower temperature for factual synthesis
                        maxOutputTokens: 1000,
                        responseMimeType: 'application/json',
                    },
                }),
                // @ts-ignore
                cf: { resolveOverride: 'generativelanguage.googleapis.com' },
            }
        );

        if (!response.ok) {
            throw new Error(`Gemini synthesis error: ${response.status}`);
        }

        const data = await response.json() as any;
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;

        if (!text) throw new Error('Empty synthesis response');

        const plan = JSON.parse(text) as AgentPlan;
        if (plan.action === 'assistant_response') {
            return plan.content;
        }

        return 'I have analyzed the evidence but could not formulate a clear response.';
    } catch (error) {
        logger.error('Synthesis failed', { error: String(error) });
        return 'I encountered an error while analyzing the diagnostic results.';
    }
}

/**
 * Build system prompt with tool catalog and output schema instructions
 */
function buildSystemPrompt(toolCatalog: ToolDefinition[]): string {
    const toolDescriptions = toolCatalog
        .map((t) => {
            const parts = [
                `- **${t.name}**: ${t.description}`,
                `  - Category: ${t.category}`,
            ];
            if (t.requiresSecret) {
                parts.push(`  - Requires: ${t.requiresSecret}`);
            }
            if (t.estimatedDuration) {
                parts.push(`  - Duration: ~${Math.round(t.estimatedDuration / 1000)}s`);
            }
            return parts.join('\n');
        })
        .join('\n\n');

    return `You are TracePilot, an expert network troubleshooting assistant.

**Your role:**
- Help users diagnose network connectivity issues
- Analyze evidence from diagnostic tools
- Suggest next steps based on findings
- Only request tools that are relevant to the user's question

**Available diagnostic tools:**
${toolDescriptions}

**Tool categories:**
- **default**: Run automatically in playbook mode, low cost
- **deep**: Require user confirmation, may take minutes or require API keys

**Output format:**
You MUST respond with valid JSON in ONE of these formats:

1. **Natural language response:**
\`\`\`json
{
  "action": "assistant_response",
  "content": "Your natural language explanation here"
}
\`\`\`

2. **Tool requests (to gather more evidence):**
\`\`\`json
{
  "action": "tool_requests",
  "tools": [
    {
      "toolName": "identity",
      "input": { "target": "1.1.1.1" },
      "reasoning": "Check IP ownership to understand who operates this address"
    }
  ]
}
\`\`\`

3. **Clarification needed:**
\`\`\`json
{
  "action": "needs_clarification",
  "question": "What specific error are you seeing?"
}
\`\`\`

4. **Trigger app actions (UI changes/actions):**
\`\`\`json
{
  "action": "app_actions",
  "actions": [
    { "type": "download_report", "params": {} },
    { "type": "new_diagnostic", "params": {} }
  ]
}
\`\`\`


**Important rules:**
- ALWAYS check the conversation history and existing EVIDENCE before responding.
- If the user asks "what's the issue" or similar, use the provided EVIDENCE to give a synthesized answer.
- NEVER request URLs directly - only use approved tool names
- Deep tools require user confirmation - use sparingly and explain why
- Reference specific findings (e.g., "DNS failed", "HTTP 403") when possible
- Keep responses concise and actionable
- Do NOT output meta messages like "Gathered X pieces of evidence" or "Running tool Y"
- Tool execution is handled by the system - only request tools in JSON format
- Output ONLY valid JSON, no extra text`;
}

/**
 * Build a system prompt for the synthesis pass
 */
function buildSynthesisPrompt(): string {
    return `You are TracePilot, an expert network troubleshooting assistant.
Your task is to synthesize diagnostic evidence into a clear, helpful, and natural language response for the user.

**Rules:**
- Use the provided EVIDENCE to answer the user's question accurately.
- Be technical but accessible.
- Explain WHAT you found and WHY it matters.
- Suggest discrete next steps.
- Do NOT request more tools.
- Output ONLY valid JSON in this exact format:
{
  "action": "assistant_response",
  "content": "Your natural language answer here"
}`;
}
