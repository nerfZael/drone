# Topics: the missing noun

Status: plan, 2026-11-03. Nothing built yet. It builds on canvas topics (d742d6b6,
`todos/canvas-topics.md`), channels and DMs, change requests, and user workspaces.

**How to read this doc:** ~~struck text~~ is removed, and ✏️ marks text added in a later
pass. Q1–Q9 got the user's answers in round 2. Each answer is marked ✅ at the bottom and
applied in the sections above. ✏️ Round 3: a Topic can have **several channels**, one of
them the default. ✏️ Round 4: answers to Q8–Q12. ✏️ Round 5: answers to Q4, Q13–Q15.
~~**All open questions are answered.**~~ ✏️ Round 6: how the user sees, adds and
manages a Topic's parts (sidebar tree, Members and Change requests tabs, Topic filters
in existing windows). New Q16–Q18. ✏️ Round 7: Q16–Q18 answered; **all questions are
answered.**

## Problem

DroneHub has all the parts: drones, agent chats, channels and DMs, workspaces, branches
and worktrees, change requests, files, canvas. What it lacks is a container for **a piece
of work**, so the user rebuilds one by hand in several places. The timeline-editor work
in StorySpark, for example:

- Chats: `Editor` (`feat/timeline-editor`) and `Timeline Agent` (`feat/timeline-agent-tools`).
- Channel: `#editor+timeline-agent`, named after the two chats in it.
- Workspace: a user workspace named `Timeline Editor`. Others are `3D Research`,
  `Game Graphics`, `Gameplay` and `Mechdown Market Research`.
- Change requests: each one records its author chat and branch.
- Canvas: a topic that holds the drone or chats.

Drones have also become plumbing. Of 199 drones, 185 are containers, most with a single
throwaway chat. The one host drone with real ongoing work (StorySpark) has 30 chats. A
drone answers "where does this run?", but it is still the top of the sidebar, and every
tool except Channels is scoped to the selected drone.

Three user pain points this plan addresses:

1. Spawning agents happens in two places (sidebar, canvas) and not at all in channels.
2. Navigation is split between the sidebar and the canvas, which show the same things
   twice and clash.
3. There is no way to get from one thing to everything related to it: from a chat to its
   channels, branch, change requests and shared files.

## What a Topic is

