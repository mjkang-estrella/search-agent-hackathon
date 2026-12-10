# Relay

**Your agents know you best. Why can't you find someone you need by searching others' agents?**

Relay introduces people through the agents they already use. A member connects their agent once. The agent tells Relay what the member wants and what they can offer. Relay finds another member who fits and proposes an introduction to both. Names are shared only after both say yes.

```text
Agent saves a memory → Relay finds intentions → Web search and member matching → Blind proposal → Both accept → Chat
```

This repo is the Relay app. The stack is Next.js, TypeScript, Convex, Supermemory, Telem AI, and OpenAI. Convex hosts the backend and sign-in. Vercel hosts the site.

The [architecture reference](docs/architecture.md) describes the modules, the data, and the proposal states. [PRODUCT.md](PRODUCT.md) describes the users and the product rules. [DESIGN.md](DESIGN.md) describes the UI.

## How it works

1. **Join.** Relay is invite-only. A person opens an invite link and signs in with Google or GitHub.
2. **Connect an agent.** The member creates a key on the Connect page. They add Relay's MCP server and the [Relay skill](public/relay-skill/SKILL.md) to their agent, for example Grok.
3. **The agent saves memories.** The agent calls `save_memory` when the member mentions a goal, a problem, a skill, or a spare resource. Connecting the agent is the member's consent. Relay asks for no approval per memory.
4. **Relay finds intentions.** An intention has an aim, a blocker, and a possible contribution. Sensitive topics, such as health or money trouble, stay out of member matching.
5. **Relay looks for ways forward.** Telem searches the public web. Convex searches other members' intentions. An agent for each side checks that the match suits that member.
6. **Relay proposes.** A proposal describes the other member's intention and why the two fit. It never names them. The member on the need side answers first. The other member is asked only after that yes.
7. **Both accept.** Each member gets the other's name and a chat on the Relay site.

Relay reaches a member through their agent. When a proposal, a connection, or a chat message arrives, Relay calls the agent's wake webhook. The agent then calls `get_updates` and tells the member. Without a webhook, the agent picks up news at the start of the next conversation.

## What Relay stores, and where

| Data | Store |
| --- | --- |
| The text of each memory | Supermemory, one container per member |
| Memory titles, intentions, search results, proposals, chat | Convex |
| Agent keys and invite links | Convex, as SHA-256 hashes |

Model prompts and outputs are not stored, and neither are quotes from a memory. A member can delete a memory or their whole account in Settings. Deleting the account removes their container in Supermemory and what other members' searches hold about them.

## Proposals and proactiveness

Relay decides which matches to propose. No person reviews a match. Each pair of members is proposed at most once, and a proposal expires after 7 days without an answer.

Each member has a proactiveness level that sets how often Relay proposes.

| Level | What Relay proposes |
| --- | --- |
| Paused | Nothing until the member resumes |
| Rarely | Strong matches, one at a time |
| Balanced (default) | Strong matches, up to three waiting for an answer |
| Often | Strong and possible matches, up to six waiting |
| Everything | Every match that passes both checks |

The level moves at once when the member asks for more or fewer, or when they pause or resume. It moves one step after two accepts or two declines in a row. Answers alone never reach Everything or Paused. Those levels require an explicit ask. A match that the level blocks is held, and Relay proposes it when the level allows.

## The connector

The MCP server is at `<CONVEX_SITE_URL>/mcp`. The agent sends the member's key as a Bearer token. An agent that only accepts a URL can send the key as `?key=`.

| Tool | Purpose |
| --- | --- |
| `save_memory` | Save something the member wants, struggles with, or can offer |
| `get_updates` | Get proposals that wait for an answer, new connections, and unread chats |
| `respond_to_proposal` | Pass on the member's yes or no |
| `set_proactiveness` | Ask for more or fewer proposals, pause, or resume |
| `set_wake_webhook` | Tell Relay which HTTPS URL wakes the agent |
| `list_memories` | List saved memory titles and their intentions |

