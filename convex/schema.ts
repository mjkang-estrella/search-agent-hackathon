import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  EMBEDDING_DIMENSIONS,
  vAudience,
  vBlindCard,
  vCondition,
  vConstraintResult,
  vCounterpartOutcome,
  vDeclineReason,
  vEventKind,
  vEventStatus,
  vEvidenceRef,
  vFetchOutcome,
  vFitCategory,
  vFollowUpStatus,
  vIntentionCard,
  vIntentionStatus,
  vNetworkCard,
  vOptionKind,
  vOrigin,
  vProposalState,
  vRunStage,
  vRunStatus,
  vSearchRound,
  vUpdateKind,
} from "./validators";

export default defineSchema({
  // Everyone who signed in. A user becomes a member when they redeem an invite.
  users: defineTable({
    name: v.optional(v.string()),
    email: v.optional(v.string()),
    image: v.optional(v.string()),
    role: v.optional(v.union(v.literal("admin"), v.literal("member"))),
    joinedAt: v.optional(v.number()),
    inviteId: v.optional(v.id("invites")),
    removedAt: v.optional(v.number()),
    banned: v.optional(v.boolean()), // an admin removed this account, so it stays out even after its data is deleted
    // How readily Relay proposes introductions to this member. See lib/proactiveness.ts.
    proactiveness: v.optional(v.object({ level: v.number(), streak: v.number() })),
    ideasAt: v.optional(v.number()), // last time Relay looked for new ideas in this member's memory
  })
    .index("by_joined", ["joinedAt"])
    .index("by_email", ["email"]),

  // Invite links. Only the hash of the token is stored.
  invites: defineTable({
    tokenHash: v.string(),
    label: v.string(),
    createdBy: v.id("users"),
    maxUses: v.number(),
    uses: v.number(),
    expiresAt: v.union(v.number(), v.null()),
    revokedAt: v.union(v.number(), v.null()),
    createdAt: v.number(),
  }).index("by_token_hash", ["tokenHash"]),

  // The key a member's agent sends with every connector call. Only its hash is stored.
  agentKeys: defineTable({
    userId: v.id("users"),
    keyHash: v.string(),
    hint: v.string(), // last four characters, so the member can tell keys apart
    createdAt: v.number(),
    lastUsedAt: v.union(v.number(), v.null()),
    lastAgent: v.union(v.string(), v.null()),
  })
    .index("by_hash", ["keyHash"])
    .index("by_user", ["userId"]),

  // Where Relay wakes a member's agent. The secret is the key the agent platform issued for its webhook.
  agentWebhooks: defineTable({
    userId: v.id("users"),
    url: v.string(),
    secret: v.union(v.string(), v.null()),
    createdAt: v.number(),
    lastAttemptAt: v.union(v.number(), v.null()),
    lastOk: v.union(v.boolean(), v.null()),
    lastError: v.union(v.string(), v.null()),
  }).index("by_user", ["userId"]),

  // One row per saved memory. The text lives in Supermemory, in the member's own container.
  memories: defineTable({
    userId: v.id("users"),
    title: v.string(),
    source: v.union(v.string(), v.null()), // the agent that saved it, e.g. "Grok"
    supermemoryId: v.union(v.string(), v.null()),
    createdAt: v.number(),
  })
    .index("by_user_created_at", ["userId", "createdAt"])
    .searchIndex("search_title", { searchField: "title", filterFields: ["userId"] }),

  intentions: defineTable({
    userId: v.id("users"),
    memoryId: v.union(v.id("memories"), v.null()),
    status: vIntentionStatus,
    // network: other members' agents may match it. private: public options only.
    audience: vAudience,
    sensitive: v.union(v.string(), v.null()), // category that made it private, set at extraction
    revision: v.number(),
    card: vIntentionCard,
    evidence: v.array(vEvidenceRef),
    questions: v.array(v.string()),
    blockedTerms: v.array(v.string()),
    kind: v.union(v.literal("need"), v.literal("offer")),
    inferred: v.boolean(), // proposed from a passing remark or the profile rather than a stated goal
    basis: v.union(v.string(), v.null()), // for an idea Relay proposed: the profile facts behind it
    // `attempt` names the planning attempt in progress, so a report from an older attempt can be told apart.
    auto: v.object({ state: v.union(v.literal("planning"), v.literal("started"), v.literal("failed")), error: v.union(v.string(), v.null()), attempt: v.optional(v.number()) }),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_memory", ["userId", "memoryId"])
    .index("by_memory", ["memoryId"]),

  // Retrieval facets of matchable intentions. searchKey = "on:<field>" because vector filters cannot AND fields.
  facets: defineTable({
    intentionId: v.id("intentions"),
    userId: v.id("users"),
    field: v.union(v.literal("aim"), v.literal("blocker"), v.literal("contribution")),
    searchKey: v.string(),
    text: v.string(),
    embedding: v.array(v.float64()),
    revision: v.number(),
  })
    .index("by_intention", ["intentionId"])
    .index("by_user", ["userId"])
    .vectorIndex("by_embedding", {
      vectorField: "embedding",
      dimensions: EMBEDDING_DIMENSIONS,
      filterFields: ["searchKey"],
    }),

  solutionPlans: defineTable({
    intentionId: v.id("intentions"),
    revision: v.number(),
    hypotheses: v.array(
      v.object({
        solution: v.string(),
        path: v.union(v.literal("public_resource"), v.literal("member_connection"), v.literal("either")),
        rationale: v.string(),
      }),
    ),
    capabilities: v.array(v.object({ capability: v.string(), rationale: v.string(), memberQuery: v.string() })),
    proposedQueries: v.array(v.string()),
    peopleQueries: v.array(v.string()),
    rejectedQueries: v.array(v.object({ query: v.string(), reason: v.string() })),
    model: v.string(),
    promptVersion: v.string(),
    createdAt: v.number(),
  }).index("by_intention_revision", ["intentionId", "revision"]),

  searchBriefs: defineTable({
    intentionId: v.id("intentions"),
    revision: v.number(),
    planId: v.id("solutionPlans"),
    sharedTopics: v.array(v.string()),
    initialQueries: v.array(v.string()),
    allowExpansion: v.boolean(),
    blockedTerms: v.array(v.string()),
    approvedAt: v.number(),
  }).index("by_intention_revision", ["intentionId", "revision"]),

  runs: defineTable({
    userId: v.id("users"),
    intentionId: v.id("intentions"),
    revision: v.number(),
    briefId: v.id("searchBriefs"),
    stage: vRunStage,
    status: vRunStatus,
    branches: v.object({
      public: v.union(v.literal("pending"), v.literal("running"), v.literal("succeeded"), v.literal("partial"), v.literal("failed")),
      members: v.union(v.literal("pending"), v.literal("running"), v.literal("succeeded"), v.literal("failed"), v.literal("skipped")),
    }),
    followUp: v.object({
      status: vFollowUpStatus,
      question: v.union(v.string(), v.null()),
      affects: v.union(v.string(), v.null()),
      reason: v.union(v.string(), v.null()),
    }),
    more: v.optional(v.object({
      target: v.union(v.literal("people"), v.literal("places")),
      status: v.union(v.literal("running"), v.literal("succeeded"), v.literal("failed")),
      attempt: v.number(),
      added: v.number(),
      startedAt: v.number(),
      error: v.union(v.string(), v.null()),
    })),
    model: v.string(),
    embeddingModel: v.string(),
    promptVersion: v.string(),
    budget: v.object({ searchQueries: v.number(), fetchedPages: v.number(), modelCalls: v.number() }),
    error: v.union(v.string(), v.null()),
    startedAt: v.number(),
    completedAt: v.union(v.number(), v.null()),
  })
    .index("by_user_started_at", ["userId", "startedAt"])
    .index("by_intention_revision", ["intentionId", "revision"]),

  runEvents: defineTable({
    runId: v.id("runs"),
    stage: vRunStage,
    kind: vEventKind,
    status: vEventStatus,
    label: v.string(),
    detail: v.optional(v.any()),
    durationMs: v.union(v.number(), v.null()),
    error: v.union(v.string(), v.null()),
    at: v.number(),
  }).index("by_run", ["runId"]),

  hypotheses: defineTable({
    runId: v.id("runs"),
    kind: v.union(v.literal("solution"), v.literal("capability")),
    text: v.string(),
    rationale: v.string(),
    origin: vOrigin,
    sourceUrl: v.union(v.string(), v.null()),
    memberQuery: v.union(v.string(), v.null()),
    usedInRetrieval: v.boolean(),
  }).index("by_run", ["runId"]),

  sources: defineTable({
    runId: v.id("runs"),
    round: vSearchRound,
    url: v.string(),
    normalizedUrl: v.string(),
    title: v.union(v.string(), v.null()),
    snippet: v.union(v.string(), v.null()),
    hits: v.array(v.object({ provider: v.string(), query: v.string(), rank: v.number() })),
    fetch: vFetchOutcome,
    content: v.union(v.string(), v.null()),
  }).index("by_run", ["runId"]),

  // Public posts by people, found through Telem's social providers. Off unless PEOPLE_SEARCH is "on".
  people: defineTable({
    runId: v.id("runs"),
    platform: v.string(),
    provider: v.string(),
    url: v.string(),
    author: v.union(v.string(), v.null()),
    title: v.string(),
    reason: v.optional(v.string()),
    about: v.optional(v.string()),
    excerpt: v.optional(v.string()),
    evidenceQuote: v.optional(v.string()),
    matchChecked: v.optional(v.boolean()),
    avatarUrl: v.optional(v.string()),
    profileUrl: v.optional(v.string()),
    publishedAt: v.union(v.string(), v.null()),
    query: v.string(),
  }).index("by_run", ["runId"]),

  opportunities: defineTable({
    runId: v.id("runs"),
    sourceId: v.id("sources"),
    round: vSearchRound,
    url: v.string(),
    title: v.string(),
    participationRoute: v.union(v.string(), v.null()),
    conditions: v.array(vCondition),
    fetched: v.boolean(),
  }).index("by_run", ["runId"]),

  // Another member's intention retrieved for a run. The run's owner never sees who it belongs to.
  candidates: defineTable({
    runId: v.id("runs"),
    intentionId: v.id("intentions"),
    userId: v.id("users"), // the other member
    intentionRevision: v.optional(v.number()), // the other member's revision the checks read
    retrievedBy: v.array(v.string()),
    similarity: v.number(), // diagnostic only
    networkCard: vNetworkCard, // projection captured at retrieval time
    requesterCheck: v.union(
      v.null(),
      v.object({ relevant: v.boolean(), reasons: v.array(v.string()), constraintResults: v.array(vConstraintResult) }),
    ),
    counterpart: v.union(
      v.null(),
      v.object({ outcome: vCounterpartOutcome, sharedNote: v.string(), questions: v.array(v.string()) }),
    ),
    status: v.union(v.literal("retrieved"), v.literal("shortlisted"), v.literal("checked"), v.literal("rejected")),
    rejectionReason: v.union(v.string(), v.null()),
  })
    .index("by_run", ["runId"])
    .index("by_user", ["userId"]),

  // What the counterpart's agent concluded for its own member. Shown only to that member, in their proposal.
  counterpartPrivate: defineTable({
    candidateId: v.id("candidates"),
    reasonForMember: v.string(),
  }).index("by_candidate", ["candidateId"]),

  options: defineTable({
    runId: v.id("runs"),
    kind: vOptionKind,
    title: v.string(),
    why: v.string(),
    summary: v.string(),
    fitCategory: vFitCategory,
    constraintResults: v.array(vConstraintResult),
    questions: v.array(v.string()),
    nextStep: v.string(),
    candidateId: v.union(v.id("candidates"), v.null()),
    opportunityId: v.union(v.id("opportunities"), v.null()),
    trace: v.object({
      queries: v.array(v.string()),
      sourceUrls: v.array(v.string()),
      conditionLabels: v.array(v.string()),
      inferredCapabilities: v.array(v.string()),
    }),
    rank: v.number(),
    excluded: v.boolean(),
    excludedReason: v.union(v.string(), v.null()),
  }).index("by_run", ["runId"]),

  // A proposed introduction between two members. `first` hears about it first; `second` hears only if first accepts.
  proposals: defineTable({
    pairKey: v.string(), // the two user ids, sorted and joined, so a pair is proposed once
    firstId: v.id("users"),
    secondId: v.id("users"),
    firstIntentionId: v.id("intentions"),
    secondIntentionId: v.id("intentions"),
    runId: v.id("runs"),
    candidateId: v.id("candidates"),
    fit: vFitCategory,
    forFirst: vBlindCard,
    forSecond: vBlindCard,
    state: vProposalState,
    secondAskedAt: v.union(v.number(), v.null()), // when the first member said yes and the second was asked
    declinedBy: v.union(v.id("users"), v.null()),
    declineReason: v.union(vDeclineReason, v.null()),
    conversationId: v.union(v.id("conversations"), v.null()),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(), // deadline for whoever is being asked now
  })
    .index("by_pair", ["pairKey"])
    .index("by_first_state", ["firstId", "state"])
    .index("by_second_state", ["secondId", "state"])
    .index("by_state_expires_at", ["state", "expiresAt"]),

  // A pair Relay would have proposed but held back because a member's proactiveness level had no room.
  heldMatches: defineTable({
    pairKey: v.string(),
    runId: v.id("runs"),
    candidateId: v.id("candidates"),
    optionId: v.id("options"),
    waitingOn: v.array(v.id("users")),
    // The two members, so one member's held matches can be read without scanning everyone's.
    a: v.optional(v.id("users")),
    b: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_pair", ["pairKey"])
    .index("by_a", ["a"])
    .index("by_b", ["b"])
    .index("by_created_at", ["createdAt"]),

  conversations: defineTable({
    proposalId: v.id("proposals"),
    pairKey: v.string(),
    createdAt: v.number(),
    lastMessageAt: v.union(v.number(), v.null()),
    closedBy: v.union(v.id("users"), v.null()), // set when either member blocks the other
  }).index("by_pair", ["pairKey"]),

  conversationMembers: defineTable({
    conversationId: v.id("conversations"),
    userId: v.id("users"),
    otherId: v.id("users"),
    lastReadAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_conversation_user", ["conversationId", "userId"]),

  messages: defineTable({
    conversationId: v.id("conversations"),
    senderId: v.id("users"),
    text: v.string(),
    createdAt: v.number(),
  })
    .index("by_conversation_created_at", ["conversationId", "createdAt"])
    .index("by_sender_created_at", ["senderId", "createdAt"]),

  // A block removes the pair from matching and closes their conversation.
  blocks: defineTable({
    blockerId: v.id("users"),
    blockedId: v.id("users"),
    pairKey: v.string(),
    createdAt: v.number(),
  })
    .index("by_pair", ["pairKey"])
    .index("by_blocker", ["blockerId"])
    .index("by_blocked", ["blockedId"]),

  reports: defineTable({
    reporterId: v.id("users"),
    reportedId: v.id("users"),
    conversationId: v.id("conversations"),
    reason: v.string(),
    createdAt: v.number(),
    resolvedAt: v.union(v.number(), v.null()),
    resolvedBy: v.union(v.id("users"), v.null()),
  })
    .index("by_resolved_at", ["resolvedAt"])
    .index("by_reporter", ["reporterId"])
    .index("by_reported", ["reportedId"]),

  // Things a member's agent has not yet picked up. A webhook wakes the agent; the agent then calls get_updates.
  updates: defineTable({
    userId: v.id("users"),
    kind: vUpdateKind,
    proposalId: v.union(v.id("proposals"), v.null()),
    conversationId: v.union(v.id("conversations"), v.null()),
    summary: v.string(), // safe to send to the member's own agent: no other member's name before both accept
    createdAt: v.number(),
    seenAt: v.union(v.number(), v.null()),
  })
    .index("by_user_seen_at", ["userId", "seenAt"])
    .index("by_proposal", ["proposalId"])
    .index("by_conversation", ["conversationId"]),

  // One row per webhook wake that is waiting or retrying, so a burst of updates sends one wake.
  wakes: defineTable({
    userId: v.id("users"),
    attempts: v.number(),
    createdAt: v.number(),
  }).index("by_user", ["userId"]),
});