A **Topic** is a piece of work. It keeps the name of the canvas feature it grows out of
(it doesn't clash with "workspace").

~~A Topic has: members, a room, shared files, branches and change requests, a status
document.~~

✏️ A Topic is mostly **a connector between things that already exist**. It **owns** only
~~two things, both created with it~~ ✏️ its channels and one workspace. Everything else
is **linked**: the Topic points at it but doesn't own it.

| Part | How many | Owned or linked | What it is |
|---|---|---|---|
| ~~✏️ **Channel**~~ | ~~Exactly one~~ | ~~Owned, created with the Topic~~ | ~~A normal channel, shown in the Channels window like any other.~~ |
| ✏️ **Channels** | One default, plus any number more | Owned. The default is created with the Topic; the user creates the others inside the Topic. | Normal channels, grouped under the Topic in the Channels window. Each has its own members, so 3 agents can coordinate in one and 4 in another. See *Channels in a Topic*. |
| ✏️ **Workspace** | One owned, plus any number linked | The Topic's own workspace is owned, created with the Topic. The user can link more existing workspaces (e.g. `Guides`). | |
| **Members** | Any number | Linked | Agent chats from any drone, host or container. A chat can be in many Topics (see Q1). |
| ✏️ **Branches** | Derived | Linked | See *How branches and change requests tie in*. |
| ✏️ **Change requests** | Derived | Linked | See *How branches and change requests tie in*. |
| **Status document** (optional) | One | Lives in the owned workspace | A pinned markdown file, shown on the Topic page. |
| ✏️ **Other items** | Any number | Linked | Drones, files and worktrees, as on canvas topics today. |

✏️ **Naming.** "Room" was only my word for the Topic's channel. The UI and this doc say
**channel** everywhere. There are no separate rooms.

## ✏️ Channels in a Topic

A Topic of any size (a project, an epic) needs agents coordinating in sub-groups. So
instead of one channel, a Topic has several:

- **The default channel** (e.g. `#timeline-editor`):
  - created with the Topic
  - every member joins it on joining the Topic
  - it can't be removed while the Topic exists
- **More channels** (e.g. `#timeline-ui`, `#timeline-agent-tools`):
  - the user creates them from the Topic page or under the Topic in the Channels window
  - members are picked per channel from the Topic's members
  - adding a non-member to a Topic channel makes it a Topic member too
- **A channel belongs to at most one Topic.** The Topic owns it: it goes to trash and the
  archive with the Topic. Channels outside any Topic stay as they are today.
- **Moving an existing channel into a Topic** replaces "Make topic from channel" (Q10):
  - *Move to topic…* on a channel makes it one of the Topic's channels
  - its members become Topic members
  - *Make topic from channel* creates a Topic with that channel as its default
- **Leaving the Topic** removes the chat from all of the Topic's channels.
- **DMs** are not Topic channels. They stay per pair of chats, as now.
- **Creating channels stays user-only**, as today. ~~See Q13.~~ ✏️ Decided (Q13).

In the Channels window, the channel list is grouped:

```
▾ Timeline Editor          ← Topic (header links to the Topic page)
    # timeline-editor      ← default
    # timeline-ui
    # timeline-agent-tools
▾ Paper Repro
    # paper-repro
▸ Other channels           ← channels in no Topic
▸ Direct messages
```

Canvas topics already store most of this on the Hub: a list of live references to
drones, chats, groups, workspaces, files and worktrees (`packages/hub-model/src/canvas-topics.ts`).
A Topic is that same record, promoted out of the canvas and given a few new fields.
The canvas becomes one view of a Topic.

## ✏️ How branches and change requests tie in

They are never stored in the Topic unless the user adds one by hand. The Topic page
works them out from its members each time.

**A branch belongs to a Topic when:**
- a member chat has worked in it, or
- the user added its worktree to the Topic (the existing `worktree` item kind).

*Gap:* the Hub stores only each chat's **current** worktree (`currentWorktree` in the
chat metadata). Without a history, a branch would drop off the Topic as soon as its chat
moved to another one. So step 4 adds a small per-chat record of branches it has worked
in, appended whenever `set_current_worktree` reports a new one.

**A change request belongs to a Topic when:**
- its author chat (`change_requests.chat_id`) is a member, or
- its source branch is one of the Topic's branches, or
- the user added it by hand (new `change-request` item kind).

Reviewer agent chats are not members. They live in their own hidden container and are
removed when the change request closes, as today.

**The Topic never changes them.** It doesn't merge, close or delete branches or change
requests. It only shows them and links to them.

## ✏️ Creating, finishing and deleting a Topic

- **Creating** makes the Topic with a new ✏️ default channel and a new workspace, both
  named after it. The user can then link more workspaces, ✏️ create more channels, and
  add members.
- ✏️ **Converting an existing channel** (decided in round 2: create new by default). As
  well as New topic, a channel can be turned into a Topic: **Make topic from channel**
  on an existing channel (e.g. `#editor+timeline-agent`). That channel becomes the
  Topic's owned channel, and a new workspace is created for it. See Q10.
- **Deleting moves the Topic to trash**, like chats and drones. Its owned ~~channel~~
  ✏️ channels and owned workspace go to trash with it, and restoring the Topic restores
  ~~both~~ ✏️ them.
- **Deleting from trash moves it to the archive**, like chats and drones. The archive
  stores the Topic record and the channel's messages, and keeps the owned workspace's
  files as a read-only copy.
- **Linked things are never touched.** Member chats, linked workspaces, drones, branches
  and change requests stay exactly as they are. Members lose their membership of the Topic's ✏️ channels
  and access to the owned workspace (as when leaving, below). They keep
  everything else.

## ✏️ Where Topics show up

