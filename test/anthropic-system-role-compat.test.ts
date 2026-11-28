import { describe, expect, it } from "bun:test";
import { prepareRequestForProvider } from "../src/providers";

function prepare(payload: unknown, claudeCodeCompat = false) {
  const result = prepareRequestForProvider({
    upstreamType: "anthropic",
    method: "POST",
    rawBodyText: JSON.stringify(payload),
    rawHeaders: new Headers(),
    claudeCodeCompat,
  });
  return JSON.parse(result.body ?? "{}") as Record<string, any>;
}

const USER_TURN = { role: "user", content: "你好" };

describe("anthropic: messages 里的 system role 转顶层 system", () => {
  it("首条 system role 消息摘到顶层 system（字符串）", () => {
    const body = prepare({
      model: "claude-sonnet-5",
      messages: [
        { role: "system", content: "你是 ChatFlex。" },
        USER_TURN,
      ],
    });

    expect(body.system).toBe("你是 ChatFlex。");
    expect(body.messages).toEqual([USER_TURN]);
  });

  it("多条 system role 消息按顺序合并", () => {
    const body = prepare({
      model: "claude-sonnet-5",
      messages: [
        { role: "system", content: "第一段" },
        { role: "system", content: "第二段" },
        USER_TURN,
      ],
    });

    expect(body.system).toBe("第一段\n\n第二段");
    expect(body.messages).toEqual([USER_TURN]);
  });

  it("中间位置的 system role 也摘除，避免上游因非法 role 报错", () => {
    const body = prepare({
      model: "claude-sonnet-5",
      messages: [
        USER_TURN,
        { role: "assistant", content: "上一轮回复" },
        { role: "system", content: "补充指令" },
        { role: "user", content: "继续" },
      ],
    });

    expect(body.system).toBe("补充指令");
    expect(body.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("已有顶层 system（字符串）时合并在其后", () => {
    const body = prepare({
      model: "claude-sonnet-5",
      system: "顶层指令",
      messages: [
        { role: "system", content: "消息指令" },
        USER_TURN,
      ],
    });

    expect(body.system).toBe("顶层指令\n\n消息指令");
    expect(body.messages).toEqual([USER_TURN]);
  });

  it("已有顶层 system（block 数组）时以 text block 追加", () => {
    const body = prepare({
      model: "claude-sonnet-5",
      system: [{ type: "text", text: "顶层指令" }],
      messages: [
        { role: "system", content: "消息指令" },
        USER_TURN,
      ],
    });

    expect(body.system).toEqual([
      { type: "text", text: "顶层指令" },
      { type: "text", text: "消息指令" },
    ]);
  });

  it("block 数组 content 提取文本，并保留 cache_control", () => {
    const body = prepare({
      model: "claude-sonnet-5",
      messages: [
        {
          role: "system",
          content: [
            { type: "text", text: "第一段" },
            { type: "text", text: "第二段", cache_control: { type: "ephemeral", ttl: "5m" } },
          ],
        },
        USER_TURN,
      ],
    });

    expect(body.system).toEqual([
      { type: "text", text: "第一段" },
      { type: "text", text: "第二段", cache_control: { type: "ephemeral", ttl: "5m" } },
    ]);
    expect(body.messages).toEqual([USER_TURN]);
  });

  it("空内容的 system 消息只摘除，不产生空 system", () => {
    const body = prepare({
      model: "claude-sonnet-5",
      messages: [
        { role: "system", content: "   " },
        USER_TURN,
      ],
    });

    expect(body.system).toBeUndefined();
    expect(body.messages).toEqual([USER_TURN]);
  });

  it("没有 system role 时请求体不动", () => {
    const body = prepare({
      model: "claude-sonnet-5",
      system: "顶层指令",
      messages: [USER_TURN],
    });

    expect(body.system).toBe("顶层指令");
    expect(body.messages).toEqual([USER_TURN]);
  });

  it("claudeCodeCompat 开启时：摘出的 system 同样被搬进首条 user 消息", () => {
    const body = prepare(
      {
        model: "claude-sonnet-5",
        messages: [
          { role: "system", content: "你是 ChatFlex。" },
          USER_TURN,
        ],
      },
      true,
    );

    expect(body.system).toBeUndefined();
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].content[0].text).toContain("你是 ChatFlex。");
  });
});
