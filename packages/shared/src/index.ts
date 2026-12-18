/**
 * TracePilot Shared Package
 * Types, schemas, and utilities shared between frontend and Worker
 */

// Config
export { CONFIG } from './config.js';
export type { AtlasRegionPreset } from './config.js';

// Evidence schemas
export {
    EvidenceTypeSchema,
    ConfidenceLevelSchema,
    SourceProvenanceSchema,
    EvidenceCardSchema,
    DNSRecordSchema,
    DNSPayloadSchema,
    IdentityPayloadSchema,
    HTTPPayloadSchema,
    TLSPayloadSchema,
    RoutingPayloadSchema,
} from './schemas/evidence.js';
export type {
    EvidenceType,
    ConfidenceLevel,
    SourceProvenance,
    EvidenceCard,
    DNSPayload,
    IdentityPayload,
    HTTPPayload,
    TLSPayload,
    RoutingPayload,
} from './schemas/evidence.js';

// Tool schemas
export { ToolInputSchema, ToolOutputSchema, ToolCallSchema, ToolDefinitionSchema } from './schemas/tool.js';
export type { ToolInput, ToolOutput, ToolCall, ToolDefinition } from './schemas/tool.js';

// API schemas
export { ChatRequestSchema, ChatEventSchema, RunSchema, ConfirmationRequestSchema, AgentPlanSchema } from './schemas/api.js';
export type { ChatRequest, ChatEvent, Run, ConfirmationRequest, AgentPlan } from './schemas/api.js';

// Normalizers
export { normalizeDNSResponses } from './normalizers/dns.js';
export { mergeIdentityData } from './normalizers/identity.js';

// Utilities
export { parseTarget, targetURL } from './target.js';
export { DIAGNOSTICS,CAPTURE_UI } from './config.js';
export * from './observations.js';
export * from './schemas/capture.js';
export {AiFailureSchema, HealthSchema, type AiFailure, type WorkerHealth} from './schemas/api.js';

export type {ChatResponse} from './schemas/api.js';
export type {ToolMeta} from './schemas/tool.js';
export * from './diagnosis.js';
