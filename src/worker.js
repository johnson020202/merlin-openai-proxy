const DEFAULT_MODELS = [
  "gemini-2.5-flash-lite",
  "minimax-m2.7",
  "claude-4.5-haiku",
  "kimi-k2.6",
  "grok-4.3",
  "deepseek-v4-pro",
  "gemini-3.1-pro",
  "gemini-3.5-flash",
  "glm-5.1",
  "gemini-3.1-flash-lite",
  "gpt-5.5",
  "gpt-5.4",
  "claude-4.6-sonnet",
  "claude-4.8-opus",
  "minimax-m2.5",
  "kimi-k2.5-thinking",
  "claude-4.6-opus",
  "claude-4.7-opus",
  "gpt-5.2",
  "gemini-3.0-flash"
];

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "authorization,content-type"
};

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  "connection": "keep-alive",
  "access-control-allow-origin": "*"
};

export default {
  async fetch(request, env) {
    try {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: JSON_HEADERS });
      }

      const url = new URL(request.url);
      if (url.pathname === "/" || url.pathname === "/health") {
        return json({
          status: "ok",
          service: "GetMerlin2Api Cloudflare Worker",
          endpoints: ["/v1/models", "/v1/chat/completions"]
        });
      }

      if (!isAuthorized(request, env)) {
        return json({ error: { message: "Unauthorized", type: "auth_error" } }, 401);
      }

      if (url.pathname === "/v1/models" && request.method === "GET") {
        return json(listModels(env));
      }

      if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
        return await handleChatCompletions(request, env);
      }

      return json({ error: { message: "Not found", type: "not_found" } }, 404);
    } catch (error) {
      return json({
        error: {
          message: error instanceof Error ? error.message : String(error),
          type: "server_error"
        }
      }, 500);
    }
  }
};

async function handleChatCompletions(request, env) {
  const openAIRequest = await request.json();
  const messages = Array.isArray(openAIRequest.messages) ? openAIRequest.messages : [];
  if (messages.length === 0) {
    return json({ error: { message: "messages must be a non-empty array", type: "invalid_request_error" } }, 400);
  }

  const model = normalizeModel(openAIRequest.model || env.MERLIN_DEFAULT_MODEL || DEFAULT_MODELS[0], env);
  const merlinRequest = buildMerlinRequest(messages, model, openAIRequest);
  const token = await getMerlinToken(env);
  const upstream = await fetch(env.MERLIN_CHAT_ENDPOINT || "https://www.getmerlin.in/arcane/api/v2/thread/unified", {
    method: "POST",
    headers: {
      "accept": "text/event-stream, text/event-stream",
      "authorization": `Bearer ${token}`,
      "content-type": "application/json",
      "sec-ch-ua": '"Not(A:Brand";v="99", "Google Chrome";v="149", "Chromium";v="149"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"macOS"',
      "sec-fetch-dest": "empty",
      "sec-fetch-mode": "cors",
      "sec-fetch-site": "same-site",
      "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
      "x-merlin-version": env.MERLIN_VERSION || "web-merlin"
    },
    body: JSON.stringify(merlinRequest)
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await safeText(upstream);
    return json({
      error: {
        message: `Merlin upstream failed with HTTP ${upstream.status}`,
        type: "upstream_error",
        detail
      }
    }, upstream.status || 502);
  }

  if (openAIRequest.stream) {
    return streamOpenAIResponse(upstream.body, model);
  }

  const content = await collectMerlinContent(upstream.body);
  return json({
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: nowSeconds(),
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop"
      }
    ]
  });
}

