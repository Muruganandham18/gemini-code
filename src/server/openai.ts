/**
 * An OpenAI-compatible HTTP API in front of the Gemini web UI.
 *
 * Point any OpenAI client at http://127.0.0.1:<port>/v1 and it talks to your
 * signed-in Gemini session:
 *
 *   GET  /v1/models
 *   POST /v1/chat/completions   (streaming, images and function calling)
 *   GET  /health
 *
 * No dependencies: node:http is enough for three routes, and it keeps the
 * release tarball as it is.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GeminiDriver } from "../driver/GeminiDriver.js";
import { TabPool, type PooledTab } from "./tabPool.js";
import {
  aliasForClaudeModel,
  anthropicId,
  anthropicMessage,
  fromAnthropic,
  toAnthropicContent,
  validateAnthropic,
  type AnthropicRequest,
} from "./anthropic.js";
import {
  API_MODELS,
  attachedPromptNote,
  buildContinuationPrompt,
  buildFreshPrompt,
  estimateTokens,
  imagesOf,
  modelAliasFor,
  newId,
  parseToolCalls,
  streamableDelta,
  textOf,
  toolsKey,
  validateRequest,
  type ChatMessage,
  type ChatRequest,
  type ToolCall,
} from "./protocol.js";

export interface ServerOptions {
  driver: GeminiDriver;
  host: string;
  port: number;
  /** Max parallel Gemini tabs (= max concurrent requests). */
  tabs: number;
  /** Required as `Authorization: Bearer <key>` when set. */
  apiKey?: string;
  /** Browser origins allowed to call the API (CORS). Default: none. */
  allowedOrigins: string[];
  log: (msg: string) => void;
}

const MAX_BODY_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGES = 10;

/**
 * Prompts longer than this go to Gemini as an attached file. The web composer
 * accepts more, but filling it with ~100 KB (a Claude Code request) is slow
 * and pushes the UI; a file upload is quicker and Gemini reads it fully.
 */
const INLINE_PROMPT_CHARS = Math.max(1_000, Number(process.env.GEMINI_CODE_API_INLINE_CHARS ?? 20_000));

export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly type = "invalid_request_error"
  ) {
    super(message);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, message: string, type = "invalid_request_error"): void {
  sendJson(res, status, { error: { message, type, code: null, param: null } });
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, `Request body over ${MAX_BODY_BYTES / 1024 / 1024} MB.`);
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body is not valid JSON.");
  }
}

function keyMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Saves request images to temp files, since the web UI uploads files. */
async function materializeImages(urls: string[], dir: string): Promise<string[]> {
  if (urls.length > MAX_IMAGES) throw new HttpError(400, `At most ${MAX_IMAGES} images per request.`);
  const files: string[] = [];
  for (const [i, url] of urls.entries()) {
    let data: Buffer;
    let ext = "png";
    const dataUrl = /^data:image\/([a-z0-9.+-]+);base64,(.*)$/is.exec(url);
    if (dataUrl) {
      ext = dataUrl[1].replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "png";
      data = Buffer.from(dataUrl[2], "base64");
    } else if (/^https?:\/\//i.test(url)) {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch((e: Error) => {
        throw new HttpError(400, `Couldn't fetch image ${url}: ${e.message}`);
      });
      if (!r.ok) throw new HttpError(400, `Couldn't fetch image ${url}: HTTP ${r.status}`);
      const type = r.headers.get("content-type") ?? "";
      ext = /jpe?g/.test(type) ? "jpg" : /webp/.test(type) ? "webp" : /gif/.test(type) ? "gif" : "png";
      data = Buffer.from(await r.arrayBuffer());
    } else {
      throw new HttpError(400, "image_url must be a data: URL or an http(s) URL.");
    }
    if (data.length > MAX_IMAGE_BYTES) throw new HttpError(400, `Image ${i + 1} is over 15 MB.`);
    const file = path.join(dir, `image-${i + 1}.${ext}`);
    await writeFile(file, data);
    files.push(file);
  }
  return files;
}

