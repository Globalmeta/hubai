// Runs against the built package and a local stand-in for the Messages API, so the
// whole public path (createHubAI -> SDK -> loop -> SSE) is exercised.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { afterEach, beforeEach, test } from "node:test";
import { createHubAI, defineTool } from "../dist/core/index.js";

const SECRET_TEXT = "private question";
const SECRET_RESULT = "private tool result";
const CTX = { userId: "u1", orgId: "o1" };

let server;
let baseURL;
let replies;
let calls;
let logged;
const originalError = console.error;

beforeEach(async () => {
  replies = [];
  calls = 0;
  logged = [];
  console.error = (...args) => logged.push(args);
  server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const reply = replies[calls++];
      if (reply === "hang") return; // never answers: the client has to abort
      res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  baseURL = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  console.error = originalError;
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const turn = (content, usage) => ({
  body: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "model-from-api",
    content,
    stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage,
  },
});
const toolCall = { type: "tool_use", id: "tu_1", name: "lookup", input: {} };
const answer = { type: "text", text: "all done" };

const lookup = (execute = async () => SECRET_RESULT) =>
  defineTool({
    definition: { name: "lookup", description: "x", input_schema: { type: "object", properties: {} } },
    execute,
  });

function ask({ tools = [lookup()], signal, ...config } = {}) {
  const hub = createHubAI({
    system: "s",
    tools,
    resolveContext: async () => CTX,
    resolveApiKey: async () => "test-key",
    model: "configured-model",
    baseURL,
    ...config,
  });
  return hub.handleRequest(
    new Request("http://localhost/chat", {
      method: "POST",
      body: JSON.stringify({ messages: [{ role: "user", content: SECRET_TEXT }] }),
      signal,
    })
  );
}

const TURN_1 = { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 0 };
const TURN_2 = { input_tokens: 20, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 100 };
const TURN_3 = { input_tokens: 30, output_tokens: 4, cache_creation_input_tokens: null, cache_read_input_tokens: null };

test("sums every tool turn and reports once", async () => {
  replies = [turn([toolCall], TURN_1), turn([toolCall], TURN_2), turn([answer], TURN_3)];
  const seen = [];
  const res = await ask({ onUsage: (usage, ctx) => void seen.push([usage, ctx]) });
  assert.match(await res.text(), /data: \[DONE\]/);
  // Exact shape: nothing but numbers, model and outcome can leak through.
  assert.deepEqual(seen, [
    [
      {
        inputTokens: 60,
        outputTokens: 9,
        cacheCreationInputTokens: 100,
        cacheReadInputTokens: 100,
        model: "model-from-api",
        turns: 3,
        outcome: "completed",
      },
      CTX,
    ],
  ]);
  assert.doesNotMatch(JSON.stringify(seen), /private/);
});

test("reports the finished turns when the client aborts mid-call", { timeout: 10_000 }, async () => {
  replies = [turn([toolCall], TURN_1), "hang"];
  const abort = new AbortController();
  const usage = new Promise((resolve) => {
    ask({ onUsage: resolve, signal: abort.signal }).then((res) => res.text());
  });
  while (calls < 2) await new Promise((r) => setTimeout(r, 5));
  abort.abort();
  const got = await usage;
  assert.equal(got.outcome, "aborted");
  assert.equal(got.turns, 1);
  assert.equal(got.inputTokens, 10);
  assert.equal(got.cacheCreationInputTokens, 100);
});

test("reports the finished turns when the reader cancels the stream", { timeout: 10_000 }, async () => {
  replies = [turn([toolCall], TURN_1), "hang"];
  let res;
  const usage = new Promise((resolve) => {
    res = ask({ onUsage: resolve });
  });
  const reader = (await res).body.getReader();
  await reader.read();
  while (calls < 2) await new Promise((r) => setTimeout(r, 5));
  await reader.cancel();
  const got = await usage;
  assert.deepEqual([got.outcome, got.turns, got.outputTokens], ["aborted", 1, 2]);
});

test("reports the finished turns when a later call fails", async () => {
  replies = [
    turn([toolCall], TURN_1),
    { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad" } } },
  ];
  const seen = [];
  const res = await ask({ onUsage: (u) => void seen.push(u) });
  assert.match(await res.text(), /"error":/);
  assert.deepEqual([seen.length, seen[0].outcome, seen[0].turns, seen[0].inputTokens], [1, "error", 1, 10]);
});

test("reports zeros and the configured model when the first call fails", async () => {
  replies = [{ status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad" } } }];
  const seen = [];
  await (await ask({ onUsage: (u) => void seen.push(u) })).text();
  assert.deepEqual(
    [seen[0].outcome, seen[0].turns, seen[0].inputTokens, seen[0].model],
    ["error", 0, 0, "configured-model"]
  );
});

test("reports max_loops", async () => {
  replies = [turn([toolCall], TURN_1), turn([toolCall], TURN_2)];
  const seen = [];
  await (await ask({ maxToolLoops: 2, onUsage: (u) => void seen.push(u) })).text();
  assert.deepEqual([seen[0].outcome, seen[0].turns, seen[0].inputTokens], ["max_loops", 2, 30]);
});

test("a throwing, rejecting or hanging callback leaves the chat untouched", { timeout: 15_000 }, async () => {
  const run = async (onUsage) => {
    calls = 0;
    replies = [turn([toolCall], TURN_1), turn([answer], TURN_2)];
    return (await ask({ onUsage })).text();
  };
  const expected = await run(undefined);
  assert.match(expected, /all/);
  assert.equal(logged.length, 0);
  assert.equal(await run(() => { throw new Error("boom"); }), expected);
  assert.equal(await run(async () => { throw new Error("boom"); }), expected);
  assert.equal(await run(() => new Promise(() => {})), expected);
  assert.equal(logged.length, 3);
});

test("the callback finishes before the stream closes", async () => {
  replies = [turn([answer], TURN_1)];
  let saved = false;
  const res = await ask({
    onUsage: async () => {
      await new Promise((r) => setTimeout(r, 50));
      saved = true;
    },
  });
  await res.text();
  assert.equal(saved, true);
});
