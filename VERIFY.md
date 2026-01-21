# Verification Guide

This document describes how to run automated verification tests for the TracePilot network agent.

## Single Command Verification

Run all tests and type checks across the entire workspace:

```bash
npm run verify
```

This command will:
1. Run all unit tests in worker and web packages
2. Run integration tests for deep confirm and agent parsing
3. Run TypeScript type checking across all packages

## What Gets Tested

### Unit Tests

**Agent Parsing** (`apps/worker/src/llm/__tests__/parse.test.ts`):
- ✅ Parse object plan
- ✅ Parse fenced codeblock plan
- ✅ Unwrap array-of-one plan
- ✅ Reject empty arrays
- ✅ Reject multi-element arrays
- ✅ Reject non-JSON text

### Integration Tests

**Deep Confirm Flow** (`apps/worker/src/__tests__/integration.test.ts`):
- ✅ Create run with target via `/api/chat`
- ✅ Confirm deep tools with satisfiable inputs
- ✅ Partial execution when some tools can't be satisfied
- ✅ Return 404 for missing runId
- ✅ Return structured error details for validation failures

### Guardrails

**No Hardcoding** (automated grep checks):
- ✅ No `toolName ===` in deep confirm/polling modules
- ✅ No hardcoded tool arrays in those modules
- ✅ UI uses `/api/tools` for dynamic tool discovery

## Running Individual Test Suites

### Worker Tests Only
```bash
npm run test --workspace=apps/worker
```

### Watch Mode (for development)
```bash
npm run test:watch --workspace=apps/worker
```

### Type Check Only
```bash
npm run typecheck
```

## Expected Output

All tests should pass with output similar to:

```
✓ apps/worker/src/llm/__tests__/parse.test.ts (8 tests)
✓ apps/worker/src/__tests__/integration.test.ts (5 tests)

Test Files  2 passed (2)
     Tests  13 passed (13)
```

## Troubleshooting

If tests fail:

1. **Check dev servers are stopped** - Integration tests may conflict with running dev servers
2. **Check environment variables** - Some tests may require `.dev.vars` configuration
3. **Review error messages** - Tests include detailed error messages for debugging

## CI/CD Integration

Add to your CI pipeline:

```yaml
- name: Verify
  run: npm run verify
```

This ensures all changes are tested before deployment.
