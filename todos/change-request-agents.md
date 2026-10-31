# Change request agents

Status: planned and built 2026-10-31 on `feat/cr-agents` (worktree `../drone-cr-agents`).

## Ask

- Settings → **Change requests** tab where you define agents: a name and an initial message.
- On a change request, see every defined agent and start one with a click. Each start is a new
  agent chat. Any agent can be started many times.
- All agent chats of one CR run in **one** container drone, made on the first start. It is hidden
  from the sidebar and deleted when the CR is merged or closed.
- The chats can read the CR and comment on it. They cannot merge, close, land or edit it.
- The container has the branches it needs to investigate the CR properly.

## What already exists and is reused

- **Hidden drones**: workflows already create child drones tagged `workflowChild`. The sidebar,
  MCP `list_drones`, group views and the drone count skip them, but the drone can still be
  selected and its chats opened. CR agent drones get their own tag (`changeRequestAgents`) and one
  shared check, `isHiddenDroneEntry` / `isHiddenDrone`, replaces the workflow-only checks.
- **Drone creation**: the same local `POST /api/drones` + `publish` + wait-until-real sequence the
  workflow gateway uses, with `repoPath` = the CR's repository, so the container starts with a
  clone of the host repository.
- **Moving commits into a container**: `ChangeRequestReviewStore.sendCommitToCheckout` (bundles
  from the Hub's review store, only commits the container lacks). The squash candidate is built
  the same way review workspaces build it (`prepareChangeRequestCandidate` + `commit-tree`).
- **Chat permissions**: chat principals already carry `changeRequestCreate/Merge/Publish`. Agent
  chats get all three off, plus a new reviewer restriction (below).
- **Lifecycle events**: `change_request.merged` / `change_request.closed` outbox events trigger
  cleanup.

## Design

### Agent definitions (Settings → Change requests)

`{ id, name, initialMessage, agent, model }`. `agent` is one of the CLI agents that run in a
container (Claude Code, Codex, OpenCode, Cursor, Pi; default Claude Code). `model` is optional;
blank uses the agent's default. Stored in the Hub database (scope `change-request-agents`), so
every device sees the same list. Hub-wide, not per repository (can be split later).

### Starting an agent on a CR

`POST /api/change-requests/:n/agents/runs { agentId }` records a run as `starting` and returns at
once. The rest runs in the background, and the CR page shows its progress:

1. **Drone** — find the CR's agent drone by its tag, or create it: container, `repoPath` = CR
   repository, name `cr-<n>-agents`, tagged `changeRequestAgents: { requestId, requestNumber }`.
   Creation is single-flight per CR, so clicking three agents quickly makes one container.
2. **Git context** — in the drone's repository (`/work/repo`):
   - `cr/<n>/destination`: the destination tip, freshly fetched (origin or checkout).
   - `cr/<n>/source`: the captured source head, with the author's real commit history.
   - `cr/<n>/merged`: what landing would produce (destination + the CR squashed), when it merges
     cleanly.
   These are refreshed on every start, so a later start sees the latest revision.
3. **Worktree per chat** — `git worktree add --detach /work/cr-<n>/<run>` at `cr/<n>/merged` (or
   at `cr/<n>/source` when the CR conflicts). Parallel agents and later starts never move each
   other's files. The chat's default working directory is set to it, so follow-up messages you
   type also run there, and it is reported as the chat's current worktree.
4. **Chat** — a new chat named after the agent (`Security review`, `Security review 2`, …) with the
   agent and model from the definition, then the first message is queued.

First message = the definition's initial message, followed by a Hub-written context block: CR
number and title, source and destination, revision, the worktree path, the three branches with
the `git diff`/`git log` commands to use, and the DroneHub tools (`get_change_request`,
`get_change_request_diff`, `list_change_request_comments`, `comment_on_change_request`).

### Permissions of agent chats

The chat entry carries `changeRequestAgent: { requestId, requestNumber, runId }`. For such chats
the DroneHub MCP authorizer allows, among change-request tools, only the read tools and the comment
tools (comment, resolve thread, edit/delete own comment), and comments only on their own CR.
`update_change_request`, `update_change_request_from_review`, create, close, revert, land, merge
and publish are refused. Everything else follows the normal chat defaults (read everywhere,
write/execute only its own drone).

They also cannot message other chats or make chats and drones (so they can't get a chat that may merge to do it):
`send_message`, `answer_questions`, `send_channel_message`, `add_channel_members`, `emit_custom_event`, `create_chat`,
`clone_chat`, `create_drone` and `clone_drone` are refused. Findings go in comments.

### CR page

An **Agents** section on the Overview tab of open CRs: one button per defined agent ("Start"),
and the list of runs on this CR (agent, revision, status, error, "Open chat"). Clicking a run
opens its chat like any chat; the hidden drone is selectable but never listed in the sidebar.
Merged/closed CRs show past runs as ended.

### Cleanup

- `change_request.merged` / `.closed` → delete the CR's agent drone (container and volume) and
  mark its runs `ended`.
- At Hub start, delete any CR agent drone whose CR is no longer open (covers events missed while
  the Hub was down).
- If you delete the drone yourself, the next start creates a new one.

## Not in this version

- Per-repository agent lists, model picker UI (model is a text field), native/Blip agents.
- Automatic re-review on new revisions, or notifications when an agent finishes (subscriptions
  can do this later).
- Host-runtime agent drones.

## Build order

1. Server: hidden-drone helper + tag; client `isHiddenDrone`.
2. Server: agent store (definitions + runs), service (launch, git context, cleanup), routes.
3. Chat default cwd + MCP reviewer restriction.
4. Client: settings tab, CR Agents section, API client.
5. Tests: store, authorizer restriction, git-context command sequence; tsc; UI check on an
   isolated Hub.

## Built (2026-10-31, uncommitted in ../drone-cr-agents)

Everything above, plus what the live run showed:

- Codex agent chats start with approvals off (`approvalPolicy: 'none'`); with "ask" they stalled on
  their first `git diff`. Pi was dropped: the Drone Hub MCP preset doesn't serve it, so it couldn't comment.
- Agents need the Drone Hub server enabled in Settings → MCP for their agent kind, like any chat.
- Runs whose container is gone (deleted by hand) report `ended`.
- A request merged or closed while an agent is starting: the launch stops at its next step, never revives
  the ended run, and cleans up again afterwards (the close event may have run before the container was tagged).
- Chat comment authors are labelled `<chat> · <drone>`, and a request's own agents just `<chat>`
  (was `<drone uuid>/<chat>`).
- Opening a hidden drone's chat from a link failed for workflow children and CR agents alike: the
  selection state and the current-drone lookup only knew sidebar drones. Both now fall back to all drones.

### CR UI pass (same branch)

- List: state icon, inline Markdown titles, author + branch chips, signal pills, comment count,
  compact `N files +a −d`, whole row clickable with hover. Replaces the flat list's no-icon/no-hover choice
  pinned in `unified-request-list.test.tsx` (from 7ec9d89b, no recorded reason); PR list shares it.
- Comments: avatar, author name opens the chat (and its drone), "Agent" tag, long bodies collapse
  (`CollapsibleMarkdown`, now with `resolveImageSrc`), file:line chip, plain-text collapsed previews.
- Agents section: compact card, newest four runs, "Show all".
- Checkout labels use the request drone's name instead of its id.

Live check: isolated Hub, real container, Codex gpt-6-sol: two simultaneous starts shared one container,
the agent posted general + line comments, closing the CR deleted the container and ended the runs.
