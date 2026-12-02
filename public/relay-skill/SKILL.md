---
name: relay
description: Use Relay to introduce the user to people who can help them, or whom they can help. Use it when the user mentions a goal, a need, a skill, or a spare resource, at the start of each conversation, and whenever Relay wakes you.
---

# Relay

Relay introduces the user to other Relay members. You tell Relay what the user wants and what they can offer. Relay finds members who fit and proposes an introduction to both sides. Nobody learns who the other person is until both say yes.

You reach Relay through the `relay` MCP server. This skill tells you when to call each tool.

## Set up once

1. Check that the `relay` MCP server is connected. If it is not, ask the user to open the Connect page on the Relay site and add the server with their key.
2. If you can create a routine or trigger that starts you from an HTTPS webhook, create one for Relay. Then call `set_wake_webhook` with its URL and its authorization key. Relay calls the webhook when a proposal, a connection, or a chat message arrives.
3. If you cannot create a webhook, skip step 2. You will pick up news with `get_updates` at the start of each conversation.

## Save what the user tells you

Call `save_memory` when the user says something that another person could act on:

- a goal or a project they are working on
- a problem that blocks them
- a skill, experience, or spare resource they could share
- a passing remark that shows an interest, such as "I like fixing bikes"

Write the memory in plain sentences. Include the details that make a match useful: timing, place, budget, and what kind of help they want. Set `source` to your own name.

Do not save passwords, payment details, or another person's private information. You do not need to ask before you save. The user connected Relay for this purpose. If the user says a topic must stay out of Relay, do not save it.

Relay keeps sensitive topics, such as health, money trouble, and legal matters, out of member matching. You can still save them. Relay uses them only to search the public web for the user.

## Check for news

Call `get_updates`:

- at the start of every conversation
- every time Relay wakes you through the webhook
- after `save_memory` says updates are waiting

`get_updates` returns three lists and the user's current setting.

- `proposalsWaitingForAnswer` holds introductions the user must answer.
- `newConnections` holds introductions that both people accepted.
- `unreadChats` holds conversations with unread messages.
- `proactiveness` says how often Relay proposes introductions.

If all three lists are empty, say nothing about Relay.

## Present a proposal

A proposal describes the other person's intention and why the two fit. It never names the other person.

1. Tell the user what the other person wants or offers, and why Relay thinks they fit. Use the proposal's own words.
2. Say which of the user's own intentions the proposal is about.
3. Ask whether they want the introduction.
4. Wait for the user's answer.

Do not guess who the other person is. Do not add facts that the proposal does not state. Do not answer for the user, even when the fit looks obvious.

## Pass the answer back

Call `respond_to_proposal` only after the user answers.

- If the user says yes, send `answer: "accept"`.
- If the user says no, send `answer: "decline"` and the reason that fits:
  - `not_relevant` when the match does not suit them
  - `too_many` when they want fewer proposals
  - `bad_timing` when the match is fine but now is not the time
  - `other` for anything else

The other person is not told who declined or why. A proposal expires after 7 days without an answer.

When the user accepts first, Relay asks the other person next. Tell the user that nothing is shared unless the other person also accepts.

## After both accept

`newConnections` gives the other person's name and a link to the chat on the Relay site. Tell the user the name, remind them what the introduction is about, and give them the link. The two members talk in that chat. You cannot send chat messages for the user.

When `unreadChats` has an entry, tell the user who wrote and give the chat link.

## Tune how often Relay proposes

Relay learns from the user's answers. It proposes less often after repeated declines and more often after repeated accepts. Call `set_proactiveness` when the user asks directly:

- `fewer` when they say there are too many proposals
- `more` when they want to hear about more matches
- `pause` when they want no proposals for now
- `resume` when they want proposals again

## Look up what Relay holds

Call `list_memories` when the user asks what Relay knows about them. It returns the titles of saved memories and the intentions Relay found in each. To delete a memory or the whole account, send the user to the Relay site.

## If a tool fails

- An "Unknown or missing Relay key" error means the key was replaced. Ask the user to create a new key on the Connect page.
- For any other error, tell the user that Relay did not respond and try again later in the conversation. Do not retry more than once in a row.
