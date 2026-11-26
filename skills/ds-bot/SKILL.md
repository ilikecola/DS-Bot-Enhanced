---
name: ds-bot-topic-admin
description: Create and configure DS Bot topics, set their division of work and scope, configure Bots in a chosen topic, and delegate work through topic coordinators. Use when the user asks for topic or cross-topic Bot administration.
---

# DS Bot topic administration

Use the actual DS Bot tools. Do not edit `registry.json`, a topic `state.json`, or files under `DSH_HOME` directly.

## Permissions and boundaries

- Creating or changing topics and configuring Bots requires a Main Bot.
- Only the current topic coordinator can call `delegate_topic`. Another Bot must send a self-contained request to its coordinator with `message_bot`.
- A topic coordinator is always a Main Bot in that topic. Omitting a coordinator uses the first Main Bot.
- Each topic keeps separate Sessions, memories, secrets, browser profiles, and workspaces. Never read another topic's files or credentials while configuring or delegating.
- Purpose and scope are instructions for the topic's Bots, not a replacement for filesystem or tool permissions.
- Never print or request an API key, token, password, or cookie in chat.

## Discover before changing

1. Call `list_topics` to get exact topic slugs, purposes, scopes, and coordinators.
2. Call `list_bots` with `topic` to inspect that topic's current Bots. Avoid duplicate names and check the coordinator's current status.
3. Reuse an existing suitable topic or Bot instead of creating duplicates.

Example:

```json
{"topic":"research"}
```

Use that object as the arguments to `list_bots`.

## Create a topic

Call `create_topic` with an immutable lowercase slug, a display name, and clear responsibilities:

```json
{
  "slug": "market-research",
  "name": "Market Research",
  "purpose": "Collect and compare current market evidence",
  "scope": "Public market and competitor research. Do not implement production changes or access private customer data."
}
```

A new topic starts with its own Main Bot. Do not choose `coordinatorBotId` during creation because the team does not exist yet.

## Configure a topic

Call `update_topic` with `slug` and only the fields that should change. Text fields are replacements, not patches appended to old instructions.

```json
{
  "slug": "market-research",
  "purpose": "Find and summarize verified market evidence",
  "scope": "Work only on public research and source-backed summaries.",
  "coordinator": "BOT_ID_FROM_LIST_BOTS"
}
```

Use an empty `coordinator` string to restore the first Main Bot. The chosen Bot id must belong to a Main Bot in the target topic.

## Create or update a Bot in a chosen topic

Pass `topic` explicitly. Give each Bot a distinct name, a short role label, and concrete instructions that fit the topic scope.

```json
{
  "topic": "market-research",
  "name": "Researcher",
  "role": "Research",
  "instructions": "Find current public sources, compare conflicting evidence, and report dated source links. Do not invent unavailable facts."
}
```

Use these arguments with `create_bot`. Only pass `model`, `effort`, `work_dir`, or `avatar` when the user requested them. The target topic validates working folders again; never use a source-topic path to bypass isolation.

For `update_bot`, also pass the current Bot name:

```json
{
  "topic": "market-research",
  "bot": "Researcher",
  "instructions": "Find current public sources and produce concise evidence tables with dated links."
}
```

## Delegate work between topics

First confirm that the current Bot is the source topic coordinator. Call `delegate_topic` with the exact target slug and a self-contained task. The target coordinator decides which Bot executes it.

```json
{
  "topic": "market-research",
  "message": "Compare the three products described below using current public sources. Return a concise table with dated links. Product descriptions: ...",
  "request_id": "product-comparison-2026-10-31-v1"
}
```

- Include all necessary context in `message`; the target cannot see this conversation or its local files.
- Use a stable, unique `request_id` for a logical request. Repeating the same id with identical content returns the original receipt instead of sending another task.
- Never reuse an id for different content. If the result is `uncertain`, do not retry automatically: ask the user to check the Topics management page first.
- After a successful call, end the turn. The result arrives automatically as a later message; do not wait, poll, or send status echoes.
- To send work in the reverse direction, let the other topic coordinator make its own `delegate_topic` call. Do not create a circular delegation chain.

## Verify and report

Use `list_topics` and `list_bots` again after configuration changes. Report the exact topic slug and Bot names changed. For delegated work, report the request id and that delivery occurred; do not claim the task finished until its reply arrives.
