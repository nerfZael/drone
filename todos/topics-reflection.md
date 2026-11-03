# Topics: reflection against recent use

2026-11-03. A step back from `topics-v2.md`: how the Hub has actually been used lately,
and whether the plan is the best next move. The data is from the live `hub.sqlite`
(read-only) and the Claude session logs, mostly 2026-10-27 to 2026-11-03.

## What the usage shows

1. **A piece of work is a few long-lived chats in one host drone.** In the last week,
   almost all prompts went to StorySpark host chats. About a dozen chats got 24+
   prompts (Editor 347, Shot Notes Fix 257, MCP Server 66…). Between 7 and 20 chats were
   prompted on any given day.
2. **A chat is a workstream, not a task.** Chats outlive their features and produce many
   change requests: *Review manager conversation* opened 5 CRs in 35 minutes, *MCP
   Server* 3, *Agent Canvas* 3.
3. **Most of your messages are checks and approvals.** "is this all done?", "yes", "Do
   it", "commit", "Review the changes, fix any issues, then make a commit". Long voice
   messages come at decision points. Many of the Editor chat's turns are background-task
   notifications, not you.
4. **Change requests took off.** 16 CRs in 5 days, 15 merged; 40 reviewer runs (Sol Bugs
   15, Refactor Reviewer 9, Opus Bugs 8, Regression Checker 5, List Changes 3).
5. **Branches are rare.** Only 4 of the 64 chats active since 10-27 have a worktree.
   Most StorySpark chats work in the one main checkout. The Hub's per-turn changed-file
   lists overlap heavily: 115 of the 200 files they mention appear for more than one
   chat. Part of that is likely one shared checkout showing everyone's uncommitted
   changes, which is itself the problem. Editor and Timeline Agent built the same
   media-duration lookup in parallel, and you caught it by hand.
6. **Canvas topics didn't stick.** 3 topics, created 10-26 and 10-27, one empty, none
   since.
7. **Channels are a day old.** 3 channels, 20 messages, all today. In 14 agent messages,
   agents mixed up their own handle twice ("Correction: I'm `@editor`").
8. **The container gauntlet stopped.** Mechdown's reviewer-plus-workers loop (wake turns
   in the hundreds per day) ended around 10-23. That is the workflow the Topics plan fits
   best: many chats, a shared Guides workspace, an orchestrator.
9. **DroneHub itself is built outside the Hub.** 35 of the last 40 Claude sessions on the
   drone repo were the plain CLI; 39 of 40 on StorySpark ran through the Hub.

## What this says about the plan

**Right:**
- Work needs a noun, and a chat is too small for it once two agents share a goal.
- Change requests by author chat: matches how CRs are being made.
- Reusing existing views with a Topic filter, and building it as an addition.

**Concerns:**
- **It organizes, but your biggest pain point was status.** On 11-03 you named it first:
  "knowing the status of every agent or task, what's been done, what they're doing, what
  they deliberately skipped". The plan parked it with reports, over token cost. The usage
  says the same thing: most of your messages are checking and approving.
- **The model is heavier than the work it holds.** Owned and linked for three kinds,
  plain and full Topics, grants that remember their source, trash cascading through
  chats, channels and workspace folders, a membership rule across three entry points, and
  24 questions. Today a piece of work is 2–5 chats, 1–2 channels and one workspace. Most
  of the questions came from the model, not from use. Canvas topics are a warning that
  structure alone doesn't pull use.
- **Derived branches will mostly be empty** while chats share the main checkout, so the
  Branches tab and per-chat branch history won't show much. The real issue under it is
  chats editing the same checkout.
- **The tool isn't used to build itself.** Whatever keeps DroneHub work in the CLI (Hub
  restarts killing turns? speed? the terminal?) is probably a bigger lever than Topics,
  because it's where you'd feel every rough edge first.

## Recommended path

The direction holds; the order should change. Status first, then a lighter Topic, and
the full ownership model only once Topics are in daily use.

**1. "Needs you": status from facts, no summarizer.** Every chat gets one state, computed
from what the Hub already knows:

| State | From |
|---|---|
| Working | a turn is running |
| Needs you | `ask_questions` pending, or the last turn ended with a question or an offer ("Shall I…?") |
| Done, not reviewed | the turn changed files and you haven't opened the chat since |
| Ready to merge | an open CR whose reviewer runs have finished |
| Failed | the last turn failed |

- Shown as the dot on every chat row, and as one list sorted by state. It isn't a feed
  to clear: an item leaves when its state changes. That's the answer to the Inbox doubt.
- **What was done and skipped**, without a summarizer: agents end each turn with a short
  fixed footer (Done / Skipped / Needs you), which the Hub parses and shows under the
  state. It costs a few lines per turn, not a separate model call, and it's the
  structured-result-at-finish idea from earlier. The List Changes reviewer already does
  this for CRs.

**2. Topics, lighter.** Keep v2's direction, but first build:
- a Topic as a named list of chats across drones, in the sidebar, with the Needs-you
  states on its rows
- one channel per Topic, its members kept in step with the Topic's chats
- workspaces: link existing ones, or *Create workspace* on the Topic
- the Topic page: Overview (members with state, open CRs by author chat) and Channel
- `ownerTopicId` stored from day one, so owned and linked can be added without
  migration

Hold back until Topics are in daily use: the Members matrix, extra channels per Topic,
grant provenance, cascading trash, plain and full rules, the Branches tab and branch
history.

**3. Stop chats colliding in one checkout.**
- Warn when two chats change the same file in the same checkout, from the per-turn
  file changes the Hub already records. Show it on both chats and in the Topic.
- Consider one worktree per chat by default for host chats, now that CRs make landing
  branches cheap.

**4. Small fixes from the channel data.**
- Tell each agent its own handle in every delivered channel event, so it stops mixing up
  roles.

**5. Find out what keeps DroneHub work in the CLI**, and fix that before or alongside
Topics.

## Questions

- **R1.** Does status first (Needs you, the turn footer) match what you feel day to day?
  ✅ ✏️ Status can be done separately, later.
- **R2.** Build the lighter Topic first and hold back the rest, or build v2 as written?
  ✅ ✏️ v2 as written.
- **R3.** One worktree per host chat by default, or only the overlap warning?
  ✅ ✏️ Leaning to a worktree per host chat, if agents can be made to stick to it. Not decided.
- **R4.** Why is DroneHub itself built in the CLI rather than in the Hub?
  ✅ ✏️ Testing a change means rebuilding and restarting the Hub, and then the chat that
  built it can't be seen or messaged if something goes wrong.