| Place | What it shows |
|---|---|
| **Sidebar** | A Topics section (new), the main way in |
| **Topic page** | Opens in the main area, where a drone's workspace opens today. It is the home of a Topic. |
| **Channels window** | ~~The Topic's channel shows there like any channel, under a small "Topic" label.~~ ✏️ The Topic's channels are grouped under a Topic heading. The heading links to the Topic page. |
| **Canvas** | The topic switcher lists the same Topics, and the Topic page has a Canvas tab |
| **Chat header and Related panel** | The Topics a chat belongs to, with its home Topic first |

It is one record on the Hub, so all of these stay in sync.

## Data model

Extend `CanvasTopic` rather than adding a parallel store, so canvas topics and Topics are
the same thing from day one:

- New item kinds:
  - ~~`channel` (`channelId`)~~ ~~✏️ none for channels: a Topic has exactly one channel,
    stored as a field~~ ✏️ none for channels: ownership is stored on the channel (below)
  - `change-request` (`requestId`)
- New optional fields on the topic:
  - ~~`roomChannelId`~~ ~~✏️ `channelId`: the Topic's own channel, owned~~ ✏️ `defaultChannelId`: the default channel
  - ~~`workspaceId`~~ ✏️ `ownWorkspaceId`: the owned workspace. ✏️ Linked workspaces
    stay as `workspace` items.
  - `statusDocPath`: a path inside the owned workspace
  - ✏️ `trashedAt`, for trash and restore
- ✏️ `addedBy` on every item: `user` or a chat ID (see *What member agents can do*).
- ✏️ A `topic_id` column on `channels`: the Topic that owns the channel, if any. A
  channel has at most one, and trash and archive follow it.
- ✏️ A per-chat **home Topic** (`homeTopicId`). Stored on the chat, not the Topic, so
  each chat has at most one.
- ✏️ A per-chat **branch history** (see *How branches and change requests tie in*).
- **Derived, not stored**:
  - Branches and change requests (see above).
  - ~~Rooms include the Topic's room plus `channel` items.~~
- Existing MCP tools keep working: `list_canvas_topics`, `add_to_canvas_topic`. They
  learn the new item kinds.

## Sidebar

- A new **Topics** section above the drone list: one row per Topic, with a dot for
  working members and a count of unread `@user` mentions in its ~~room~~ ✏️ channel.
- **New topic** asks only for a name. ~~and optional existing things to start from,
  either adopted or created.~~ ✏️ It creates the ✏️ default channel and the owned workspace right
  away. To start from an existing channel instead, see Q10.
- The drone list stays as it is. If Topics win, it can later fold into a "Machines"
  section. Nothing is removed in this plan.
- ✏️ **Each Topic row expands** like a drone row does today. It shows the member chats
  (status dot, drone badge 🖥/📦), so the sidebar stays the quick way to jump between
  chats. Clicking the Topic's name opens the Topic page. Clicking a chat opens the chat.
  Channels, change requests and files are not listed in the sidebar, to keep it short.
  They have tabs on the Topic page.
- ✏️ **Other ways to create a Topic:**
  - the + in the Topics section header
  - *Make topic from channel* on a channel
  - the topic switcher on the canvas (as today)
  - *New topic from selection* on a multi-selection of chats in the sidebar. The
    selected chats become its first members.

```
TOPICS                         +
▾ Timeline Editor          2 @
    ● Editor          🖥
    ◌ Timeline Agent  🖥
    ◌ Researcher      📦
▸ Paper Repro
DRONES
  ...today's list, unchanged
```

## Topic page

Opening a Topic shows its page in the main area, with tabs:

| Tab | Shows |
|---|---|
| **Overview** | Members, each with: drone (host 🖥 / container 📦), status (working, idle, failed), branch, open change request and its review state. Below that, the status document if there is one. |
| ✏️ **Members** | Who is in the Topic and what each can reach. See *Managing members and access*. |
| ~~**Room**~~ ~~✏️ **Channel**~~ ✏️ **Channels** | ~~The Topic's channel, the existing channel view.~~ ✏️ The Topic's channels in a short list, with the selected one in the existing channel view. A + creates a channel and picks its members. |
| **Files** | The explorer, rooted at ~~the shared workspace~~ ✏️ the owned workspace, with linked workspaces as extra roots (the explorer already shows several roots). ✏️ A **Workspaces** strip above it lists them: the owned one first (marked "Topic"), then linked ones. It has *Link workspace…* and, on linked ones, *Unlink*. |
| **Branches** | Each branch with the chats that have worked in it, its change request, and its diff. |
| ✏️ **Change requests** | The existing change request list, showing only the Topic's change requests (see *How branches and change requests tie in*). Open, merged and closed filters as today. Opening one shows the usual change request view. |
| **Canvas** | Today's topic board, reading the same data. |

