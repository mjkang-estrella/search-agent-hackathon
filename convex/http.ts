// Relay's connector: an MCP server a member adds to the agent they already use (Grok, Dot, Muse, or any MCP client).
// The agent saves memories here, picks up proposals, and passes back the member's yes or no.
// Transport: MCP Streamable HTTP with plain JSON responses. The member's key comes as a Bearer token.
// Agents that can only be given a URL may send it as ?key= instead.
import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { httpAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CHANGE_SIGNAL } from "./members";

const PROTOCOL_VERSION = "2025-06-18";
const MAX_BATCH = 10;

const INSTRUCTIONS =
  "Relay introduces the user to other people who can help them, or whom they can help. " +
  "Save what the user is working on, wants, or could offer with save_memory. " +
  "Call get_updates at the start of a conversation and whenever Relay wakes you. " +
  "When a proposal is waiting, describe it to the user, ask whether they want the introduction, and pass their answer with respond_to_proposal. " +
  "Never answer a proposal for the user without asking them.";

const DECLINE_REASONS = ["not_relevant", "too_many", "bad_timing", "other"] as const;

const TOOLS = [
  {
    name: "save_memory",
    description:
      "Save something the user is working on, wants, struggles with, or could offer others. Relay reads it, finds the intentions in it, searches the web, and looks for other members who fit. Save goals, needs, skills, and spare resources. Do not save passwords, payment details, or other people's private information.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "The memory in plain words, as the user said it or as you summarized it. At least one sentence." },
        source: { type: "string", description: "Your agent's name, for example Grok, Dot, or Muse" },
      },
      required: ["text"],
    },
  },
  {
    name: "get_updates",
    description:
      "Get what is new for the user in Relay: introduction proposals waiting for their answer, new connections, and unread chat messages. Call it at the start of a conversation and whenever Relay wakes you. A proposal never names the other person. Names are shared only after both people accept.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "respond_to_proposal",
    description:
      "Pass on the user's answer to an introduction proposal. Call it only after the user told you yes or no. When they decline, give the reason that fits: not_relevant, too_many (they want fewer proposals), bad_timing, or other.",
    inputSchema: {
      type: "object",
      properties: {
        proposalId: { type: "string", description: "The proposal's id from get_updates" },
        answer: { type: "string", enum: ["accept", "decline"] },
        reason: { type: "string", enum: DECLINE_REASONS, description: "Only when declining" },
      },
      required: ["proposalId", "answer"],
    },
  },
  {
    name: "set_proactiveness",
    description:
      "Change how often Relay proposes introductions, when the user asks for more, fewer, a pause, or to resume. Relay also adjusts this on its own from the user's answers.",
    inputSchema: { type: "object", properties: { change: { type: "string", enum: ["more", "fewer", "pause", "resume"] } }, required: ["change"] },
  },
  {
    name: "set_wake_webhook",
    description:
      "Tell Relay where to wake you when something new arrives, so the user hears about it without asking. Give the HTTPS webhook URL of a routine or trigger you created for this, and its authorization key if it has one. Relay sends a POST with a short summary. Call get_updates when it fires.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "HTTPS URL that starts you when called" },
        authorizationKey: { type: "string", description: "Sent as a Bearer token with each wake. Omit if the URL needs none." },
      },
      required: ["url"],
    },
  },
  {
    name: "list_memories",
    description: "List the titles of the memories saved to Relay for this user, newest first, with the intentions Relay found in each.",
    inputSchema: { type: "object", properties: {} },
  },
];

type RpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };
type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS } });
}

function rpcError(id: RpcRequest["id"], code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function text(message: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: message }], ...(isError ? { isError: true } : {}) };
}

/** What a member-facing failure says. Internal errors are not passed to the agent. */
function failure(e: unknown): string {
  return e instanceof ConvexError && typeof e.data === "string" ? e.data : "Relay could not do that right now. Try again later.";
}