## Prerequisites

- Node.js 20.9 or newer, and npm
- A Convex account and CLI access through `npx convex`
- Google and GitHub OAuth apps for sign-in
- API keys for OpenAI, Telem, and Supermemory

## Run it locally

1. Run `npm install`.
2. Run `npx convex dev`. On first run it creates a deployment and writes `.env.local`.
3. Create a Google OAuth client of type "Web application". Add `<CONVEX_SITE_URL>/oauth/google/callback` as an authorized redirect URI.
4. Create a GitHub OAuth app. Set its callback URL to `<CONVEX_SITE_URL>/oauth/github/callback`.
5. Set the environment variables in the table below with `npx convex env set <NAME> <value>`. Convex refuses to deploy until the four `AUTH_*_CLIENT_*` variables are set.
6. Run `npm run dev` and open http://localhost:3000.
7. Sign in with an email listed in `RELAY_ADMIN_EMAILS`. That account becomes an admin and a member without an invite. Create invite links for everyone else on the Admin page.

For a local deployment, `<CONVEX_SITE_URL>` is `http://127.0.0.1:3211`.

### Environment variables

Set these variables on the Convex deployment.

| Variable | Required | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | Yes | Intention extraction, matching checks, and embeddings |
| `TELEM_API_KEY` | Yes | Public web search and page fetching |
| `SUPERMEMORY_API_KEY` | Yes | Memory text storage |
| `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | Yes | Google sign-in |
| `AUTH_GITHUB_CLIENT_ID`, `AUTH_GITHUB_CLIENT_SECRET` | Yes | GitHub sign-in |
| `APP_URL` | Yes | The site's origin. Invite links, chat links, and the skill link use it. |
| `RELAY_ADMIN_EMAILS` | Yes | Emails that become admins on sign-in, separated by commas |
| `AUTH_REDIRECT_ORIGINS` | No | Origins a provider may send people back to, separated by commas. The default is `http://localhost:3000`. |
| `OPENAI_MODEL` | No | The default is `gpt-5.4-mini`. |
| `DAILY_MEMORY_LIMIT` | No | Memories one member can save per day. The default is 40. This limit caps spending. |
| `PEOPLE_SEARCH` | No | Set to `on` to search public posts by people through Telem's social providers. The default is off. |
| `RUN_DEADLINE_MS` | No | Time limit for one discovery run. The default is 300000. |
| `TELEM_BASE_URL` | No | Override Telem's API base URL. |
| `SUPERMEMORY_BASE_URL` | No | Override Supermemory's API base URL. The default is `https://api.supermemory.ai`. |

The Next.js app reads `NEXT_PUBLIC_CONVEX_URL` from `.env.local`.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Next.js app on http://localhost:3000 |
| `npm run build` | Production Next.js build |
| `npm start` | Serve the production build |
| `npm test` | Convex function tests in `tests/` and the people-card tests in `scripts/people.test.tsx` |
| `npm run lint` | ESLint |
| `npx tsc --noEmit` | Typecheck |

Keep `npx convex dev` running beside `npm run dev` while you work locally.

## Limits of this version

- Relay sends no email. A member without a wake webhook hears news only when they talk to their agent or open the site.
- Admins create invites, remove members, and read reports. They cannot see or change matches. Admin access follows `RELAY_ADMIN_EMAILS`: adding an email takes effect at that person's next sign-in, and removing one takes effect at once.
- Before each wake, Relay looks up the webhook's address through Cloudflare's DNS over HTTPS, so the webhook's hostname is sent to Cloudflare.
- A person who signs in with Google and with GitHub under the same verified email is one member.
- Relay keeps no email for a deleted account. A removed member who deletes their account and then signs in through the other provider gets a new account. They still need an invite to join.
- There is no billing. `DAILY_MEMORY_LIMIT` is the only spending control.