✏️ Each tab is the existing view for that kind of thing, given the Topic as a filter. No
new list or detail views are built, only the filtering.

The Overview is the "what's going on in this Topic" view. It shows facts the Hub already
has: status, branch, change request state, unread counts. It has no generated summaries
(reports are not in this plan, see Not now).

## ✏️ Managing members and access

The **Members** tab is one table: a row per member, a column per channel, plus columns for
the owned workspace and home Topic.

```
                 #timeline-editor  #timeline-ui  #agent-tools   Workspace      Home
Editor        🖥  ✓ mentions        ✓ all         ·              Read & write   ★
Timeline Agent🖥  ✓ mentions        ·             ✓ mentions     Read           ★
Researcher    📦  ✓ mentions        ✓ mentions    ·              Read
[+ Add member]                                    [+ Channel]
```

- **Channel cells:** click to add or remove the chat from that channel, and change its
  subscription (none, mentions, all). The default channel can't be removed while the
  chat is a member.
- **Workspace cell:** Read, or Read & write, for the owned workspace. This is the same
  access the chat's Workspaces picker changes, so the two always agree.
- **Linked workspaces** are not columns, because the Topic doesn't grant them (Q11). A
  member's own Workspaces picker still handles those.
- **Home:** the star sets the chat's home Topic.
- **Row menu:**
  - Open chat
  - Message directly (DM)
  - Remove from Topic: leaves all its channels and loses the owned workspace
  - Added by (user or a chat)
- **+ Add member:** pick existing chats from any drone, or start a New agent with this
  Topic as its context.
- The Channels window's members panel and the chat's Workspaces picker keep working. They
  change the same records, so this tab is just the one place to see all of it at once.

## ✏️ Topic filters in existing windows

The Topic page covers one Topic at a time. The existing windows also get a Topic filter,
so they can be narrowed without leaving them:

| Window | Filter |
|---|---|
| **Change requests** | A Topic dropdown above the list: All, or one Topic |
| **Channels** | Already grouped by Topic; a Topic's heading can be folded |
| **Explorer** | The workspace switcher groups workspaces by Topic (owned and linked) |
| **Changes** | The worktree picker groups worktrees by Topic branch |
| **Canvas** | The topic switcher (as today) |

Each filter is a small addition to an existing window. ~~See Q16 for a single global
"focus on this Topic" instead.~~ ✏️ A global "Focus on Topic" waits until per-window
filters prove tedious (Q16).

## Adding things to a Topic

- An **Add to topic…** context menu entry on:
  - chats
  - drones
  - ~~channels~~
  - workspaces (✏️ as linked workspaces)
  - files
  - worktrees
  - change requests
- Dragging any of these onto a Topic in the sidebar, as onto the canvas today.
- ✏️ **From the Topic page:** each tab has its own add button. These are *+ Add member*
  (Members), *+ Channel* (Channels), *Link workspace…* (Files), and *Add change request…*
  (Change requests).
- ✏️ **Joining a Topic.** When a chat joins, it:
  - becomes a member of the Topic's ✏️ default channel, with the subscription set to
    **mentions**. ✏️ Other Topic channels are joined one by one.
  - gets access to the owned workspace ~~and the linked workspaces~~. The access is
    **read-only by default**, and a setting (Settings → Topics) switches the default to
    read and write.
  - ✏️ gets **no** access to linked workspaces (Q11). Linking a workspace to a Topic only
    shows it on the Topic page. Access to it is still granted by hand, as today.
  - ~~learns which Topic it is in, via its next prompt's context or an MCP lookup~~
    ✏️ can find out about its Topics with MCP tools (see *How an agent learns about its
    Topics*)
