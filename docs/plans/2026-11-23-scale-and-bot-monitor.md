# Scalable topic management and Bot monitor

Date: 2026-11-23

## Problem

A large Bot roster makes topic switching and Settings unresponsive. Team aggregates repeatedly scan every room for each Bot, management polls can overlap, sidebar selectors repeat the same room scans, and each topic receives every Session event. The Topics page also omits idle Bots, so there is no single operational view of the whole team.

## Decision

Keep the existing single-process topic model and public DSH APIs. Build a team index once per aggregate, read each distinct Session's performance projection once with bounded concurrency, and share short-lived performance results. Management pages use serial polling and abort obsolete requests.

The sidebar shares a Bot-to-room work index, watches only current-topic Session ids, memoizes rows, and limits projection refreshes to four at a time. Long management lists render only their viewport and overscan after 40 rows.

A lightweight saved-state Session index routes known Session events to one topic. Idle noninitial topics delay full loading until selection, owned work, or an explicit global management read. Active tasks, hand-offs, goals, IM, and connectors keep their topic active at startup. Unknown Agent lifecycle and model-stream events retain the compatibility fallback across already-active topics, without making a cold topic's pending load block native DSH work.

## Bot monitor

Settings > Bot monitor uses the existing authenticated `topic-status` aggregate. It shows all Bots in all topics, including idle Bots, with state, work summary, approval count, blocking code, active background tasks, model, and topic. State, topic, and text filters operate locally. Opening a row selects its topic when necessary and then opens its current conversation.

The page follows DS Headbot's centralized management approach, not its separate-process runtime architecture. No Headbot code, assets, instance lifecycle, or credential handling is imported.

## Verification

- Unit tests cover unique Session reads, bounded concurrency, poll single-flight, cache reuse, virtual ranges, shared work indexes, monitor filtering, and cold-topic event activation.
- The full unit, lint, generated-bundle, and mock smoke suites remain required.
- A synthetic large-roster bench measures API and browser interaction latency without reading production data.
- Web UI checks cover monitor filters, cross-topic navigation, Settings, Performance, Scheduled tasks, and group/shared file behavior.