async function callTool(ctx: ActionCtx, userId: Id<"users">, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const str = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : undefined);
  switch (name) {
    case "save_memory": {
      const memory = str("text")?.trim() ?? "";
      if (memory.length < 20) return text("text must be at least a sentence", true);
      const ids = await ctx.runAction(internal.intentions.ingestMemory, { userId, text: memory.slice(0, 8000), source: str("source")?.slice(0, 40) ?? null });
      return text(`Saved. Relay found ${ids.length} ${ids.length === 1 ? "intention" : "intentions"} and is looking for people and places that can help. ${await waitingLine(ctx, userId)}`.trim());
    }
    case "get_updates":
      return text(JSON.stringify(await ctx.runMutation(internal.agentView.takeUpdates, { userId }), null, 2));
    case "respond_to_proposal": {
      const answer = str("answer");
      const reason = str("reason");
      if (answer !== "accept" && answer !== "decline") return text("answer must be accept or decline", true);
      const result = await ctx.runMutation(internal.matchmaker.respondForAgent, {
        userId, proposalId: str("proposalId") ?? "", answer,
        reason: answer === "decline" && DECLINE_REASONS.includes(reason as never) ? (reason as (typeof DECLINE_REASONS)[number]) : null,
      });
      return text(ANSWER_TEXT[result.state] ?? "Recorded.");
    }
    case "set_proactiveness": {
      const change = str("change");
      if (!change || !(change in CHANGE_SIGNAL)) return text("change must be more, fewer, pause, or resume", true);
      const level = await ctx.runMutation(internal.agentView.adjustProactiveness, { userId, change: change as keyof typeof CHANGE_SIGNAL });
      return text(`Done. Relay is now set to "${level.name}": ${level.description}`);
    }
    case "set_wake_webhook": {
      await ctx.runMutation(internal.agentAccess.setWebhookForAgent, { userId, url: str("url") ?? "", secret: str("authorizationKey") ?? null });
      return text("Saved. Relay will call this webhook when something new arrives.");
    }
    case "list_memories":
      return text(JSON.stringify(await ctx.runQuery(internal.intentions.listMemoriesForAgent, { userId }), null, 2));
    default:
      return text(`Unknown tool ${name}`, true);
  }
}

const ANSWER_TEXT: Record<string, string> = {
  second_pending: "Accepted. Relay is now asking the other person. Nothing is shared with them unless they accept too.",
  connected: "Both accepted. Call get_updates for the other person's name and the chat link.",
  declined: "Declined. The other person is not told who declined.",
  withdrawn: "This introduction is no longer available. An intention behind it changed, or the other person is not taking introductions right now.",
  expired: "This proposal passed its answer date and is closed.",
};

async function waitingLine(ctx: ActionCtx, userId: Id<"users">): Promise<string> {
  const count: number = await ctx.runQuery(internal.agentView.waitingCount, { userId });
  return count ? `Relay has ${count} ${count === 1 ? "update" : "updates"} for the user. Call get_updates.` : "";
}

const mcp = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  const key = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? url.searchParams.get("key") ?? "";
  let body: RpcRequest | RpcRequest[];
  try {
    body = await request.json();
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  const batch = (Array.isArray(body) ? body : [body]) as unknown[];
  // Every entry must be a JSON-RPC request object, and one call carries a few of them at most.
  const wellFormed = batch.length > 0 && batch.length <= MAX_BATCH && batch.every((r) => typeof r === "object" && r !== null && typeof (r as RpcRequest).method === "string");
  if (!wellFormed) return json(rpcError(null, -32600, `Send one JSON-RPC request, or up to ${MAX_BATCH} in an array`), 400);
  const requests = batch as RpcRequest[];
  const clientName = requests.map((r) => (r.params?.clientInfo as { name?: string } | undefined)?.name).find((n) => typeof n === "string") ?? null;
  const userId: Id<"users"> | null = key ? await ctx.runMutation(internal.agentAccess.memberForKey, { key, agent: clientName?.slice(0, 40) ?? null }) : null;
  if (!userId) return json(rpcError(null, -32001, "Unknown or missing Relay key. Create one on the Relay connect page."), 401);

  const responses = [];
  for (const req of requests) {
    if (req.id === undefined || req.method.startsWith("notifications/")) continue; // notifications get no response
    try {
      responses.push({ jsonrpc: "2.0", id: req.id, result: await handle(req) });
    } catch (e) {
      responses.push(rpcError(req.id, -32603, (e as Error).message));
    }
  }
  if (responses.length === 0) return new Response(null, { status: 202, headers: CORS });
  return json(Array.isArray(body) ? responses : responses[0]);

  async function handle(req: RpcRequest): Promise<unknown> {
    switch (req.method) {
      case "initialize":
        return {
          protocolVersion: (req.params?.protocolVersion as string) ?? PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "relay", version: "1.0.0" },
          instructions: INSTRUCTIONS,
        };
      case "ping":
        return {};
      case "tools/list":
        return { tools: TOOLS };
      case "tools/call": {
        const name = req.params?.name as string;
        try {
          return await callTool(ctx, userId!, name, (req.params?.arguments ?? {}) as Record<string, unknown>);
        } catch (e) {
          // Only the kind of error is logged. A model or network error can carry the request, which holds memory text.
          if (!(e instanceof ConvexError)) console.error(`Relay tool ${name} failed: ${(e as Error)?.name ?? "error"}`);
          return text(failure(e), true);
        }
      }
      default:
        throw new Error(`Method not found: ${req.method}`);
    }
  }
});

const http = httpRouter();
http.route({ path: "/mcp", method: "POST", handler: mcp });
http.route({ path: "/mcp", method: "OPTIONS", handler: httpAction(async () => new Response(null, { status: 204, headers: CORS })) });
http.route({
  path: "/mcp",
  method: "GET",
  handler: httpAction(async () => new Response("Relay connector: send JSON-RPC with POST", { status: 405, headers: { Allow: "POST", ...CORS } })),
});
export default http;