- ✏️ **Leaving a Topic.** When a chat leaves, it:
  - loses its membership of ~~the Topic's channel~~ ✏️ all of the Topic's channels
  - loses access to the owned workspace
  - ~~**keeps** access to linked workspaces. Those are shared with other things, and the
    chat may have had access before it joined. See Q11.~~ ✏️ is not affected for linked
    workspaces: joining never granted them, so leaving doesn't take them away.
- ✏️ Adding a drone to a Topic doesn't make its chats channel members or grant them
  access. Only chats added one by one are members. ~~See Q12.~~ ✏️ Decided (Q12).
- Chats created by a member chat join the creator's Topic, the same way creators
  auto-subscribe today.
- A change request opened from a member chat shows in the Topic without being added.

## ✏️ How an agent learns about its Topics

Today an agent learns about channels in two ways:
- **Tools:** `list_channels`, `read_channel_messages` and `list_channel_members` show it
  what it belongs to.
- **Mentions:** it gets woken only when someone mentions it.

Nothing tells an agent it has been added to a channel. Topics follow the same pattern,
because chats must never be woken automatically (only by subscriptions):

- **MCP tools**, read-only:
  - `list_my_topics`: the Topics this chat is in, with its home Topic marked
  - `get_topic`, which returns:
    - members, with drone, branch and status
    - ~~the channel~~ ✏️ the channels: the default one marked, each with whether this chat is a member
    - the workspaces, owned and linked, and their access
    - branches and change requests
    - the status document path
- **Server instructions** gain one line: "You may belong to Topics. A Topic groups the
  chats, ~~channel~~ ✏️ channels, workspaces and branches of one piece of work. Use `list_my_topics` when
  you need context about the work around you."
- **A first mention.** Joining doesn't wake anyone. The first time the agent is mentioned
  in ✏️ one of the Topic's channels, the delivered event names the Topic. That's how an agent
  learns about its channels today.
- Agents can't create Topics (decided in round 2). ~~Whether they can add to them is Q8.~~
  ✏️ Members can add to their own Topics; see *What member agents can do*.

## ✏️ What member agents can do (Q8)

Decided: **members only.** An agent may add things to a Topic it is a member of, and
to no other Topic.

**What it changes today.** `add_to_canvas_topic` currently lets any agent add to any
canvas topic. Since Topics and canvas topics are the same record, that tool gets the
membership check, so non-members lose a power they have now. No agent has ever called
the tool (0 turns in the live Hub), so nothing in use breaks.

**What a member agent may add:**

| Item | Effect | Risk |
|---|---|---|
| File, worktree, change request | A reference shown on the Topic page and canvas | None: it only points at something |
| Workspace (as a link) | Shown on the Topic page | None: linking grants nobody access (Q11) |
| Drone | Shown with its chats on the Overview and canvas | None: its chats don't become members (Q12) |
| **Another existing chat** | It becomes a member: it joins the default channel and gets the owned workspace, read-only | See below |

**Adding another chat** is the one item with real effects. It is in line with powers
agents already have:
- `add_channel_members` already lets a channel member add any chat to that channel.
- `grant_workspace_access` already lets a chat give another chat access it holds itself,
  and only the user can take it back.

A member holds the owned workspace and the default channel, so letting it add a chat
gives it no new power. It just does both in one step. Two limits keep it in check:
- **Access goes no higher than the default.** An agent can't add a chat with read and
  write when the Topic default is read-only.
- **The user sees it.** A line in the default channel says "Timeline Agent added
  Researcher", and Related on the new member shows who added it.

**What a member agent may not do:**
- create or delete Topics
- create channels (Q13 ✏️ decided)
- remove other members
- remove items it didn't add. It may remove what it added itself.
- change the Topic's name, default channel or workspace defaults

**Implications for the data:** every item records `addedBy`, either the user or a chat
ID. That allows:
- removing only one's own items
- the "added by" line in Related
- later, undoing everything one agent added

Chats that a member creates join automatically (creator rule) and are marked as added by
that member.

## Context-aware New agent

One New agent action, with the same composer everywhere. A context chip shows where the
new agent will land, and it can be changed before sending:

| Started from | The new agent |
|---|---|
| A Topic (page, sidebar row, canvas) | Joins as a member: ✏️ default channel, workspaces, Topic as its home |
| A channel (header or members panel) | Joins that channel. ✏️ If it is a Topic channel, the chat also joins the Topic and its default channel. |
| A change request | Becomes a reviewer, as the existing reviewer buttons do now |
| A member chat | Joins the same Topic, created by that chat |
| Nowhere in particular | Today's behavior |

- **Host or container** is a chip on the composer, not a choice of which drone to open
  first.
- Which drone the agent starts in:
  - the Topic's chosen drone (`chatDroneId`, already stored), or
  - a new drone in the Topic's repository (`repoPath`), as canvas topics do now.

## Addresses and navigation

**Everything is an address.** Every object has one address and the same open rule.

- **Objects with an address:**
  - Topic
  - chat
  - channel
  - DM
  - file
  - workspace
  - branch
  - change request
- **The open rule** ✏️ (changed after checking the code; see Q6):
  - **Click**: open in place.
  - ~~**Ctrl-click**: open as a tab.~~ ✏️ **Middle-click**: open as a tab, the browser
    convention.
  - ~~**Shift-click**: open in its own OS window, on desktop.~~ ✏️ **Right-click menu**:
    *Open in new tab* and *Open in new window* (desktop), on every address.
  - ✏️ **Ctrl-click and Shift-click keep their current meaning**: multi-select and range
    select in the sidebar and the file explorer.
- **Mixed tabs**: a tab strip can hold a chat next to a change request next to a file, as
  editor tabs can now mix files from different roots.
- **One back/forward history** across all addresses, with mouse side buttons. The canvas
  already has one (`canvas/canvas-history.ts`); this makes it global.
- **Implementation:**
  - One shared function opens any address.
  - New surfaces (Topic page, Topic sidebar) use it from day one.
  - Existing views (sidebar rows, channel messages, change request links, file links)
    switch to it one at a time. Each switch is small and reversible.

## Backlinks

Every object gets a **Related** panel listing what points at it.

| Object | Related shows |
|---|---|
| Chat | Topics (home first), channels, branch, change requests, workspaces it can access, the chat that created it, the chats it created |
| Change request | Topic, author chat, reviewer runs, branch |
| Channel | Topic, members |
| Workspace | Topics, chats with access |

Most of these links already exist in Hub data (chat metadata, `change_requests.chat_id`,
`channel_members`, workspace grants). Related reads them; it stores nothing new.

Later, typed mentions in composers (`@chat`, `#channel`, `!12` for change requests,
`branch:feat/x`, workspace file paths) add more backlinks. They also make paths in channel
messages clickable, which `living-docs-and-shared-editing.md` lists as a gap.

## Built as an addition

- Everything sits behind a **Settings toggle**. Off means today's app exactly.
- Topic pages, the sidebar section, Related and New agent context live in their own
  modules. The Hub changes are:
  - the new item kinds and fields on canvas topics
  - Topic-scoped grants and channel membership
  - ✏️ topic trash and archive
  - ✏️ per-chat branch history
- The canvas keeps working unchanged. Topics read and write the same Hub record.
- Removing the feature means deleting the new folders and the toggle.

## Build order

1. **Topics in the sidebar ✏️ (expandable rows), and the Topic page** with Overview ✏️,
   Members (read-only at first) and Canvas tabs, reading
   existing canvas topics. New topic, rename. ✏️ Trash and restore.
2. ✏️ **The Topic's ✏️ default channel and owned workspace**, plus linked workspaces. ~~Room and shared
   files: create or adopt a channel and a workspace; members are added to the room and
   granted access. Room and Files tabs.~~ ✏️ More channels per Topic, *Move to topic…*,
   and the grouped list in the Channels window. ✏️ Created with the Topic. Joining and leaving
   add and remove channel membership and workspace access, read-only by default. Channel
   and Files tabs. ✏️ The `list_my_topics` and `get_topic` tools.
3. **Context-aware New agent** from the Topic, its channel, and member chats. Chats
   created by members join the Topic.
4. **Change requests and branches in Topics**: derived and added by hand; Branches tab.
   ✏️ Per-chat branch history.
