/**
 * SSE parsing for upstream chat streams.
 *
 * Upstream chunks are OpenAI-style `data: {json}\n\n` frames terminated by
 * `data: [DONE]`. Network reads may fragment anywhere (including inside a
 * multi-byte UTF-8 character or a JSON string), so parsing is incremental:
 * a streaming TextDecoder plus a line buffer, dispatching on blank lines.
 * Malformed data frames are surfaced as errors by the caller, never guessed.
 */

import type { GenerationEvent } from "../contracts/engine.js";

type Bytes = Uint8Array;

/** Yield the `data:` payload of each SSE event as it completes. */
export async function* iterateSseData(
  chunks: AsyncIterable<Bytes>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];

  const flushEvent = () => {
    if (dataLines.length === 0) return null;
    const payload = dataLines.join("\n");
    dataLines = [];
    return payload;
  };

  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line === "") {
        const payload = flushEvent();
        if (payload !== null) yield payload;
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
      // Other SSE fields (event:, id:, retry:) are ignored deliberately.
    }
  }
  buffer += decoder.decode();
  const rest = buffer.replace(/\r$/, "");
  if (rest.startsWith("data:")) dataLines.push(rest.slice(5).replace(/^ /, ""));
  const tail = flushEvent();
  if (tail !== null) yield tail;
}

/** Adapt a web ReadableStream<Uint8Array> (fetch body) to AsyncIterable. */
export function streamBytes(body: ReadableStream<Bytes>): AsyncIterable<Bytes> {
  return {
    [Symbol.asyncIterator]() {
      const reader = body.getReader();
      return {
        async next(): Promise<IteratorResult<Bytes>> {
          const { done, value } = await reader.read();
          return done ? { done: true, value: undefined } : { done: false, value };
        },
        async return(): Promise<IteratorResult<Bytes>> {
          try {
            await reader.cancel();
          } catch {
            /* already closed */
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
}

interface ChatChunkShape {
  choices?: Array<{
    delta?: {
      content?: unknown;
      reasoning_content?: unknown;
      text?: unknown;
      tool_calls?: Array<{
        index?: unknown;
        id?: unknown;
        function?: { name?: unknown; arguments?: unknown };
      }>;
    };
    message?: { content?: unknown; reasoning_content?: unknown };
    text?: unknown;
    finish_reason?: unknown;
  }>;
  usage?: Record<string, unknown>;
}

/** Map one upstream SSE `data:` payload to normalized generation events. */
export function parseChatChunk(data: string): GenerationEvent[] {
  const events: GenerationEvent[] = [];
  if (data === "[DONE]") {
    events.push({ type: "done", finishReason: null });
    return events;
  }
  let parsed: ChatChunkShape;
  try {
    parsed = JSON.parse(data) as ChatChunkShape;
  } catch {
    events.push({ type: "error", message: `Malformed SSE data frame: ${data.slice(0, 200)}` });
    return events;
  }
  const choice = parsed.choices?.[0];
  const content =
    choice?.delta?.content ?? choice?.delta?.text ?? choice?.message?.content ?? choice?.text;
  const reasoning = choice?.delta?.reasoning_content ?? choice?.message?.reasoning_content;
  if (typeof reasoning === "string" && reasoning !== "") {
    events.push({ type: "reasoning", text: reasoning });
  }
  if (typeof content === "string" && content !== "") {
    events.push({ type: "content", text: content });
  }
  const toolCalls = choice?.delta?.tool_calls;
  if (Array.isArray(toolCalls) && toolCalls.length > 0) {
    events.push({
      type: "tool-calls",
      calls: toolCalls.map((tc) => ({
        ...(typeof tc.index === "number" ? { index: tc.index } : {}),
        ...(typeof tc.id === "string" ? { id: tc.id } : {}),
        ...(typeof tc.function?.name === "string" ? { name: tc.function.name } : {}),
        ...(typeof tc.function?.arguments === "string"
          ? { arguments: tc.function.arguments }
          : {}),
      })),
    });
  }
  const finish = choice?.finish_reason;
  if (typeof finish === "string" && finish !== "") {
    events.push({
      type: "done",
      finishReason: finish,
      usage: normalizeUsage(parsed.usage),
    });
  } else if (parsed.usage) {
    events.push({ type: "done", finishReason: null, usage: normalizeUsage(parsed.usage) });
  }
  return events;
}

function normalizeUsage(u?: Record<string, unknown>) {
  if (!u) return undefined;
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  return {
    promptTokens: num(u.prompt_tokens),
    completionTokens: num(u.completion_tokens),
    totalTokens: num(u.total_tokens),
  };
}
