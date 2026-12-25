import { Tool } from '@anthropic-ai/sdk/resources/messages';

/**
 * Identity the engine knows about. Hosts extend this with whatever their tools
 * need (db client, locale, role) via the generic Ctx parameter; the engine treats
 * those extra fields as opaque and just forwards ctx to tools/resolvers.
 */
interface HubAIContext {
    userId: string;
    orgId?: string;
}
interface HubLink {
    href: string;
    label: string;
}
/** A tool: an Anthropic definition plus a host-supplied executor. */
interface HubTool<Ctx extends HubAIContext = HubAIContext, I = Record<string, unknown>> {
    definition: Tool;
    /** Returns a plain string (kept simple so non-AI callers can reuse executors). */
    execute: (input: I, ctx: Ctx) => Promise<string>;
    /** Write-action: emit a `{refresh:true}` event after the loop if this ran. */
    refreshOnSuccess?: boolean;
    /**
     * Surface the result as a clickable `{link}` event. `true` = parse the result
     * as JSON and emit when it carries `{href}`. A function returns a link or null.
     */
    emitLink?: boolean | ((result: string) => HubLink | null);
    /** Replace the streamed `tool_status.summary` (e.g. to strip PII). */
    redactSummary?: (result: string) => string;
}
/** Host does its own auth and returns identity. `null` -> 401. */
type ContextResolver<Ctx extends HubAIContext = HubAIContext> = (req: Request) => Promise<Ctx | null>;
/** Resolve the Anthropic key for this request. `undefined` -> 400. */
type ApiKeyResolver<Ctx extends HubAIContext = HubAIContext> = (ctx: Ctx) => Promise<string | undefined>;
interface RateLimitResult {
    allowed: boolean;
    retryAfterMs?: number;
    message?: string;
}
interface RateLimiter<Ctx extends HubAIContext = HubAIContext> {
    check: (ctx: Ctx) => Promise<RateLimitResult>;
    record: (ctx: Ctx) => Promise<void>;
}
/** Overridable HTTP error/status messages (host supplies localized copy). */
interface HubAIMessages {
    unauthorized?: string;
    missingKey?: string;
    rateLimited?: string;
    emptyMessages?: string;
    maxLoops?: string;
    serverError?: string;
}
interface ChatMessage {
    role: "user" | "assistant";
    content: string;
}
/** How the request ended. */
type HubAIUsageOutcome = "completed" | "max_loops" | "aborted" | "error";
/**
 * Token usage of one chat request, summed over every finished model turn.
 * Numbers and the model name only: never message text or tool results.
 */
interface HubAIUsage {
    /** Uncached input tokens. */
    inputTokens: number;
    outputTokens: number;
    /** Input tokens written to the prompt cache. */
    cacheCreationInputTokens: number;
    /** Input tokens read from the prompt cache. */
    cacheReadInputTokens: number;
    /** Model reported by the API; the configured model if no turn finished. */
    model: string;
    /** Finished model turns. 0 when the first call failed or was aborted. */
    turns: number;
    outcome: HubAIUsageOutcome;
}
interface HubAIConfig<Ctx extends HubAIContext = HubAIContext> {
    tools: HubTool<Ctx>[];
    /** Static string is cached; a function lets the host vary it (disables cache benefit). */
    system: string | ((ctx: Ctx) => string | Promise<string>);
    resolveContext: ContextResolver<Ctx>;
    resolveApiKey?: ApiKeyResolver<Ctx>;
    rateLimiter?: RateLimiter<Ctx>;
    model?: string;
    maxToolLoops?: number;
    maxTokens?: number;
    /** Pinned to the official API by default; protects Netlify hosts from gateway injection. */
    baseURL?: string;
    /** Max chars of each tool result streamed as a status summary. `false` = omit (safer for PII). */
    summaryMaxChars?: number | false;
    /** Prompt caching on the system prefix. Default true. */
    cache?: boolean;
    onError?: (err: unknown, ctx?: Ctx) => string;
    /**
     * Called once per chat request that reaches the model loop, also when it is
     * aborted or fails, with the totals so far. A turn that is cut off mid-call
     * returns no usage and is not included. Awaited (up to 5 s) before the stream
     * closes so serverless hosts can persist it; a throwing, rejecting or hanging
     * callback never affects the chat.
     */
    onUsage?: (usage: HubAIUsage, ctx: Ctx) => void | Promise<void>;
    messages?: HubAIMessages;
}
interface HubAI {
    handleRequest: (req: Request) => Promise<Response>;
}

export type { ApiKeyResolver as A, ChatMessage as C, HubAIContext as H, RateLimiter as R, HubAIConfig as a, HubAI as b, HubTool as c, ContextResolver as d, HubAIMessages as e, HubAIUsage as f, HubAIUsageOutcome as g, HubLink as h, RateLimitResult as i };