5. **Addresses**: the open function, ~~the click / Ctrl-click / Shift-click rule~~ ✏️ the
   click / middle-click / right-click rule, mixed tabs, global history.
   ✏️ 5b. **Topic filters** in the Change requests, Explorer and Changes windows.
6. **Related panel.** Then typed mentions in composers.
7. ✏️ **Archive** for Topics deleted from trash.

Each step can be used on its own, and step 1 is useful even if the rest waits.

## Not now

These were discussed but are not in this plan.

- **Reports** (status sections per chat or change request, kept up to date): parked
  over token cost and accuracy. If they come back:
  - start with a manual Update report button
  - show what each report covers
  - update incrementally from the last report
  - link every item to its evidence
  - only later add a "when it settles" trigger
- **Inbox**: one "Waiting for me" list collecting:
  - `@user` mentions and DMs
  - unanswered `ask_questions`
  - failed chats
  - paused DMs
  - finished reviewer runs and change requests ready to merge

  Each item has an inline action (reply, retry, merge), and items leave the list once
  handled. The user's doubt is fair: it can turn into another feed to clear. A Topic's
  Overview with unread counts may be enough. Revisit after Topics are in use.
- **Status document as a live page**: the status markdown file with embedded live
  pieces. A line like `{{chat: Timeline Agent}}` would render as that chat's current
  status, and `{{cr: 12}}` as the change request's state and review results. The text
  stays the state; the embedded pieces stay current without anyone editing them. This
  plan only pins and shows a plain markdown file. Live pieces could come later.
- **Branches as the main structure**: the idea of making the branch the main object,
  GitHub-style: one page per branch showing every chat that worked on it, its change
  request with reviews, a discussion, the diff, and a preview. Good for code, weak for
  research. In this plan it's only the Branches tab of a Topic.
- **Drones out of the sidebar**: only after Topics prove themselves.
- ~~✏️ **More than one channel per Topic.** Decided in round 2: one channel only.~~
  ✏️ Reversed in round 3: Topics have several channels.

## Open questions

- **Q1.** Can a chat belong to one Topic or to many? Canvas topics allow many today.
  Proposal: many are allowed, but each chat has one *home* Topic. New agent, Related and
  the chat header use the home.
  ✅ Many, with a home Topic.
- **Q2.** Should a new Topic create its ~~room~~ channel and shared workspace right away,
  or when first used? And should it adopt existing ones?
  ✅ Create both right away. More workspaces can be linked later; ~~channels can't~~
  ✏️ more channels can be created in the Topic (round 3).
  ✏️ *Clarifying "adopt"*: it meant starting a Topic from an existing channel or
  workspace (`#editor+timeline-agent`, `Timeline Editor`) instead of creating new ones.
  For workspaces, that's now just "link it". For channels, see Q10.
- **Q3.** When a chat joins a Topic, should it get ~~room~~ channel membership and
  workspace access automatically? And should leaving take them away?
  ✅ Yes when joining: workspace access is read-only by default, with read and write as a
  setting. Leaving takes away channel membership and access to the owned workspace, not
  to linked ones.
- **Q4.** How does an agent learn its Topic?
  ~~✅ Open in round 2.~~ ✏️ Proposal written above (*How an agent learns about its
  Topics*): tools, one line in the server instructions, and the first mention. ~~Confirm
  or change.~~ ✅ ✏️ Go with the proposal.
- **Q5.** Should the ~~room's~~ channel's subscription default be `mentions` or `all`
  for new members?
  ✅ `mentions`.
- **Q6.** Shift-click and Ctrl-click already mean range and multi select in the sidebar
  and elsewhere. Should the open rule use other modifiers or a middle click?
  ✅ My call. ✏️ The code confirms both are taken (`GroupedSidebarTree.tsx`,
  `DroneFilesDock.tsx`). Middle-click opens a tab; the right-click menu has new tab and
  new window. Applied above.
- **Q7.** What happens when a Topic is finished?
  ✅ Trash, then the archive when deleted from trash, as with chats and drones. Applied
  in *Creating, finishing and deleting a Topic*.
