// A stand-in for the Convex Auth core component in tests. The signed-in identity's subject is the user id.
import { mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";

export const getSession = queryGeneric({
  args: { sessionId: v.string() },
  handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
});

export const listSessions = queryGeneric({
  args: { userId: v.string() },
  handler: async () => [],
});

export const revokeSessions = mutationGeneric({
  args: { sessionIds: v.array(v.string()) },
  handler: async () => [],
});
