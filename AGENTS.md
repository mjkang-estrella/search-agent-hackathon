# Project instructions

Use the pstack skills at https://github.com/cursor/plugins/tree/main/pstack during planning and implementation. Read the relevant skill before applying it. Follow the user's model choices rather than substituting pstack's default providers.

Apply the pstack unslop skill to documentation, implementation notes, and user-facing explanations. Its source is https://github.com/cursor/plugins/blob/main/pstack/skills/unslop/SKILL.md. Use the technical-writing skill for documentation structure and sentences.

The stack is Next.js, TypeScript, Convex, Supermemory, Telem AI, and OpenAI. Convex hosts the backend and sign-in. Vercel hosts the app.

Relay is an agent-first product for consumers. A member connects the agent they already use, such as Grok, through Relay's MCP server (`convex/http.ts`) and the Relay skill (`public/relay-skill/SKILL.md`). The agent saves memories, and each memory starts discovery automatically. The site shows the board, proposals, and chat.

Membership is invite-only, and every member is in one pool. Sign-in is Google or GitHub through Convex Auth v2 (`convex/auth.ts`). There is no guest path and no email. Signed-out visitors see the landing page. Every public Convex function takes its member from the session, never from an argument (`convex/members.ts`).

Connecting an agent is the member's standing consent. Do not add a per-memory or per-intention approval step. Sensitive topics stay out of member matching (`sensitive` on an intention makes it private).

Relay is the matchmaker (`convex/matchmaker.ts`). No person reviews a match. A proposal is blind: it never names the other member. The member on the need side answers first. Names and the chat open only after both accept. Proactiveness (`lib/proactiveness.ts`) sets how often Relay proposes to a member, and it learns from their answers.

Raw memory text lives only in Supermemory, one container per member (`convex/supermemory.ts`). Convex holds titles, intentions, matches, proposals, and chat. Do not store memory text in a Convex table, a log, or the Agent component.

Relay reaches a member through their agent. `convex/delivery.ts` calls the agent's wake webhook, and the agent pulls with `get_updates`. The admin role manages invites, removals, and reports. It has no say over matches.

Keep the UI minimal and direct. Prefer short labels and one clear action over explanatory text. Keep the product general across personal, professional, creative, and community intentions. The LLM proposes solutions and counterpart capabilities. Telem finds public evidence. Convex searches member intentions. Never invent members, public results, or willingness to connect. People search through Telem's social providers is off unless `PEOPLE_SEARCH` is `on`.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