function buildMerlinRequest(messages, model, openAIRequest) {
  const normalized = messages.map((message) => ({
    role: message.role || "user",
    content: contentToText(message.content)
  }));
  const last = normalized[normalized.length - 1];
  const context = normalized
    .slice(0, -1)
    .map((message) => `${message.role}: ${message.content}`)
    .join("\n");

  return {
    attachments: [],
    chatId: crypto.randomUUID(),
    language: openAIRequest.language || "AUTO",
    message: {
      content: last.content,
      context,
      childId: crypto.randomUUID(),
      id: crypto.randomUUID(),
      parentId: "root"
    },
    metadata: {
      noTask: openAIRequest.no_task !== false,
      isWebpageChat: Boolean(openAIRequest.is_webpage_chat),
      deepResearch: Boolean(openAIRequest.deep_research),
      largeContext: Boolean(openAIRequest.large_context),
      merlinMagic: Boolean(openAIRequest.merlin_magic),
      proFinderMode: Boolean(openAIRequest.pro_finder_mode),
      mcpConfig: {
        isEnabled: false
      },
      webAccess: Boolean(openAIRequest.web_access)
    },
    mode: openAIRequest.merlin_mode || "UNIFIED_CHAT",
    model
  };
}

async function getMerlinToken(env) {
  if (env.MERLIN_AUTH_KV) {
    const token = await env.MERLIN_AUTH_KV.get("MERLIN_AUTH_TOKEN");
    if (token) {
      return token.replace(/^Bearer\s+/i, "");
    }
  }

  if (env.MERLIN_AUTH_TOKEN) {
    return env.MERLIN_AUTH_TOKEN.replace(/^Bearer\s+/i, "");
  }

  throw new Error("MERLIN_AUTH_TOKEN is not configured and MERLIN_AUTH_KV has no MERLIN_AUTH_TOKEN value");
}

function streamOpenAIResponse(body, model) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of parseServerSentEvents(body)) {
          const content = extractMerlinContent(event);
          if (!content) continue;
          const chunk = {
            id: `chatcmpl-${crypto.randomUUID()}`,
            object: "chat.completion.chunk",
            created: nowSeconds(),
            model,
            choices: [
              {
                index: 0,
                delta: { content },
                finish_reason: null
              }
            ]
          };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        }

        controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          id: `chatcmpl-${crypto.randomUUID()}`,
          object: "chat.completion.chunk",
          created: nowSeconds(),
          model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
        })}\n\n`));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          error: {
            message: error instanceof Error ? error.message : String(error),
            type: "stream_error"
          }
        })}\n\n`));
        controller.close();
      }
    }
  });

  return new Response(stream, { headers: SSE_HEADERS });
}

async function collectMerlinContent(body) {
  let fullContent = "";
  for await (const event of parseServerSentEvents(body)) {
    const content = extractMerlinContent(event);
    if (content && content !== " ") fullContent += content;
  }
  return fullContent;
}

async function* parseServerSentEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const rawEvent = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      yield rawEvent;
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) yield buffer;
}

function extractMerlinContent(rawEvent) {
  const dataLines = rawEvent
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart());
  if (dataLines.length === 0) return "";

  const data = dataLines.join("\n").trim();
  if (!data || data === "[DONE]") return "";

  try {
    const parsed = JSON.parse(data);
    if (parsed?.status === "system" || parsed?.data?.eventType === "DONE") return "";
    return parsed?.data?.text || parsed?.data?.content || parsed?.text || parsed?.content || parsed?.message || "";
  } catch {
    return "";
  }
}

function listModels(env) {
  const models = configuredModels(env);
  return {
    object: "list",
    data: models.map((id) => ({
      id,
      object: "model",
      created: 0,
      owned_by: "merlin"
    }))
  };
}

function configuredModels(env) {
  if (!env.MERLIN_MODELS) return DEFAULT_MODELS;
  const value = env.MERLIN_MODELS.trim();
  if (!value) return DEFAULT_MODELS;

  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
  } catch {
    // Fall through to comma-separated parsing.
  }

  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function normalizeModel(model, env) {
  const aliases = parseAliases(env.MERLIN_MODEL_ALIASES);
  return aliases[model] || model;
}

function parseAliases(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : String(content);

  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part?.type === "text") return part.text || "";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function isAuthorized(request, env) {
  if (!env.AUTH_TOKEN) return env.ALLOW_UNAUTHENTICATED === "true";
  return request.headers.get("authorization") === `Bearer ${env.AUTH_TOKEN}`;
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: JSON_HEADERS
  });
}

async function safeText(response) {
  try {
    const text = await response.text();
    return text.slice(0, 2000);
  } catch {
    return "";
  }
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}