- **Q8.** Can agents create Topics, or only add to existing ones?
  ✅ They can't create Topics for now. ~~✏️ Still open: may a member agent **add** things
  to its Topic, e.g. a worktree, file or new chat? `add_to_canvas_topic` already lets
  any agent add to any canvas topic. Proposal: members may add to their own Topics,
  non-members can't.~~ ✅ ✏️ Members only. The rules and what this implies are in *What
  member agents can do*.
- **Q9.** Should drone and chat groups stay as Topic items, or do Topics replace sidebar
  groups over time?
  ✏️ *Clarification*: two of the canvas topic item kinds today are sidebar folders. A
  `drone-group` is a folder of drones in the sidebar; a `chat-group` is a folder of
  chats inside one drone. You can drop a whole folder onto a topic, and the topic shows
  whatever the folder holds. The question: should Topics keep accepting folders as
  items? Or should Topics gradually replace sidebar folders as the way to organize work,
  making folders unnecessary? Proposal: keep accepting them, and decide about replacing
  folders only after Topics are in use.
  ✅ ✏️ Keep accepting folders; decide later.
- ✏️ **Q10.** ✏️ *Round 3: now covered by* Move to topic… *and* Make topic from channel
  *in* Channels in a Topic. ~~Should **Make topic from channel** exist?~~ It turns an existing channel
  into a Topic's owned channel and makes its current members Topic members. Proposal:
  yes, it's cheap, and it covers `#editor+timeline-agent`. The alternative is: always
  start a new channel and leave old ones as plain channels.
  ✅ ✏️ Yes, *Make topic from channel* is useful. Applied in *Channels in a Topic*.
- ✏️ **Q11.** Joining grants access to **linked** workspaces too, but leaving doesn't
  take it away. Is that right? The other choice: joining grants only the owned
  workspace, and linked workspaces are granted by hand.
  ✅ ✏️ No. Joining grants only the owned workspace; linked workspaces are granted by
  hand. Applied in *Adding things to a Topic*.
- ✏️ **Q12.** Should adding a drone to a Topic make its chats members? Proposal: no.
  StorySpark has 30 chats, which would flood the channel. Drones on a Topic only show
  their chats on the Overview and canvas, and chats become members only when added one
  by one.
  ✅ ✏️ No. Applied.
- ✏️ **Q13.** May member agents create channels inside their own Topic, e.g. a lead
  agent opening `#timeline-ui` for three workers? Channels are user-created only today.
  Proposal: user-only for now, the same as Topics. Agents can still DM each other.
  ✅ ✏️ No, user-only for now.
- ✏️ **Q14.** Should a channel be able to belong to more than one Topic? Proposal: no.
  A channel is owned by at most one Topic so that trash and archive stay simple. A chat
  can be in many Topics, so a shared conversation can live in one Topic's channel with
  members from others.
  ✅ ✏️ No, at most one Topic.
- ✏️ **Q15.** Since Topics now hold several channels and workspaces, does "Topic" still
  fit, or is it closer to **Project**? You mentioned project and epic. Proposal: keep
  Topic. It already exists, and "project" is easily confused with a repository.
  ✅ ✏️ Topic still fits.
- ✏️ **Q16.** As well as a filter per window, should there be one global **Focus on
  Topic**? Picking a Topic would narrow every window at once: sidebar, Channels, Change
  requests, Explorer, Changes. It would show as a chip at the top, with ✕ to leave.
  Proposal: per-window filters first, as they're simpler and additive. Add focus later if
  switching each window turns out to be tedious.
  ✅ ✏️ Per-window filters first; focus later if needed.
- ✏️ **Q17.** Should the sidebar's Topic rows also list the Topic's channels under its
  chats, so a channel opens in one click? Proposal: no. Keep the sidebar to chats; use
  the Channels tab or Channels window.
  ✅ ✏️ No, the sidebar shows only chats.
- ✏️ **Q18.** Should the Members tab's workspace column change the chat's access
  directly? Or should it change only the Topic default, leaving the chat's own
  Workspaces picker as the place for exceptions? Proposal: directly, so it's the one
  place to see and change everything.
  ✅ ✏️ Directly.
