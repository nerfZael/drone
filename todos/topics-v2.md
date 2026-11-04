# Topics: the missing noun (v2)

Status: plan, 2026-11-03. Nothing built yet. It builds on canvas topics (d742d6b6,
`todos/canvas-topics.md`), channels and DMs, change requests, and user workspaces.

This is a clean rewrite of `todos/topics.md` (v1, rounds 1–7, all Q1–Q18 answered).
v1 stays next to it for the history of decisions. This version folds in v1's answers,
the review of v1, and one new direction from the user: **members, channels and
workspaces can each be owned or linked.**

**How to read this doc:** later edits will be marked as before: ~~struck text~~ is
removed, ✏️ marks added text. New open questions are Q19–Q24 at the bottom. ✏️ Round 2
of v2: Q19–Q24 answered and applied (joining grants every owned workspace; owned
members default to Read & write). **All questions are answered.**

## ✏️ Build status (2026-11-03, branch feat/topics in ../drone-topics)

Built, steps 1–8, in seven commits after the plan commit. Everything is behind Settings → Topics → Show topics.

| Step | State | Notes |
|---|---|---|
| 1 Sidebar + Topic page | ✅ | Topics section above the drones; Topic page with Overview, Members, Channels, Files, Branches, Change requests, Canvas |
| 2 Full Topics, first half | ✅ | Default channel + workspace, owned/linked members, join/leave effects, grants ledger, channel rule, creator and clone rules, `list_my_topics` / `get_topic`, members-only `add_to_canvas_topic` |
| 3 Full Topics, second half | ✅ | More channels and workspaces, linked workspaces, Move to topic…, Make topic from channel, grouped Channels window, editable Members table, status document |
| 4 New agent + chat chip | ✅ | See deviations |
| 5 Trash and restore | ✅ | Saved channel members, subscriptions and grants come back on restore |
| 6 Branches + change requests | ✅ | Per-chat branch history; branches by repository and name |
| 7 Filters + Related | ✅ | Change requests, Explorer and Changes windows; Related on the chat |
| 8 Archive | ✅ | `archive/topics/<id>`: topic.json, channel messages, workspace files |

**Deviations from this plan:**
- **Ownership is stored in the Topic record** (`owners.chats/channels/workspaces` maps in the canvas topics state), not on
  each channel, workspace and chat. It is one record, changed atomically, with no database migrations. Each thing still
  has at most one owner.
- **Grants**: a ledger (`topics.grants`) keeps, per chat and workspace, what each Topic grants, the chat's own access,
  and what was last applied. A difference from what was applied is taken as a change by hand and becomes the chat's
  own access, so leaving never removes it.
- **Every Topic change goes through the canvas topics store.** After each change the Hub compares members before and
  after and applies joins and leaves from the difference, so the canvas, sidebar, MCP and Topic page all follow the
  same rules.
