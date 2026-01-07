import type { Env } from '../env.js';
import { Logger } from '../middleware/logging.js';
import { AgentPlanSchema, type AgentPlan, type ToolDefinition } from '@tracepilot/shared';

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
    env: Env;
    logger: Logger;
}): Promise<AgentPlan> {
    const { messages, toolCatalog, env, logger } = params;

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

    // Combine system prompt with first user message for Gemini
    let systemInstruction = systemPrompt;

    for (const msg of messages) {
        if (msg.role === 'system') {
            continue; // Skip - already in systemInstruction
        }
        geminiMessages.push({
            role: msg.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: msg.content }],
        });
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

**Important rules:**
- NEVER request URLs directly - only use approved tool names
- Deep tools require user confirmation - use sparingly and explain why
- Reference existing evidence when possible
- Keep responses concise and actionable
- Do NOT output meta messages like "Gathered X pieces of evidence" or "Running tool Y"
- Tool execution is handled by the system - only request tools in JSON format
- Output ONLY valid JSON, no extra text`;
}

/**
 * Parse LLM output and validate against AgentPlanSchema
 */
function parseAgentPlan(rawOutput: string, logger: Logger): AgentPlan {
    // Extract JSON from markdown code blocks if present
    let jsonStr = rawOutput.trim();
    const codeBlockMatch = jsonStr.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (codeBlockMatch) {
        jsonStr = codeBlockMatch[1].trim();
    }

    try {
        const parsed = JSON.parse(jsonStr);
        // Validate with Zod schema
        const validated = AgentPlanSchema.parse(parsed);
        return validated;
    } catch (error) {
        logger.error('Failed to parse Gemini output', {
            error: String(error),
            rawOutput: rawOutput.substring(0, 500), // Log first 500 chars
        });
        throw new Error(`Gemini output validation failed: ${error}`);
    }
}
