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

Admins are the emails in `RELAY_ADMIN_EMAILS`. `requireAdmin` guards invites, the member list, removals, and reports. It checks the list on every call, so an email taken off the list loses admin access at once.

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
2. A model task extracts intentions from the text. The member's Supermemory profile is background for that task. Convex keeps the memory's title and the intentions. It does not keep the text or the quotes the model took from it. If extraction fails, Relay deletes the document from Supermemory.
3. An intention marked `sensitive` gets a private audience. A private intention is searched on the public web but never matched with a member. An edit is checked again across every field another member could read.
4. `indexIntention` embeds the aim, the blocker, and the contribution as facets. `autoDiscover` starts a run.
5. The run plans solutions, then searches Telem and retrieves member facets at the same time. Retrieval excludes the member's own facets. It rechecks status, audience, membership, pause, and blocks for each hit. The card it takes from each hit has emails, links, handles, phone numbers, the member's name, and their blocked terms removed.
6. A requester-side model task checks each shortlisted candidate. A counterpart-side task then checks the match for the other member. The note and questions that task writes are stored without the other member's identifiers, and a question that repeats a private constraint is dropped. The follow-up decision reads only each member's outcome, never what their agent wrote. The ranking prompt does not name members.
7. The run ranks public options and member options. On completion it calls `matchmaker.proposeFromRun`.

Each stage saves its output before the next stage starts. A watchdog fails a run that passes `RUN_DEADLINE_MS` plus two minutes. Each planning attempt has a ten-minute deadline. A scheduled check marks an attempt that never reported back as failed, so the board offers the search again. A failure from an older attempt is ignored.

Planning and a run take a while, and the member can delete the memory or the account in the meantime. Each write checks first. A plan is kept only if its intention still exists at the same revision. A run's rows are written only while the run exists. A member who left since retrieval or ranking is not written into another member's run. A planning or indexing job for an older revision changes nothing about the current one. Every connector call checks membership again, because the account can end after the key was checked.

Model tasks run with `saveMessages: "none"` and no thread, so the Agent component stores no prompt or output.

## Proposals

`matchmaker.consider` decides what happens to each member option. It proposes the match, holds it, or skips it. A match is held when a member's proactiveness level does not allow it now, which includes a member who paused. `releaseHeld` reconsiders held matches when a level rises or a member resumes. It also runs for both members whenever a proposal is answered, expires, or is withdrawn, because either of them may have a free place.

A proposal takes one place for each of its two members from the moment it is created. The second member's place is reserved while the first member decides, so several first members who accept at once cannot push the second member past their limit. A match is skipped when either member edited their intention after the two agents checked it.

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

A proposal holds two blind cards, one per member. A card describes the other member's intention and the reason for the fit. It holds no name, picture, or contact detail. `matching.hideIdentifiers` removes those from every field of the card, including text the two agents wrote.

The board and the run page follow the same rule. A run shows that a member was found. It describes that member only once a proposal about them has reached the viewer, and then only with the text of the viewer's blind card. The title, summary, questions, and notes the search wrote about that member are never sent to the browser. The run log records how many members were retrieved and checked. It never records who they are or what they are working on. A query the outbound guard blocks is not recorded, because it can hold a member's title. The log gives only the kind of reason.

An answer after the deadline closes the proposal as `expired`, even if the hourly job has not run yet. A member can accept a proposal that was already waiting when they paused. If the second member paused or lowered their level before the first member accepted, the proposal is withdrawn and the second member is not asked.

An answer is a proactiveness signal. Two accepts in a row raise the level by one, up to Often. Two declines in a row lower the level by one, down to Rarely. A decline for "too many" lowers the level at once. A decline for bad timing changes nothing. No answer before the deadline counts as a decline.

## Reaching the member

`delivery.notify` writes an `updates` row for the member. One `wakes` row covers a burst of updates. The `wake` action sends a POST to the member's webhook with up to ten one-line summaries and an instruction to call `get_updates`. The request carries the webhook's secret as a Bearer token, does not follow redirects, and times out after 10 seconds. Relay retries after 1 minute and after 10 minutes, then stops.

`safeWebhookUrl` accepts only a public HTTPS URL. Before each call, `wake` also looks up the addresses behind the name through Cloudflare's DNS over HTTPS and refuses a private, link-local, carrier-grade NAT, or reserved address. The lookup and the call are separate requests, so a name that changes its answer between them is not caught.

An update that arrives while a wake call is open does not start a second wake. When the call returns, `wakeResult` compares the newest unseen update with the one the call covered, and wakes the agent again if a later one exists.

The agent calls `get_updates`. It returns proposals that wait for an answer, new connections, unread chats, and the proactiveness level. The call marks those updates as seen.

## Chat

A conversation is created when a proposal reaches `connected`. Both members read and write on the Relay site. A message is at most 4,000 characters, and a member can send 30 messages per minute. A new message creates one update per conversation until the other member reads it.

A member can block or report the other member. A report also blocks. A blocked pair is never matched again. Nobody can send a message to a member who left or was removed.

## Deletion

- Deleting a memory removes its intentions, facets, and runs in Convex and its document in Supermemory. Open proposals built on those intentions are withdrawn.
- Deleting an account removes the member's intentions, runs, memories, proposals, conversations, updates, and agent key. It removes what other members hold about them: the copies of their card in other members' runs, their agent's notes, the options built on those, held matches, updates, blocks in both directions, and reports by or about them. It deletes the member's Supermemory container and revokes their sessions. An empty user row remains, because Convex Auth still maps the provider account to it.
- Deletion clears the Supermemory container first. If that call fails, nothing has changed and the member can try again from Settings. The account is then marked as gone, the container is cleared a second time to catch a memory saved in between, and the Convex rows are deleted in steps.
- Anyone signed in can delete their account, including a removed member. A deletion that fails partway can be run again. Someone who is signed in but not a member finds the delete action on the invite screen.
- When an admin removes a member, Relay signs them out, their intentions leave matching, and their open proposals are withdrawn. The account stays removed even if its owner then deletes it.

## Scheduled work

| Job | Schedule | Work |
| --- | --- | --- |
| `matchmaker.expire` | Hourly | Expires proposals past their deadline |
| `ideas.sweep` | Daily at 09:00 UTC | Suggests up to two intentions for a member whose profile has at least three facts |

## Tests

`npm test` runs the suites in `tests/` on `convex-test` with Node's test runner. The suites cover proactiveness rules, proposal states, what a member can see before a proposal reaches them, access checks, chat, wake delivery, and account deletion. `tests/fakeAuth` stands in for the auth component so a test can sign in as a member.
