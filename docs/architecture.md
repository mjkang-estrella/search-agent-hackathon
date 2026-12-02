# Architecture

This reference describes how Relay works at this commit: the modules, the stored data, the discovery run, and the proposal states. The [README](../README.md) covers setup and environment variables.

## Parts

| Part | Role |
| --- | --- |
| Next.js app on Vercel | The landing page, the board, the inbox, chat, Connect, Settings, and Admin |
| Convex | Functions, the database, vector search, scheduled work, sign-in, and the MCP endpoint |
| Supermemory | The text of each memory, in one container per member named `relay_user_<userId>` |
| Telem | Public web search and page fetching |
| OpenAI | Structured model tasks and embeddings |
| The member's agent | Saves memories, tells the member about proposals, and passes back answers |

## Who can call what

Every member-owned row has a `userId`. A public Convex function takes no owner argument. It reads the member from the session with `requireMember` in `convex/members.ts`. A signed-in user who has not redeemed an invite is not a member and gets an error.

The MCP endpoint in `convex/http.ts` has no session. It looks up the member from the agent key and then calls internal functions with that `userId`. Relay stores only the SHA-256 hash of a key.

Admins are the emails in `RELAY_ADMIN_EMAILS`. `requireAdmin` guards invites, the member list, removals, and reports.

## Modules

| File | Owns |
| --- | --- |
| `convex/auth.ts` | Google and GitHub sign-in, and the user row |
| `convex/members.ts` | Membership checks, invites, the member list, and proactiveness changes |
| `convex/agentAccess.ts` | The agent key and the wake webhook |
| `convex/http.ts` | The MCP server and its six tools |
| `convex/agentView.ts` | What `get_updates` returns to an agent |
| `convex/supermemory.ts` | Calls to Supermemory |
| `convex/intentions.ts` | Saving a memory, extracting intentions, edits, and the daily limit |
| `convex/discovery.ts` | The discovery run and its stages |
| `convex/telem.ts`, `convex/evidence.ts` | Telem requests, sources, and quote checks |
| `convex/matching.ts` | Facets, vector retrieval, and the two fit checks |
| `convex/matchmaker.ts` | Proposals, answers, held matches, and expiry |
| `convex/delivery.ts` | Updates for a member and the wake call to their agent |
| `convex/chat.ts` | Conversations, messages, blocks, and reports |
| `convex/ideas.ts` | The daily pass that suggests intentions from a member's profile |
| `convex/account.ts` | Deleting a memory, leaving matching, and deleting an account |
| `convex/board.ts` | The board queries |
| `convex/agents.ts` | The two model agents and the embedding call |
| `lib/proactiveness.ts` | The proactiveness levels and how answers move them |
| `lib/rules.ts` | Constraint rules, the webhook URL check, and the sensitive-topic check |
| `lib/contracts.ts` | Shared types and structured-output schemas |

## From a memory to a proposal

1. The agent calls `save_memory`. `ingestMemory` checks the daily limit and stores the text in Supermemory.
2. A model task extracts intentions from the text. The member's Supermemory profile is background for that task. Convex keeps the memory's title and the intentions. It does not keep the text. If extraction fails, Relay deletes the document from Supermemory.
3. An intention marked `sensitive` gets a private audience. A private intention is searched on the public web but never matched with a member.
4. `indexIntention` embeds the aim, the blocker, and the contribution as facets. `autoDiscover` starts a run.
5. The run plans solutions, then searches Telem and retrieves member facets at the same time. Retrieval excludes the member's own facets. It rechecks status, audience, membership, pause, and blocks for each hit.
6. A requester-side model task checks each shortlisted candidate. A counterpart-side task then checks the match for the other member. The ranking prompt does not name members.
7. The run ranks public options and member options. On completion it calls `matchmaker.proposeFromRun`.

Each stage saves its output before the next stage starts. A watchdog fails a run that passes `RUN_DEADLINE_MS` plus two minutes.

Model tasks run with `saveMessages: "none"` and no thread, so the Agent component stores no prompt or output.

## Proposals

`matchmaker.consider` decides what happens to each member option. It proposes the match, holds it, or skips it. A match is held when a member's proactiveness level does not allow it now. `releaseHeld` reconsiders held matches when a level rises or a member resumes.

A pair of members has one `pairKey`. Relay proposes a pair once.

| State | Meaning |
| --- | --- |
| `first_pending` | The first member is asked. The second member sees nothing. |
| `second_pending` | The first member accepted. The second member is asked. |
| `connected` | Both accepted. A conversation exists, and each member sees the other's name. |
| `declined` | One member declined. The other is not told who or why. |
| `expired` | Nobody answered within 7 days. |
| `withdrawn` | An intention behind the proposal changed, or a member left. |

The member whose intention is a need is asked first. When Relay cannot tell a need from an offer, the member who owns the run is asked first.

A proposal holds two blind cards, one per member. A card describes the other member's intention and the reason for the fit. It holds no name, picture, or contact detail.

An answer is a proactiveness signal. Two accepts in a row raise the level by one, up to Often. Two declines in a row lower the level by one, down to Rarely. A decline for "too many" lowers the level at once. A decline for bad timing changes nothing. No answer before the deadline counts as a decline.

## Reaching the member

`delivery.notify` writes an `updates` row for the member. One `wakes` row covers a burst of updates. The `wake` action sends a POST to the member's webhook with up to ten one-line summaries and an instruction to call `get_updates`. The request carries the webhook's secret as a Bearer token, does not follow redirects, and times out after 10 seconds. Relay retries after 1 minute and after 10 minutes, then stops.

`safeWebhookUrl` accepts only a public HTTPS URL.

The agent calls `get_updates`. It returns proposals that wait for an answer, new connections, unread chats, and the proactiveness level. The call marks those updates as seen.

## Chat

A conversation is created when a proposal reaches `connected`. Both members read and write on the Relay site. A message is at most 4,000 characters, and a member can send 30 messages per minute. A new message creates one update per conversation until the other member reads it.

A member can block or report the other member. A report also blocks. A blocked pair is never matched again.

## Deletion

- Deleting a memory removes its intentions, facets, and runs in Convex and its document in Supermemory. Open proposals built on those intentions are withdrawn.
- Deleting an account removes the member's intentions, runs, memories, proposals, conversations, updates, and blocks. It also removes the other member's updates about them. It deletes the member's Supermemory container and revokes their sessions. An empty user row remains, because Convex Auth still maps the provider account to it.
- When an admin removes a member, their intentions leave matching and their open proposals are withdrawn.

## Scheduled work

| Job | Schedule | Work |
| --- | --- | --- |
| `matchmaker.expire` | Hourly | Expires proposals past their deadline |
| `ideas.sweep` | Daily at 09:00 UTC | Suggests up to two intentions for a member whose profile has at least three facts |

## Tests

`npm test` runs the suites in `tests/` on `convex-test` with Node's test runner. The suites cover proactiveness rules, proposal states, access checks, chat, wake delivery, and account deletion. `tests/fakeAuth` stands in for the auth component so a test can sign in as a member.