- **New agent** is a dialog with the composers' own agent, model and access picker, Host/Container and an optional
  name. It starts from the Topic page, the sidebar's Topic menu, a Topic channel's header (it joins that channel too),
  and a member chat (sidebar chat menu, or the chat's row under its Topic: it is made by that chat). A container agent
  joins the Topic when its drone first writes the chat; the Hub keeps that wait (`topics.pending-chats`, one day).
- **The chat header chip** sits in the chat's metadata line (beside Host), with **Related** as a popover next to it.
  Related is also beside a channel (its header), a change request (its header) and a workspace (the Explorer, beside
  the chosen workspace, and the Topic's Files tab): the Topics it is in, and the chats that use it (a workspace's
  chats with their access, a channel's members, a change request's author). Reviewer runs stay in the change
  request's own timeline.
- **Status document** is picked from the markdown files at the top of a Topic workspace (Files tab → Status
  document…), not from the explorer's context menu.
- **Add to topic…** is on sidebar chats, channels, drones, change requests, Explorer files and folders (context
  menu), worktrees (right-click in the Changes worktree picker) and workspaces (right-click in the Explorer's
  workspace switcher). **Dropping on a Topic in the sidebar** takes sidebar chats, drones and folders, and files,
  workspaces and worktrees dragged from the explorers, as the canvas does.
- **Deleting a plain Topic** deletes it at once, as canvas topics always did; only full Topics go to trash.
- **Archived Topics** are listed in Settings → Topics; agents have no tool to read them yet.

## What changed from v1

- **Owned and linked, for all three.** A Topic can own several members, channels and
  workspaces, and link more of each. v1 had owned channels, one owned workspace, and
  only linked members. See *Owned and linked*.
- **One membership rule for Topic channels**, enforced in the channel service, so a chat
  can't get Topic access through the Channels window or `add_channel_members` without the
  Topic membership checks (review gap 1).
- **Grants record the Topic that made them.** Leaving a Topic removes only those, never a
  grant the user made by hand (review gap 2).
- **Read-only isn't a hard boundary for host chats**, which have a shell. Stated, and the
  default access is a new question (review gap 3, Q21).
- **Trash moves out of step 1.** Channels and workspaces have no trash yet, so Topic trash
  is its own step (review gap 4).
- **Plain and full Topics.** Existing canvas topics keep working as they are. Hub rules
  apply only to Topics that own a channel or workspace, not to a client toggle (review
  gap 5).
- Smaller fixes: the created-chat rule, clones and reviewers, branch matching by repo and
  branch, "Members" versus "Also on this Topic", the host/container rule, the status
  document's UI, the chat header, mobile, and a split build order.
- **Addresses, mixed tabs and global history move to their own plan.** They touch the
  dock, which remounts per drone.

## Problem

DroneHub has all the parts: drones, agent chats, channels and DMs, workspaces, branches
and worktrees, change requests, files, canvas. What it lacks is a container for **a piece
of work**, so the user rebuilds one by hand in several places. The timeline-editor work
in StorySpark, for example:

- Chats: `Editor` (`feat/timeline-editor`) and `Timeline Agent` (`feat/timeline-agent-tools`).
- Channel: `#editor+timeline-agent`, named after the two chats in it.
- Workspace: a user workspace named `Timeline Editor`.
- Change requests: each records its author chat and branch.
- Canvas: a topic that holds the drone or chats.

Drones have also become plumbing. Of 199 drones, 185 are containers, most with a single
throwaway chat. A drone answers "where does this run?", but it is still the top of the
sidebar, and every tool except Channels is scoped to the selected drone.

Pain points this plan addresses:

1. Spawning agents happens in two places (sidebar, canvas) and not at all in channels.
2. Navigation is split between the sidebar and the canvas, which show the same things
   twice and clash.
3. There is no way to get from one thing to everything related to it: from a chat to its
   channels, branch, change requests and shared files.

## What a Topic is

A **Topic** is a piece of work: a project, an epic, a research thread. It keeps the name
of the canvas feature it grows out of. A Topic is the canvas topic record, promoted out
of the canvas and given a few new fields; the canvas becomes one view of it.

| Part | Owned | Linked |
|---|---|---|
| **Members** (agent chats) | Yes, any number | Yes, any number |
| **Channels** | One default plus any number more | No: a channel is in at most one Topic (Q14) |
| **Workspaces** | One default plus any number more | Yes, any number |
| **Branches, change requests** | No | Derived from members, or added by hand |
| **Drones, files, worktrees, folders** | No | Yes, as on canvas topics today |
| **Status document** (optional) | A markdown file in an owned workspace | — |

## Owned and linked

The same rule for members, channels and workspaces:

| | Owned | Linked |
|---|---|---|
| **Comes from** | Created in the Topic, or moved into it with *Move to topic…* | Something that already exists, added with *Add to topic…* |
| **How many Topics** | Owned by exactly one Topic | Linked to any number of Topics |
| **Deleting the Topic** | Goes to trash with it, and comes back on restore | Untouched. Linked members only leave. |
| **Leaving** | An owned member can't simply leave. It moves to another Topic or is deleted. | A linked member leaves; nothing else changes. |

**Owned members** are the chats made for this piece of work:
- chats started with New agent from the Topic, or from one of its channels
- chats created by a member while working in the Topic (the creator rule, below)
- existing chats moved in with *Move to topic…*

**Linked members** are existing chats that take part but belong elsewhere, such as a
researcher chat shared by two Topics. They come from *Add to topic…*, *+ Add member →
existing chat*, *New topic from selection*, and the members of a channel converted with
*Make topic from channel*.

An owned member's **home Topic** is its owner, always. A chat that is only linked picks
its home Topic among the Topics it's in (the star in the Members tab).

**Access** is the same for owned and linked members ~~(Q19 proposal)~~ ✏️ (Q19): the same
channels and workspaces. Only the default access level differs (Q21). Otherwise the
difference is lifecycle only: who created it, and what happens when the Topic is deleted.

**Owned workspaces:**
- The **default workspace** is created with the Topic, named after it. It can't be
  removed while the Topic exists.
- **More workspaces** are created from the Files tab (*+ Workspace*), e.g. `Research
  notes` for three of the agents.
- Folders live under `~/drone/topics/<topic>/<workspace>` ~~(Q24 proposal)~~ ✏️ (Q24).
  Renaming the Topic doesn't move them.
- An existing user workspace can be moved in with *Move to topic…*. It keeps its folder.

**Linked workspaces** (e.g. `Guides`) are shown on the Topic page and as extra roots in
its Files tab. The Topic never grants access to them (Q11). Access is still granted by
hand, as today.

**Moving ownership.** *Move to topic…* on a chat, channel or workspace makes it owned by
that Topic. If another Topic owned it, that Topic keeps it as a linked item (a channel
just moves, since channels aren't linked). This is the only way ownership changes.

## Channels in a Topic

- **The default channel** (e.g. `#timeline-editor`):
  - created with the Topic
  - every member joins it on joining the Topic, with subscription **mentions** (Q5)
  - it can't be removed while the Topic exists, and a member can't leave it
- **More channels** (e.g. `#timeline-ui`, `#timeline-agent-tools`):
  - the user creates them from the Topic page, or under the Topic in the Channels window
  - members are picked per channel from the Topic's members
- **One membership rule**, enforced in the channel service: *a Topic channel's members
  are always Topic members.* Every way of adding a chat goes through it: the Channels
  window's members panel, `add_channel_members`, and the Members tab. Adding a non-member
  makes it a linked Topic member, with the same checks as adding a member directly:
  - by the user: allowed
  - by an agent: only if the agent is a member of that Topic, at no more than the
    default access, and with the "X added Y" line in the default channel (see *What
    member agents can do*)
- **A channel belongs to at most one Topic** (Q14). Channels outside any Topic stay as
  they are today.
- *Move to topic…* on a channel makes it one of the Topic's channels. Its members become
  linked members.
- *Make topic from channel* creates a Topic with that channel as its default channel,
  plus a new default workspace. Its members become linked members.
- **Leaving the Topic** removes the chat from all of its channels.
- **DMs** are not Topic channels.
- **Creating channels stays user-only** (Q13).

The Channels window groups the list:

```
▾ Timeline Editor          ← Topic (heading links to the Topic page)
    # timeline-editor      ← default
    # timeline-ui
    # timeline-agent-tools
▾ Paper Repro
    # paper-repro
▸ Other channels           ← channels in no Topic
▸ Direct messages
```

## Access

**Joining a Topic.** A chat that joins, owned or linked:
- joins the default channel (mentions). Other channels are joined one by one.
- ~~gets the **default workspace** at the Topic's default access level. Other owned
  workspaces are granted one by one, like channels (Q20 proposal).~~
- ✏️ gets **every owned workspace** (Q20), at the default level for its kind (Q21):
  - owned members: **Read & write**
  - linked members: **Read**
  - both defaults are settings (Settings → Topics). A workspace created later in the
    Topic is granted to all current members the same way.
- gets **nothing** for linked workspaces (Q11).

**Every grant the Topic makes records the Topic** (`topicId` on the grant). Today grants
store only read/write/execute per target (`chat-agent-workspaces.ts`). With the source:
- leaving a Topic removes only the grants that Topic made
- a grant the user made by hand, or another Topic made, stays in force
- the Members tab and the chat's Workspaces picker show where each grant came from

**Leaving a Topic** (linked members only) removes the chat from the Topic's channels and
removes the Topic's grants. Nothing else changes.

**Read-only is a soft limit for host chats.** Container chats reach host workspaces only
through the DroneHub file tools, so read-only holds for them. Host chats have a shell
(`execute` for host runtime), so they can write to any path on the host anyway. Read-only
keeps the DroneHub file tools from writing; it doesn't stop a host agent's shell. ~~Whether
the default should be Read & write is Q21.~~ ✏️ That's part of why owned members default to
Read & write (Q21).

**Adding a drone** to a Topic doesn't make its chats members or grant them anything (Q12).
Those chats show on the Overview under *Also on this Topic*.

## Plain and full Topics

Existing canvas topics have no channel or workspace. They stay that way: nothing is
created for them automatically.

- A **plain** Topic owns no channel and no workspace. It behaves exactly like a canvas
  topic today: items only, no grants, no channel membership, and `add_to_canvas_topic`
  works as it does now.
- A **full** Topic owns at least one channel or workspace. The membership, creator and
  grant rules apply to it.
- The Hub decides by what the Topic owns, never by the client's Settings toggle. The
  toggle only shows or hides the new UI.
- A plain Topic's page shows **Set up channel and workspace**, which creates the defaults
  and turns its chat items into linked members. Its chats then join the default channel
  and get ~~the default workspace~~ ✏️ the owned workspaces, as on joining.
- **New topic**, from anywhere (sidebar +, canvas switcher, *New topic from selection*),
  creates a full Topic when the toggle is on, and a plain one when it's off.

~~**Removing a chat card from the canvas** (Delete) in a full Topic would mean "remove from
Topic", which also removes channels and access. That is Q22.~~
✏️ **Delete on a chat card** on a full Topic's canvas (Q22):
- **Linked member:** removes it from the Topic (its channels and the Topic's grants),
  with a toast "Removed Researcher from Timeline Editor · Undo". Undo restores the
  channels, subscriptions and grants.
- **Owned member:** Delete does nothing, since removing an owned member means deleting
  or moving the chat. The card's menu offers *Move to topic…* and *Delete chat*.
- **Not a member** (a chat shown through a linked drone): unchanged from today.

## Members, created chats, clones, reviewers

- **Created chats** join the creator's **home Topic** only, as **owned** members, with
  `addedBy` set to the creator. A creator in three Topics doesn't add its new chat to all
  three. A creator with no home Topic changes nothing (today's behavior).
- **Clones** (`clone_chat`, Clone in the UI) join the source chat's home Topic as owned
  members. They don't copy the source's linked memberships.
- **Change request reviewer agents never join.** They live in their own hidden container
  and are removed when the change request closes, as today.

## How branches and change requests tie in

They are derived from members each time, and stored only when added by hand.

**A branch belongs to a Topic when:**
- a member chat has worked in it, or
- the user added its worktree to the Topic (the existing `worktree` item kind).

A branch is always **repository plus branch name**, because names like `main` or
`feat/x` repeat across repos.

The Hub stores only each chat's *current* worktree today. So step 4 adds a small
per-chat **branch history** (repository, branch, first seen), appended whenever
`set_current_worktree` reports a new one. Otherwise a branch would drop off the Topic as
soon as its chat moved on.

**A change request belongs to a Topic when:**
- its author chat is a member, or
- its repository and source branch match one of the Topic's branches, or
- the user added it by hand (new `change-request` item kind).

**The Topic never changes them.** It doesn't merge, close or delete branches or change
requests. It only shows them and links to them.

## Creating and deleting a Topic

- **Creating** makes the Topic with a default channel and a default workspace, both
  named after it.
- **Deleting moves the Topic to trash** (step 5), like chats and drones:
  - Its owned channels are hidden, with their messages kept. Channels have no trash
    today (`DELETE FROM channels` deletes outright), so this is new.
  - Its owned workspaces' folders move into the Hub's trash folder. Removing a user
    workspace today only unregisters it, so this is new too.
  - Its owned members go to chat trash, as deleting them by hand does now. Running ones
    are stopped first. The delete dialog lists them (Q23). ✏️ It has a **Keep chats**
    checkbox: checked, the owned chats stay, as chats in no Topic (or linked members of
    their other Topics), and are not stopped.
  - Linked members leave: they lose the Topic's channels and grants, nothing else.
  - The Hub saves the members' channel memberships, subscriptions and Topic grants at
    delete time, so **restore** puts them back.
- **Deleting from trash moves it to the archive** (step 8): the Topic record, the
  channels' messages, and a read-only copy of the owned workspaces' files. Owned chats
  follow the existing chat archive.
- **Linked things are never touched.**
- Until step 5, deleting a Topic removes only its record, as deleting a canvas topic does
  today. Owned channels and workspaces are kept as plain channels and user workspaces.

## Where Topics show up

| Place | What it shows |
|---|---|
| **Sidebar** | A Topics section, the main way in |
| **Topic page** | Opens in the main area, where a drone's workspace opens today |
| **Channels window** | The Topic's channels grouped under a Topic heading |
| **Canvas** | The topic switcher lists the same Topics; the Topic page has a Canvas tab |
| **Chat header** | The chat's home Topic as a chip (e.g. `▣ Timeline Editor`). Click opens the Topic page. A small `+2` opens a list of its other Topics. Chats in no Topic show nothing. |
| **Related panel** | Every Topic the chat is in, home first (step 7) |

**Mobile:** desktop only for now. All new fields are optional, so mobile ignores them and
keeps working.

## Sidebar

- A **Topics** section above the drone list: one row per Topic, with a dot for working
  members and a count of unread `@user` mentions in its channels.
- **Each Topic row expands** to its members only (status dot, drone badge 🖥/📦), owned
  first, then linked in a fainter style. Channels, change requests and files are not
  listed (Q17); they have tabs on the Topic page.
- Clicking the Topic's name opens the Topic page; clicking a chat opens the chat.
- **Ways to create a Topic:** the + in the section header, *Make topic from channel*,
  the canvas topic switcher, and *New topic from selection* on selected chats.
- The drone list stays as it is. Nothing is removed in this plan.

```
TOPICS                         +
▾ Timeline Editor          2 @
    ● Editor          🖥
    ◌ Timeline Agent  🖥
    ◌ Researcher      📦       ← linked, fainter
▸ Paper Repro
DRONES
  ...today's list, unchanged
```

## Topic page

| Tab | Shows |
|---|---|
| **Overview** | **Members**, each with drone (🖥/📦), status, branch, open change request and its review state, owned or linked. Below it, **Also on this Topic**: chats of linked drones, which aren't members. Then the status document, if there is one. |
| **Members** | Who is in the Topic and what each can reach. See *Managing members and access*. |
| **Channels** | The Topic's channels in a short list, the selected one in the existing channel view. *+ Channel* creates one and picks its members. |
| **Files** | The explorer with the Topic's workspaces as roots. A **Workspaces** strip above lists owned ones first (default marked), then linked. It has *+ Workspace*, *Link workspace…*, and *Unlink* on linked ones. On a markdown file in an owned workspace, the context menu has **Set as status document**. |
| **Branches** | Each branch with the chats that worked in it, its change request, and its diff |
| **Change requests** | The existing list, showing only the Topic's change requests, with the usual filters |
| **Canvas** | Today's topic board, reading the same data |

Each tab is the existing view for that kind of thing, given the Topic as a filter.

**Views that need a selected drone.** Several of today's views are scoped to the selected
drone, and selecting another drone swaps the workspace and closes the canvas. Step 1
checks which views render without one. Channels and the explorer don't need one. The
Branches diff and the change request list may. Any that do need a small change to take
their repo or drone from the Topic instead, before their tab is built.

The Overview shows facts the Hub already has: status, branch, change request state,
unread counts. No generated summaries (see Not now).

## Managing members and access

The **Members** tab is one table: a row per member, a column per channel, a column per
owned workspace, and Home.

```
                    #timeline-editor  #timeline-ui  #agent-tools  Timeline Editor  Research notes  Home
Owned
 Editor          🖥  ✓ mentions        ✓ all         ·             Read & write     Read & write    ★
 Timeline Agent  🖥  ✓ mentions        ·             ✓ mentions    Read & write     Read            ★
Linked
 Researcher      📦  ✓ mentions        ✓ mentions    ·             Read             Read
[+ Add member]                                      [+ Channel]   [+ Workspace]
```

- **Channel cells:** add or remove the chat from that channel, and change its
  subscription (none, mentions, all). The default channel can't be removed.
- **Workspace cells:** none, Read, or Read & write. They change the chat's access
  directly (Q18). A cell that also has a grant from elsewhere (by hand, or another
  Topic) shows a small mark, and removing the Topic's grant leaves that one in place.
- **Linked workspaces** are not columns, because the Topic doesn't grant them (Q11).
- **Home:** the star sets a linked chat's home Topic. Owned chats are always ★ here.
- **Row menu:**
  - Open chat
  - Message directly (DM)
  - Linked: *Remove from Topic* (leaves its channels, loses the Topic's grants)
  - Owned: *Move to topic…*, *Delete chat*
  - Added by (user or a chat)
- **+ Add member:** pick existing chats from any drone (linked), or New agent with this
  Topic as its context (owned).
- The Channels window's members panel and the chat's Workspaces picker keep working. They
  change the same records, under the same membership rule.

## Adding things to a Topic

- **Add to topic…** (links) on chats, drones, workspaces, files, worktrees and change
  requests. **Move to topic…** (owns) on chats, channels and workspaces.
- Dragging any of these onto a Topic in the sidebar links it, as on the canvas today.
- **From the Topic page:** *+ Add member*, *+ Channel*, *+ Workspace*, *Link
  workspace…*, *Add change request…*.
- A change request opened from a member chat shows in the Topic without being added.

## How an agent learns about its Topics

Agents are never woken by Topic changes; only subscriptions wake them.

- **MCP tools**, read-only:
  - `list_my_topics`: the Topics this chat is in, owned or linked, home marked
  - `get_topic`: members (drone, branch, status, owned or linked), channels (default
    marked, whether this chat is in each), workspaces (owned and linked, and this chat's
    access), branches and change requests, and the status document path
- **Server instructions** gain one line: "You may belong to Topics. A Topic groups the
  chats, channels, workspaces and branches of one piece of work. Use `list_my_topics`
  when you need context about the work around you."
- **The first mention** in one of a Topic's channels names the Topic in the delivered
  event.

## What member agents can do (Q8)

**Members only.** An agent may add things to a full Topic it is a member of, and to no
other Topic. `add_to_canvas_topic` gets this check for full Topics. No agent has ever
called it in the live Hub, so nothing in use breaks.

| Item | Effect |
|---|---|
| File, worktree, change request, drone | A reference on the Topic page and canvas |
| Workspace (as a link) | Shown on the Topic page; grants nobody access |
| **Another existing chat** | Becomes a **linked** member: default channel and ~~default workspace~~ ✏️ every owned workspace, at no more than the linked default (Read) |

Adding a chat gives the agent no new power: `add_channel_members` and
`grant_workspace_access` already let it do both, one at a time. The user sees it: a line
in the default channel says "Timeline Agent added Researcher".

**May not:** create or delete Topics, channels or workspaces; move things into a Topic;
remove other members; remove items it didn't add; change the Topic's name, defaults or
access levels.

Every item records `addedBy` (user or a chat ID), for removing one's own items, the
"added by" line, and later undoing everything one agent added.

## Context-aware New agent

One New agent action, with the same composer everywhere. A context chip shows where the
new agent will land and can be changed before sending.

| Started from | The new agent |
|---|---|
| A Topic (page, sidebar row, canvas) | Owned member: default channel, ~~default workspace~~ ✏️ every owned workspace (Read & write), home here |
| A Topic channel | Owned member of that Topic, and joins that channel too |
| A channel in no Topic | Joins that channel, as today's members panel would |
| A change request | A reviewer, as the existing reviewer buttons do now |
| A member chat | Owned member of that chat's home Topic, created by that chat |
| Nowhere in particular | Today's behavior |

**Host or container** is a chip on the composer:
- **Host**: the Topic's host drone (`chatDroneId`). If the Topic has none yet, the
  composer asks once and saves the choice.
- **Container**: a new container drone in the Topic's repository (`repoPath`), as
  canvas topics do now.

## Data model

Extend `CanvasTopic` (`packages/hub-model/src/canvas-topics.ts`) rather than adding a
parallel store:

- **On the Topic:** `defaultChannelId`, `defaultWorkspaceId`, `statusDocPath`,
  `trashedAt` (all optional).
- **Items:** a new `change-request` kind (`requestId`), and `addedBy` on every item.
  Members are `chat` items. Linked workspaces are `workspace` items.
- **Ownership is stored on the owned thing**, so each has at most one owner:
  - `channels.topic_id`
  - `ownerTopicId` on the user workspace record
  - `ownerTopicId` in the chat metadata
- **Owned members are also `chat` items**, and owned workspaces are also `workspace`
  items, so every Topic view reads one item list and asks ownership separately.
- **Per chat:** `homeTopicId` (only for chats owned by no Topic; an owned chat's home is
  its owner), and the branch history.
- **On workspace grants:** `topicId`, the Topic that made the grant, or none.
- **Derived, not stored:** branches and change requests, *Also on this Topic*.
- Existing MCP tools (`list_canvas_topics`, `add_to_canvas_topic`) keep working and
  learn the new item kind.

## Built as an addition

- A **Settings toggle** shows or hides the new UI. Hub rules follow plain or full Topics,
  as above, so nothing changes for existing canvas topics either way.
- Topic pages, the sidebar section, the chat header chip, Related and New agent context
  live in their own modules.
- The canvas keeps working unchanged; Topics read and write the same Hub record.

## Build order

1. **Topics in the sidebar and the Topic page.** Expandable rows; Overview, Members
   (read-only) and Canvas tabs, reading existing canvas topics. New topic, rename,
   delete (record only, as today). Check which views need a selected drone.
2. **Full Topics, first half.** Default channel and default workspace; Set up channel
   and workspace; owned and linked members; joining and leaving; grants with `topicId`;
   the channel membership rule; the creator and clone rules; Channels and Files tabs;
   `list_my_topics`, `get_topic` and the server-instructions line; the Q8 check on
   `add_to_canvas_topic`.
3. **Full Topics, second half.** More owned channels and workspaces; linked workspaces;
   *Move to topic…*; *Make topic from channel*; the grouped Channels window; editable
   Members tab; status document.
4. **Context-aware New agent** and the chat header chip.
5. **Trash and restore** for Topics, with channel trash, workspace trash and the saved
   memberships.
6. **Branches and change requests**: per-chat branch history, Branches and Change
   requests tabs, the `change-request` item kind.
7. **Topic filters** in the Change requests, Explorer and Changes windows; **Related
   panel**. Typed mentions in composers later.
8. **Archive** for Topics deleted from trash.

Each step is usable on its own, and step 1 is useful even if the rest waits.

## Topic as context (2026-11-04)

The Topic page competed with the workspace people actually work in (sidebar, chat at reading width, a big tool
window, terminal below, File and Changes explorers on the right). A Topic is now a context on that workspace instead.

1. **Current Topic.** The Topic you opened a chat or channel from; for a chat opened elsewhere, its home Topic. It
   stays while you move between chats and channels of the same Topic, across drones.
2. **Sidebar.** Under each Topic: its channels (with unread and mention badges), then its agents.
3. **A channel opens in the chat slot**, where an agent chat opens, so the tool windows and terminal stay. The
   Channels window remains for browsing.
4. **File Explorer.** In a Topic, the explorer's roots belong to the Topic, not the drone: the Topic's workspaces,
   plus any you add, in the order and open state you left them. Moving to another drone of the same Topic does not
   change them (with one layout for every drone, nothing in the explorer moves). The open drone's own files stay as
   a root too, since they are that chat's files.
5. **Changes explorer.** Its branch picker lists the Topic members' worktrees.
6. **Change requests and Channels windows** open narrowed to the Topic, with a toggle for everything.
7. **Drone header.** A breadcrumb: Topic › drone › chat.
8. **Topic page is admin:** Overview, Members, Channels; opened from the Topic row. Files, Branches and Change
   requests tabs go, since the workspace windows cover them.

Built 2026-11-04 on feat/topics. Deviations: the breadcrumb is Topic › drone (the chat pane already names the chat);
the Topic's workspace strip (make, link, unlink, status document) moved to the Overview, and the status document is
picked from the Topic's own (default) workspace; worktrees in the Changes picker are the open drone's repository's
only, the current Topic's group first; the hub's topic branches route stays for agents but has no tab.

## Not now

- **Addresses, mixed tabs, global back/forward**: the "everything is an address" idea
  from v1 (click opens in place, middle-click opens a tab, right-click offers new tab
  or window; Ctrl/Shift-click stay selection). It touches the dock layout, which
  remounts per drone; that's why in-dock pinning was deferred. It gets its own plan.
- **Global "Focus on Topic"**: per-window filters first (Q16).
- **Reports**: parked over token cost and accuracy. If they come back: manual Update
  first, show coverage, update incrementally, link evidence, a "when it settles" trigger
  last.
- **Inbox**: a "Waiting for me" list. Revisit after Topics are in use; the Overview with
  unread counts may be enough.
- **Status document as a live page** with embedded `{{chat: …}}` / `{{cr: 12}}` pieces.
  This plan only pins a plain markdown file.
- **Branches as the main structure**: only the Branches tab here.
- **Drones out of the sidebar**: only after Topics prove themselves.
- **Agents creating Topics, channels or workspaces** (Q8, Q13).

## Decisions so far (v1)

Q1 many Topics per chat, one home · Q2 create default channel and workspace right away ·
Q3 joining grants, leaving removes Topic grants only · Q4 tools + instructions line +
first mention · Q5 `mentions` · Q6 middle-click / right-click open rule · Q7 trash then
archive · Q8 members only may add · Q9 keep accepting folders · Q10 Make topic from
channel exists · Q11 linked workspaces never granted · Q12 drones don't make members ·
Q13 channels user-only · Q14 a channel in at most one Topic · Q15 "Topic" fits · Q16
per-window filters first · Q17 sidebar shows chats only · Q18 Members tab edits access
directly.

## Open questions

- **Q19.** Do owned and linked members get the same access? Proposal: yes. Both join the
  default channel and get the default workspace. Owned or linked only decides who
  created the chat, its home Topic, and what happens when the Topic is deleted. The
  other choice: linked members join the default channel but get no workspace until
  granted, like linked workspaces.
  ✅ ✏️ Same access. Applied.
- **Q20.** With several owned workspaces, which does joining grant? Proposal: only the
  default workspace, others per member in the Members tab, the same as channels. The
  other choice: every owned workspace, at the default level.
  ✅ ✏️ Every owned workspace. Applied in *Access*.
- **Q21.** The default access is read-only (v1, Q3). Since host chats can write through
  their shell anyway, and the workspace exists so agents can share files, should the
  default be **Read & write**, with read-only as the setting? Proposal: Read & write for
  owned members, read-only for linked members.
  ✅ ✏️ Owned members default to Read & write; linked stay Read. Both are settings.
- **Q22.** Delete on a chat card on a full Topic's canvas. Proposal: for a linked
  member, it removes the chat from the Topic, with a toast "Removed Researcher from
  Timeline Editor · Undo". For an owned member it does nothing, because removing an
  owned member means deleting or moving the chat; the card's menu offers *Move to
  topic…*. The other choice: Delete only hides the card on the canvas and never
  changes membership.
  ✅ ✏️ The proposal. Applied in *Plain and full Topics*.
- **Q23.** Deleting a Topic sends its **owned chats** to trash with it, stopping running
  ones. Is that right? Proposal: yes, with the delete dialog listing them and a "Keep
  chats" checkbox that turns them into chats in no Topic instead.
  ✅ ✏️ The proposal. Applied.
- **Q24.** Where do owned workspace folders live? Proposal:
  `~/drone/topics/<topic>/<workspace>`, next to the existing `~/drone` workspaces and
  Companion home. Renaming the Topic doesn't move the folder.
  ✅ ✏️ The proposal.

✏️ 2026-11-04 (built on feat/issues): the status document setting is replaced by files at the root of the Topic's
workspace: `index.html` (its page) and `status.md`, shown on the Overview with Page / Status tabs; with neither, the
Overview lists members. See todos/issues.md, "Pages".
