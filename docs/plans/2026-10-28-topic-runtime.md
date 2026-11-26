# Single-process topic runtimes and unified performance

Date: 2026-10-28

## Problem

A standard DS Bot instance owns one team per `DSH_HOME`. Running separate topics requires separate processes and ports, which makes a single management UI impossible without a proxy. The deployment needs one DSH Web process, one listener, and topic-scoped Bot teams, memories, secrets, and workspaces. DSH itself must remain unmodified.

## Decision

Build `TopicManager` inside this independent ds-bot repository. It creates one original DS Bot runtime per topic in the same process. A single main `DSH_HOME` holds a topic registry and per-topic data; there is no per-topic listener, process, or systemd unit.

The manager adds a routing layer rather than changing the Bot, group, memory, or Session implementations. It deduplicates tools, prompt sections, projections, and fetch routes. Every Session is assigned to its runtime at creation and re-indexed after loads and saves. Tool calls, model streams, prompt sections, and HTTP requests execute in the matching runtime.

Topic state lives at `$DSH_HOME/topics/<slug>/bot`; shared and private work folders live at `$DSH_HOME/topics/<slug>/workspaces/`. Group Sessions use `workspaces/shared` by default and may select only a folder inside it. A Bot's private Session uses its configured private folder and never supplies the fallback for a group. Legacy group folders outside the shared workspace are cleared on their next use, and existing group Sessions move to a fresh shared-workspace part without moving old files. Only the current topic's work tree is exempted from the DSH-data guard. Another topic's work tree remains forbidden.

Bot approvals use the plugin's cards in both group and private chats. A user may allow one tool for the current Session: the plugin keeps an in-memory grant keyed by Bot, DSH Session and `toolName`, then answers later matching requests with DSH's ordinary `allowed-once` outcome. Arguments may differ, but another Bot, Session, tool or topic still asks. Grants never change permission presets or durable state, and expire at a new Session part or process restart. DSH and ordinary non-Bot Sessions retain their native approval handling.

## Interface

The sidebar provides topic selection, creation, and display-name renaming. Slugs are immutable after creation and are validated against traversal, reserved names, repeated separators, and duplicates. Switching forces a fresh state pull, clears transient panels, and opens the new topic's Chief. Existing Bot, group, memory, and settings components continue to operate within the selected runtime.

## Performance

The Performance settings page has four views: overall, API, topic, and Bot. `dsh-usage-vendor-stats` supplies whole-instance and provider/model token aggregates. Public `sessionStats` projections supply `llmMs`, `ttftMs`, `ttftSteps`, `decodeMs`, and `decodeTokens` for each runtime and Bot. All parts of a Bot and its hidden group Sessions are included once. Ordinary DSH Sessions outside Bot teams are included in the overall aggregate.

TTFT and decode are measured values. The displayed prefill value is `max(llmMs - decodeMs, 0)` and is explicitly labeled as an estimate that includes queue, network, and harness overhead. It is not represented as a provider/kernel prefill measurement.

## Integration

`@anweat/dsh-browser` supplies browser automation and per-Session BrowserContexts. `dsh-usage-vendor-stats` supplies aggregate usage data. `dsh-auth-gate` supplies persistent account login. These projects remain unmodified and are not vendored into this repository.

## Verification

- Upstream unit, build, lint, and Web smoke suites must stay green.
- Two temporary topics share one process and one port but have independent Chiefs, Bots, groups, state, memories, secrets, and workspaces.
- Tool and prompt registrations do not increase when a topic is added.
- Arbitrary cross-topic messages, references, and work folders are rejected. The separate coordinator-mediated `delegate_topic` flow carries only explicit tasks and results, with correlation, idempotency, cycle checks, and no access to another topic's Sessions or workspaces.
- Browser actions are exercised against real local/public pages with the mock model, without model API keys.
- Performance fixtures verify overall, API-adjacent, topic, Bot, and ordinary-Session aggregation without double counting.
- Authentication works from the clean URL after a systemd restart; no journal token is required for normal use.

## Upgrade policy

The upstream DS Bot baseline is committed separately from the topic changes. Upstream updates are merged explicitly and re-tested. A linked install must not be replaced by the plugin's one-click updater.
