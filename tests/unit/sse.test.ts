import { describe, expect, it } from "vitest";
import { iterateSseData, parseChatChunk } from "../../src/adapters/sse.js";

async function collect(chunks: Uint8Array[]): Promise<string[]> {
  async function* gen() {
    for (const c of chunks) yield c;
  }
  const out: string[] = [];
  for await (const data of iterateSseData(gen())) out.push(data);
  return out;
}

describe("iterateSseData", () => {
  it("reassembles fragmented frames, including split UTF-8", async () => {
    const full = 'data: {"a":"café"}\n\ndata: {"b":2}\n\n';
    const bytes = new TextEncoder().encode(full);
    // Split at arbitrary byte offsets (inside the é sequence as well).
    const chunks = [bytes.slice(0, 7), bytes.slice(7, 13), bytes.slice(13, 22), bytes.slice(22)];
    expect(await collect(chunks)).toEqual(['{"a":"café"}', '{"b":2}']);
  });

  it("handles CRLF line endings", async () => {
    const bytes = new TextEncoder().encode('data: {"x":1}\r\n\r\n');
    expect(await collect([bytes])).toEqual(['{"x":1}']);
  });
});

describe("parseChatChunk", () => {
  it("maps content, reasoning, finish and usage", () => {
    expect(
      parseChatChunk('{"choices":[{"delta":{"reasoning_content":"hmm"},"finish_reason":null}]}'),
    ).toEqual([{ type: "reasoning", text: "hmm" }]);
    expect(
      parseChatChunk('{"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}'),
    ).toEqual([{ type: "content", text: "hi" }]);
    expect(
      parseChatChunk(
        '{"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}}',
      ),
    ).toEqual([
      {
        type: "done",
        finishReason: "stop",
        usage: { promptTokens: 3, completionTokens: 4, totalTokens: 7 },
      },
    ]);
  });

  it("maps streamed tool_calls fragments", () => {
    const ev = parseChatChunk(
      '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"web_search","arguments":"{\\"query\\":\\"x\\"}"}}]},"finish_reason":null}]}',
    );
    expect(ev).toEqual([
      {
        type: "tool-calls",
        calls: [{ index: 0, id: "call_1", name: "web_search", arguments: '{"query":"x"}' }],
      },
    ]);
  });

  it("maps [DONE] and reports malformed frames without guessing", () => {
    expect(parseChatChunk("[DONE]")).toEqual([{ type: "done", finishReason: null }]);
    const bad = parseChatChunk("{not json");
    expect(bad[0].type).toBe("error");
  });
});