export async function startServer(opts: ServerOptions): Promise<{ url: string; close: () => Promise<void> }> {
  // Exposing a signed-in Gemini account to the network with no key would let
  // anyone who can reach the port use it. Refuse rather than warn.
  if (!isLoopback(opts.host) && !opts.apiKey) {
    throw new Error(
      `Refusing to listen on ${opts.host} without an API key — anyone who can reach it could use your ` +
        `Gemini account. Set --api-key (or GEMINI_CODE_API_KEY), or keep the default host 127.0.0.1.`
    );
  }

  const pool = new TabPool(opts.driver, opts.tabs, opts.log);
  /** Models the account turned out not to have (locked plan tiers). Not retried. */
  const unavailableModels = new Set<string>();
  const created = Math.floor(Date.now() / 1000);

  const server = createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? "/", "http://local");
    const origin = req.headers.origin;

    try {
      // A web page the user happens to visit can send requests to localhost.
      // Without this, any site could quietly use the account. Browsers always
      // send Origin on cross-site requests; SDKs and curl don't.
      if (origin) {
        if (!opts.allowedOrigins.includes(origin) && !opts.allowedOrigins.includes("*")) {
          throw new HttpError(403, `Origin ${origin} is not allowed. Start the server with --cors-origin ${origin}.`, "permission_error");
        }
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      }
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (url.pathname === "/health") {
        sendJson(res, 200, { ok: true, ...pool.stats });
        return;
      }

      if (opts.apiKey) {
        const auth = req.headers.authorization ?? "";
        const xKey = req.headers["x-api-key"];
        const given = auth.startsWith("Bearer ") ? auth.slice(7) : typeof xKey === "string" ? xKey : "";
        if (!keyMatches(given, opts.apiKey)) {
          throw new HttpError(401, "Invalid or missing API key (Authorization: Bearer <key>).", "authentication_error");
        }
      }

      const route = url.pathname.replace(/\/+$/, "");
      if (req.method === "GET" && route === "/v1/models") {
        sendJson(res, 200, {
          object: "list",
          data: API_MODELS.map((m) => ({ id: m.id, object: "model", created, owned_by: "gemini-web" })),
        });
        return;
      }

      if (req.method === "POST" && route === "/v1/chat/completions") {
        // JSON content type forces a CORS preflight in browsers, which is
        // what makes the Origin check above airtight: a "simple" text/plain
        // POST would otherwise reach us without one.
        if (!/application\/json/i.test(req.headers["content-type"] ?? "")) {
          throw new HttpError(415, "Content-Type must be application/json.");
        }
        const body = await readBody(req);
        const invalid = validateRequest(body);
        if (invalid) throw new HttpError(400, invalid);
        await openaiCompletion(body as ChatRequest, res);
        return;
      }

      if (req.method === "POST" && route === "/v1/messages") {
        if (!/application\/json/i.test(req.headers["content-type"] ?? "")) {
          throw new HttpError(415, "Content-Type must be application/json.");
        }
        const body = await readBody(req);
        const invalid = validateAnthropic(body);
        if (invalid) throw new HttpError(400, invalid);
        await anthropicMessages(body as AnthropicRequest, res);
        return;
      }

      if (req.method === "POST" && route === "/v1/messages/count_tokens") {
        const body = (await readBody(req)) as AnthropicRequest;
        const text = JSON.stringify([body.system ?? "", body.messages ?? [], body.tools ?? []]);
        sendJson(res, 200, { input_tokens: estimateTokens(text) });
        return;
      }

      throw new HttpError(404, `No route for ${req.method} ${url.pathname}.`, "not_found_error");
    } catch (err) {
      const e = err instanceof HttpError ? err : new HttpError(500, (err as Error).message.split("\n")[0], "server_error");
      const anthropic = url.pathname.startsWith("/v1/messages");
      if (res.headersSent) {
        // Mid-stream: the status is already sent, so report it in-band.
        if (!res.writableEnded) {
          res.write(
            anthropic
              ? `event: error\ndata: ${JSON.stringify({ type: "error", error: { type: "api_error", message: e.message } })}\n\n`
              : `data: ${JSON.stringify({ error: { message: e.message, type: e.type } })}\n\n`
          );
          res.end();
        }
      } else if (anthropic) {
        sendJson(res, e.status, { type: "error", error: { type: e.type, message: e.message } });
      } else {
        sendError(res, e.status, e.message, e.type);
      }
      opts.log(`${req.method} ${url.pathname} -> ${e.status} ${e.message}`);
    }
  });

  // Gemini can take minutes on a long answer; node's default request
  // timeout (5 min) would cut those off mid-reply.
  server.requestTimeout = 0;

  interface ChatResult {
    assistant: ChatMessage;
    markdown: string;
    calls?: ToolCall[];
    modelId: string;
    promptTokens: number;
    completionTokens: number;
  }

  interface RunOptions {
    /** Text as it's written (only when no tools: with tools the whole reply decides call vs answer). */
    onText?: (delta: string) => void;
    /** Called every few seconds while waiting, so streams can send keep-alives. */
    onWaiting?: () => void;
    /** Rewrites tool-call ids into the caller's id format (Anthropic wants toolu_…). */
    callId?: () => string;
  }

  /**
   * One request through one Gemini tab: pick a tab (continuing its thread
   * when the request extends it), send, wait, read back. Shared by the
   * OpenAI and Anthropic routes, which only differ in wire format.
   */
  async function runChat(request: ChatRequest, run: RunOptions, alias = modelAliasFor(request.model)): Promise<ChatResult> {
    const modelId = API_MODELS.find((m) => m.alias === alias)?.id ?? `gemini-web-${alias}`;
    const tools = request.tool_choice === "none" ? [] : request.tools ?? [];
    const tKey = toolsKey(request);

    const lease = await pool.acquire(request.messages, tKey);
    const tab: PooledTab = lease.tab;
    const workDir = path.join(tmpdir(), "gemini-code-api", newId("req"));
    let ok = false;
    const keepAlive = run.onWaiting ? setInterval(run.onWaiting, 5_000) : undefined;

    try {
      await mkdir(workDir, { recursive: true });
      let continued = !!lease.continuation;

      const prepare = async () => {
        let prompt: string;
        let images: string[];
        if (continued) {
          prompt = buildContinuationPrompt(lease.continuation!, tools.length > 0);
          images = lease.continuation!.flatMap((m) => imagesOf(m.content));
        } else {
          await tab.driver.newConversation();
          prompt = buildFreshPrompt(request);
          images = request.messages.flatMap((m) => imagesOf(m.content));
        }

        if (tab.model !== alias && !unavailableModels.has(alias)) {
          try {
            await tab.driver.setModel(alias);
          } catch (err) {
            // Answer on whatever model is selected rather than fail, and
            // never try it again: a model the account can't use cost every
            // later request (and every new tab) seconds in the picker.
            unavailableModels.add(alias);
            opts.log(`couldn't select model ${alias}, using the current one: ${(err as Error).message.split("\n")[0]}`);
          }
        }
        tab.model = alias;

        const files = await materializeImages(images, workDir);
        let message = prompt;
        if (prompt.length > INLINE_PROMPT_CHARS) {
          const file = path.join(workDir, "request.md");
          await writeFile(file, prompt, "utf8");
          files.unshift(file);
          message = attachedPromptNote("request.md", tools.length > 0);
        }
        return { prompt, message, files };
      };

      let { prompt, message, files } = await prepare();
      try {
        await tab.driver.sendPrompt(message, files.length ? { attachFile: files } : {});
      } catch (err) {
        // A send that failed before reaching Gemini (an upload or click timing
        // out) is safe to retry — but on a clean thread, since a half-attached
        // file or a leftover draft would otherwise ride along.
        opts.log(`send failed, retrying on a fresh thread: ${(err as Error).message.split("\n").slice(0, 4).join(" / ")}`);
        continued = false;
        ({ prompt, message, files } = await prepare());
        await tab.driver.sendPrompt(message, files.length ? { attachFile: files } : {});
      }

      let sent = "";
      if (run.onText && !tools.length) {
        await tab.driver.streamResponse((md) => {
          const delta = streamableDelta(sent, md, false);
          if (delta) {
            sent += delta;
            run.onText!(delta);
          }
        });
      } else {
        await tab.driver.waitForResponseComplete();
      }

      const raw = await tab.driver.getLastResponse();
      const markdown = (await tab.driver.getLastResponseMarkdown().catch(() => "")) || raw.text;
      let calls: ToolCall[] | undefined = tools.length ? parseToolCalls(raw, tools) : undefined;
      if (calls && run.callId) calls = calls.map((c) => ({ ...c, id: run.callId!() }));
      if (run.onText && !calls) {
        const rest = sent ? streamableDelta(sent, markdown, true) : markdown;
        if (rest) run.onText(rest);
      }

      const assistant: ChatMessage = calls
        ? { role: "assistant", content: null, tool_calls: calls }
        : { role: "assistant", content: markdown };

      // The thread now holds this exchange; the next request that extends it
      // can continue here instead of starting over.
      tab.history = [...request.messages, assistant];
      tab.toolsKey = tKey;
      ok = true;
      opts.log(
        `${modelId}${calls ? ` -> ${calls.length} tool call(s)` : ""}` +
          `${continued ? " (continued thread)" : " (new thread)"}` +
          `${message !== prompt ? `, ${Math.round(prompt.length / 1024)} KB prompt attached` : ""}`
      );
      return {
        assistant,
        markdown,
        calls,
        modelId,
        promptTokens: estimateTokens(request.messages.map((m) => textOf(m.content)).join("\n")),
        completionTokens: estimateTokens(calls ? JSON.stringify(calls) : markdown),
      };
    } finally {
      if (keepAlive) clearInterval(keepAlive);
      // A failed request leaves the thread in an unknown state.
      if (!ok) pool.reset(tab);
      pool.release(tab);
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async function openaiCompletion(request: ChatRequest, res: ServerResponse): Promise<void> {
    const id = newId("chatcmpl");
    const stamp = Math.floor(Date.now() / 1000);
    const streaming = request.stream === true;
    let modelId = API_MODELS.find((m) => m.alias === modelAliasFor(request.model))?.id ?? "gemini-web";

    const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
      id,
      object: "chat.completion.chunk",
      created: stamp,
      model: modelId,
      choices: [{ index: 0, delta, finish_reason: finish }],
    });
    const write = (payload: unknown) => {
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    if (streaming) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      write(chunk({ role: "assistant", content: "" }));
    }

    const result = await runChat(
      request,
      streaming
        ? {
            onText: (delta) => write(chunk({ content: delta })),
            // SSE comment lines keep proxies and clients from timing out.
            onWaiting: () => !res.writableEnded && res.write(": keep-alive\n\n"),
          }
        : {}
    );
    modelId = result.modelId;
    const finish = result.calls ? "tool_calls" : "stop";
    const usage = {
      prompt_tokens: result.promptTokens,
      completion_tokens: result.completionTokens,
      total_tokens: result.promptTokens + result.completionTokens,
    };

    if (streaming) {
      if (result.calls) {
        write(chunk({ tool_calls: result.calls.map((c, index) => ({ index, id: c.id, type: "function", function: c.function })) }));
      }
      write(chunk({}, finish));
      if (request.stream_options?.include_usage) {
        write({ id, object: "chat.completion.chunk", created: stamp, model: modelId, choices: [], usage });
      }
      if (!res.writableEnded) res.end("data: [DONE]\n\n");
    } else {
      sendJson(res, 200, {
        id,
        object: "chat.completion",
        created: stamp,
        model: modelId,
        choices: [{ index: 0, message: result.assistant, finish_reason: finish, logprobs: null }],
        usage,
      });
    }
  }

  /** Anthropic Messages API — what Claude Code calls. */
  async function anthropicMessages(body: AnthropicRequest, res: ServerResponse): Promise<void> {
    const request = fromAnthropic(body);
    const id = anthropicId("msg");
    const model = body.model ?? "gemini-web";
    const streaming = body.stream === true;

    const event = (type: string, data: Record<string, unknown>) => {
      if (!res.writableEnded && !res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    };

    if (!streaming) {
      const result = await runChat(request, { callId: () => anthropicId("toolu") }, aliasForClaudeModel(body.model));
      sendJson(
        res,
        200,
        anthropicMessage({
          id,
          model,
          content: toAnthropicContent(result.markdown, result.calls),
          inputTokens: result.promptTokens,
          outputTokens: result.completionTokens,
        })
      );
      return;
    }

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    event("message_start", {
      message: {
        ...anthropicMessage({ id, model, content: [], inputTokens: 0, outputTokens: 0 }),
        stop_reason: null,
      },
    });

    // Text streams as block 0; tool calls (known only at the end) follow.
    let textOpen = false;
    const openText = () => {
      if (textOpen) return;
      textOpen = true;
      event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    };
    const result = await runChat(
      request,
      {
        onText: (delta) => {
          openText();
          event("content_block_delta", { index: 0, delta: { type: "text_delta", text: delta } });
        },
        onWaiting: () => event("ping", {}),
        callId: () => anthropicId("toolu"),
      },
      aliasForClaudeModel(body.model)
    );

    let index = 0;
    if (result.calls?.length) {
      for (const block of toAnthropicContent(result.markdown, result.calls)) {
        event("content_block_start", { index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } });
        event("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
        event("content_block_stop", { index });
        index++;
      }
    } else {
      openText();
      event("content_block_stop", { index: 0 });
    }
    event("message_delta", {
      delta: { stop_reason: result.calls?.length ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { input_tokens: result.promptTokens, output_tokens: result.completionTokens },
    });
    event("message_stop", {});
    if (!res.writableEnded) res.end();
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => resolve());
  });

  const shownHost = opts.host.includes(":") ? `[${opts.host}]` : opts.host;
  return {
    url: `http://${shownHost}:${opts.port}/v1`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.close();
    },
  };
}
