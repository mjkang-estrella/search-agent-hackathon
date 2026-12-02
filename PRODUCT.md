# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Relay is a consumer product for people who already talk to a personal agent, such as Grok. A member wants help with something or has something to offer, and does not know who to ask. They join through an invite link, sign in with Google or GitHub, and connect their agent once.

The member meets Relay mostly through their agent. The agent saves memories, describes a proposed introduction, and passes back a yes or a no. The site is where the member reads the board, answers proposals, and chats with a connection.

One admin creates invites, removes members, and reads reports. The admin has no say over matches.

## Product Purpose

Relay turns what a member tells their agent into intentions and finds ways to act on each one. The LLM proposes ways forward and the counterpart capabilities that could help. Telem retrieves public evidence: projects, services, listings, open requests, communities, and events. Convex searches other members' intentions. When two members fit, Relay proposes an introduction to both. They chat after both accept.

Success is an intention the member makes progress on through a discovered opportunity or an accepted introduction.

## Positioning

A profile describes a person. An intention describes what would make a connection useful right now. Relay matches complementary intentions, checks the fit from both sides, and asks each member before sharing who they are. The member does not search or write a request. Their agent already knows what they need.

## Operating Context

The pool is small and invite-only. Every member is in one pool, and there are no communities. Most proposals reach a member inside a conversation with their agent. A wake webhook lets the agent speak first when a proposal arrives. Relay sends no email.

The site has a landing page for signed-out visitors and these member pages: the board, the inbox, chat, Connect, and Settings. The admin also has an Admin page.

## Capabilities and Constraints

- Stack: Next.js, TypeScript, Convex, Supermemory, Telem AI, OpenAI, and shadcn/ui components.
- Connecting an agent is the member's standing consent. There is no approval step per memory or per intention.
- Memory text lives only in Supermemory, one container per member. Convex holds titles, intentions, proposals, and chat. Model prompts and outputs are not stored.
- Sensitive topics, such as health, money trouble, and legal matters, stay out of member matching. Relay still searches the public web for them.
- A proposal never names the other member. The member on the need side answers first. Names and chat open only after both accept.
- Relay decides which matches to propose. No person reviews a match.
- Proactiveness sets how often Relay proposes to a member. It has five levels and learns from the member's answers. The member can change or pause it at any time.
- Names, contact details, and private excerpts stay out of public search queries.
- Missing facts stay unknown. Constraint results use meets, conflicts, and unknown. There are no compatibility percentages.
- A public page never establishes a person's willingness to connect.
- A member can delete a memory or the whole account. A member can block or report a connection.
- People search through Telem's social providers is off by default.
- There is no billing. A daily limit on saved memories caps spending.

## Evidence on Hand

- A local run with stand-in OpenAI, Telem, and Supermemory servers took two members from saved memories to one blind proposal, two accepts, and a chat link.
- No testimonials, customers, usage numbers, or measured match quality exist yet. Do not invent them.

## Product Principles

1. The agent is the main way in. The site supports it.
2. Nobody learns who the other member is until both say yes.
3. Show the source of every claim: inference, public evidence, or a member's intention.
4. An unknown stays unknown. A hard conflict removes an option.
5. Relay asks less when a member declines and more when they accept.
6. One engine for any intention: personal, professional, creative, or community.

## Accessibility & Inclusion

No product-specific requirement was set. Follow WCAG 2.2 AA as the baseline. Every screen must work at phone width and at laptop width.
