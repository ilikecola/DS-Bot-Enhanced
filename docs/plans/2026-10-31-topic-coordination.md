# Topic administration and coordinated work

Date: 2026-10-31

## Problem

Topics isolate teams and workspaces, but an agent has no supported way to create and configure them. Work that belongs to another topic cannot be delegated without breaking isolation, and the existing Performance page does not show live work or the direction of cross-topic calls.

## Decision

Keep one process and one `TopicManager`. Add topic metadata for division of work, scope, and a coordinator. The coordinator is a Main Bot in that topic, defaulting to the first Main Bot. Other Bots ask their own coordinator when another topic needs to participate.

A packaged `skills/ds-bot/SKILL.md` documents the administration flow. It is attached through Capabilities only where needed; it is not an automatic grant to every Bot.

## Administration

`list_topics`, `create_topic`, and `update_topic` manage topic records. `list_bots`, `create_bot`, and `update_bot` accept an optional target `topic`; omitting it preserves the original local behavior. Only a Main Bot may change a topic or configure another topic's Bots. The target runtime validates Bot names, models, and working folders.

Registry version 2 adds `purpose`, `scope`, and optional `coordinatorBotId`. Version 1 records load with empty text and the normal first-Main-Bot fallback. Topic instructions appear in each Bot's prompt; they guide work and do not replace tool or filesystem permissions.

## Coordination

Only the source coordinator can call `delegate_topic`, from its own chat. The target is always the target coordinator, never an arbitrary foreign Session. The source and target runtimes each open a matching local hand-off under one correlation id. The target coordinator can delegate locally; its final response crosses back through `TopicCoordination`, which then resumes the source hand-off. Existing long-message attachments and parent-work aggregation remain in use.

`$DSH_HOME/topics/coordination.json` stores correlation, direction, participants, chain, status, timestamps, a short redacted task summary, and a short sanitized error. It does not store Sessions, credentials, or full task bodies. Named request identities use the existing request receipt mechanism. Active records and the latest 200 closed records are retained.

Statuses are queued, running, waiting, completed, failed, and uncertain. A delivery whose outcome cannot be established after a failure or restart is uncertain rather than automatically repeated. A completing reply has a separate reply id so a restart can distinguish a confirmed response from an uncertain one. Delegation chains may run in either direction independently, but a chain cannot revisit a topic and is limited to eight topics.

Only explicit task text, attachments, and results cross the boundary. Memories, secrets, browser profiles, workspaces, and arbitrary Session reads do not.

## Management interface

Settings > Topics polls `topic-status` while open. It shows topic configuration, coordinator, active Bot summaries, working/waiting/idle state, incoming/outgoing counts, and active or recent calls. Editing uses `topic-update`; the existing sidebar creation form also accepts purpose and scope. Refresh failures remain visible with a retry, and stale responses are ignored after unmount.

## Verification

Unit tests cover registry migration, administration permissions, target validation, idempotency, replies, independent reverse calls, cycles, failures, live status, restart recovery, and management-page retry/edit behavior. The mock smoke adds two real topics and drives both delegation directions through model tool calls. Existing unit, lint, generated-client, and smoke suites remain required.
