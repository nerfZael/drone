# Canvas Topics — Plan

Living doc. ✅ marks a decision taken (2026-10-26). ~~Struck~~ text is an earlier idea that was replaced; the replacement follows it. ✏️ marks something added while building. Open questions are at the bottom.

✏️ **Status (2026-10-26):** all five steps are built in the worktree `../drone-canvas-topics`, branch `feat/canvas-topics`. Nothing is committed yet. See "Build order" for what each step became, and "Decided while building" for the choices made along the way.

✏️ **Review (2026-10-26):** a pass over the whole change fixed these:
- A chat kept by name (pasted before the Hub knew its ID) and the same chat by ID were two items, so Delete left the card.
- In folders: a file pasted inside a folder now goes into that folder. A file deleted there disappears at once. A file dropped into its own folder no longer leaves an item that can't be removed.
- Double-clicking another drone's worktree now opens that drone, so the Changes explorer shows the worktree.
- Errors from the Hub on topic changes are now shown, and topics reload after the event stream reconnects.
- The canvas menu now closes with Escape and when switching boards. It no longer offers a "take off" option that does nothing for a folder's own files.
- Copying only files or worktrees now puts their paths on the system clipboard instead of blanking it.
- The new-file dialog picks a workspace once the list arrives, and starts on the open drone's own files.
- Trash cleans up its info file if the move fails, and dates entries in local time.
- `add_to_canvas_topic` makes a new topic and fills it in one request.
- Moving chats and chat groups out of a group is done one move at a time.

✏️ **Second review (2026-10-26):**
- A drone made by double-clicking inside a drone group is now made in that sidebar group. Double-clicking inside a folder opens New file for that folder.
- A drone group renamed in the sidebar keeps its card on topics (followed by the group's ID). What was added inside the group is still kept under its old path, so it does not follow the rename.
- This device drops the layouts of topics deleted elsewhere, and of a deleted drone's chat groups.
- In the topic menu's search, Enter does nothing until something is typed or picked with the arrow keys. The add heading reads "Add here".
- Holding 2/3/4 can no longer get stuck when the key is let go in a text field.
- The `add_to_canvas_topic` tool says where workspace ids come from (`list_workspaces`, or a drone's id for its container).

✏️ **After trying it (2026-10-26):**
- A chat shown without its drone's card names its drone in the chip under it, with a folder icon before the repository (a repository can share a drone's name).
- File, workspace and worktree cards have no browser tooltip. Only short lines show under them on hover: a group's repository, or a chat group's or worktree's drone. File cards no longer cut their names short.
- Back and forward (mouse side buttons, Backspace / Shift+Backspace, Alt+Left / Alt+Right) step through where the canvas has been in this window: into and out of groups, breadcrumb jumps, boards. On a topic, forward with nothing ahead no longer opens the drone's board.

## What changes underneath

✅ **A topic is a list of references to items**, not a list of drones. Today `CanvasTopic` (`apps/drone-hub/src/droneHub/canvas/use-drone-canvas-store.ts`) holds `droneIds`, and every chat of those drones shows. A reference can point to:

- a drone
- a chat
- a drone group
- a chat group
- a workspace
- a file
- a worktree

✅ **References are live.** A drone that came in with its chats also shows chats made later. A group shows whatever the sidebar group holds now.

✅ **Topics are stored on the Hub**, not in the canvas store on this device. Mobile can then show them, and agents can add things to a topic through MCP, the same way they set chips and settle chats.

✅ **Topics and groups differ like this:** a group *owns* its members, so each member is in one place. A topic *references* items, so an item can be in many topics.

## Search topics

- In the dropdown where it says **New topic**, **Rename topic**, and **Delete topic**, I want to also be able to **search topics**.

✅ Typing filters as soon as the menu opens, and Enter opens the topic.

✅ The same search box also finds things to add: drones, chats, files, worktrees. This answers part of "how do you add things that aren't on screen?"

## Drag drones and chats onto the canvas

- ~~When dragging in a **drone**, ask whether to bring in: just that drone, or the drone with all its chats.~~
- ~~When dragging in a **chat**, ask whether to bring in: just that chat, or the drone as well, but **not its other chats**.~~

✅ There's no question on drop. A plain drop does the usual thing, and **Alt+drop** does the other:

| Dragged | Plain drop | Alt+drop |
|---|---|---|
| Drone | The drone and all its chats (live) | Just the drone |
| Chat | Just the chat | The chat plus its drone, without the drone's other chats |

✅ A drone that came alone shows its chats as **squares** on its card, the same folding the organized board uses. Dragging a square out brings that chat on as a card.

## Delete versus Shift+Delete

- **Delete** removes the item from the canvas only.
- **Shift+Delete** actually deletes it from Drone Hub.
- The same rules should apply to the other kinds of items we add to the canvas.

✅ This replaces the 2026-10-01 rule where Delete on a topic's chat card really deleted the chat. Topics now match Global. The topic's delete handler is `deleteTopicSelection` in `canvas/DroneCanvasDock.tsx`.

✅ The "This drone" board keeps its rule that Delete really deletes, because it has nothing to take a card off.

✅ Shift+Delete always confirms, and the prompt names what will actually happen:

| Item | Shift+Delete |
|---|---|
| Chat, drone | Deletes it, or moves it to the trash, as the delete setting says |
| Drone group, chat group | Deletes the group. Whether its members go too is asked in the same prompt, as the topic delete dialog does today |
| File | Moves it to the trash |
| Worktree | `git worktree remove`, **and deletes its branch** |
| Workspace | Takes it off the Hub. The folder is never deleted |

✅ Shift+Delete on a worktree refuses, or warns with a count, when:
- the branch has commits that aren't merged or pushed anywhere,
- the branch is checked out in another worktree,
- the worktree has uncommitted changes.

Otherwise one key could lose work that exists nowhere else.

## Bring more kinds of things onto the canvas

We have:

- **Drones**, which can have multiple chats.
- **Chats**.
- **Drone groups**, where you can put drones and groups.
- **Chat groups** inside a drone, where you can put chats.
- **Workspaces**, which have files.
- **Files**.
- **Branches and worktrees**, on the host machine or elsewhere.

We should be able to **drag any of these onto the canvas**, the same way we can drag chats.

✅ Each one is a reference kind (see "What changes underneath"). Where each is dragged from:

| Kind | Dragged from |
|---|---|
| Drone, chat, drone group, chat group | Sidebar (`DRONE_DND_MIME`, `DRONE_CHAT_DND_MIME` exist today), Chats window |
| Workspace | Explorer roots column (`ROOT_DRAG_TYPE` exists today), workspace switcher |
| File | File Explorer, editor file tabs (`FILE_TAB_DRAG_TYPE` exists today) |
| Worktree | Changes Explorer worktree picker, and a new worktrees list in the roots column |

## Moving an item versus opening it

- If you're dragging a file or just moving it around, you don't necessarily want it to open.
- We should still be able to open it in the **editor**, and maybe show it in the **workspace file explorer** on the side.

✅ One rule for every kind, which extends what double-clicking a drone card does today (`onNodeDoubleClick` → `openDroneBoard`):

- **Click** selects.
- **Drag** moves and never opens.
- **Double-click** opens or enters:

| Kind | Double-click |
|---|---|
| Chat | Focuses the chat (as today) |
| Drone | Enters the drone's board (as today) |
| Drone group, chat group | Enters the group (see "Groups as navigation") |
| File | Opens it in the editor |
| Workspace | Enters it like a group, showing its files |
| Worktree | Shows it in the Changes Explorer |

✅ "Reveal in Explorer" is a right-click item. It doesn't happen on its own.

✅ Chats already follow this rule, so nothing changes for them.

## Show which branch or worktree a chat uses

- ~~The Drone Hub MCP server has something like **set current worktree**. We should check what that is called.~~ ✅ It's `set_current_worktree` (`apps/drone/src/hub/mcp-worktree-tools.ts`). It stores `currentWorktree` on the chat entry.
- We can use that to keep track of which **branch or worktree each chat uses**.
- ~~We should be able to see that inside the canvas, **maybe through a connection**.~~

✅ Each chat card gets a **chip** with its worktree or branch, in the same row as the other chat chips.

✅ **Lines** from chats to a worktree are drawn only while that worktree is on the board as a card, so a busy board isn't covered in lines.

✅ Agents call `set_current_worktree` only when its description prompts them to, so many chats will report nothing. Making agents report reliably (in the agent prompt) is part of this work.

## Copy, paste, and create things

- The same way you can **copy and paste chats**, or **create a new chat by double-clicking**, we should be able to do the same for files, workspaces, and worktrees or branches.

✅ What paste does for each kind:

| Kind | Paste |
|---|---|
| Worktree | Branches off it: `git worktree add -b <name>-2 <path> <source branch>`, then rename inline the way an "Untitled" chat is |
| File | Copies it next to the original, or into a workspace or folder if pasted on one |
| Workspace | Not in this plan. Copying a whole folder is heavy, and it's unclear what people would expect |

### Creating things that don't exist yet

- ~~Maybe put a **small toolbar in place of the chat composer**.~~ ✅ The composer stays as it is: the canvas composer is always full.
- ~~Maybe use **1, 2, 3, 4** on the keyboard to switch which creation option is the default for double-clicking.~~ ✅ No sticky mode: it's easy to forget which one is on, and then a double-click makes the wrong kind.

✅ Instead:
- Double-click on empty canvas stays **New chat**.
- **Right-click** on empty canvas gives New file, New worktree and New workspace, created where you clicked.
- Optionally, **holding 2/3/4 while double-clicking** makes that kind directly. The key only works while it's held, so there's nothing to forget.

## Groups as navigation inside a topic

- When dragging in a group, you see it **as a group**.
- **Double-clicking a group** takes you inside it, like navigating to a new page inside the topic.
- You can go into **subgroups and sub-subgroups**.
- What is inside depends on whether it is a **drone group or a chat group**: different drones or chats, with branches, files, workspaces, and things like that as well.
- Maybe add **breadcrumbs at the top** so you can navigate back.

✅ Breadcrumbs go at the top, for example Topic › Drone group › Drone › Chat group. Entering a drone is the drone's existing "This drone" board.

✅ **Inside views are shared.** Each group has one inside layout, the same from every topic, just as a drone's board is the same from Global or any topic today.

✅ **Items added inside a group belong to the group.** A file or worktree dropped inside a group is stored on the Hub with the group, so it shows inside that group in every topic.

✅ **Delete inside a group:**
- On an item added inside the group: Delete takes it off the group, in every topic. Shift+Delete really deletes it.
- On one of the group's own drones or chats: Delete moves it out of the group to the level above, the same as dragging it out in the sidebar. Shift+Delete really deletes it.

## Build order

1. ✅ Topics on the Hub as lists of live item references. Search in the topic menu. Alt+drop. The new Delete and Shift+Delete rules for drones and chats.
   - ✏️ Hub: `apps/drone/src/hub/canvas-topics.ts` (kept in Hub settings), routes `GET/POST /api/canvas/topics` (a list of changes, applied in order), event `canvas_topics_changed` on the desktop event stream. Shared model: `packages/hub-model/src/canvas-topics.ts`.
   - ✏️ App: `canvas/canvas-topics-store.ts` (shows changes at once, then the Hub's answer), `canvas/topic-items.ts`, `canvas/topic-board.ts` (what a topic or group shows, and what Delete does).
   - ✏️ Topics kept on this device are sent to the Hub once, on first start, with the same ids, so their layouts stay.
2. ✅ Double-click enters or opens, with breadcrumbs, for drones and groups. Shared inside views. Delete inside a group.
3. ✅ Files and workspaces as cards: open, reveal, Shift+Delete, copy and paste of files.
   - ✏️ Files and folders drag out of the File Explorer; workspaces drag out by their root's header in the File Explorer.
4. ✅ Worktrees: cards, chips and lines from `currentWorktree`, paste as branch-off, Shift+Delete with its branch, agents reporting their worktree.
   - ✏️ Worktrees drag out of the Changes explorer's worktree picker (its list, or the shown one).
   - ✏️ Agents: the DroneHub MCP server now sends instructions telling agents to call `set_current_worktree` whenever they create or switch worktrees.
   - ✏️ F2 on a worktree card renames its branch (the folder stays), so a pasted worktree can be named like an "Untitled" chat.
5. ✅ Creating other kinds from the canvas: the right-click menu, and held 2/3/4 while double-clicking.

## ✏️ Decided while building

- **Delete on a chat that came with its drone:** the drone switches to "without its chats". Its other chats stay as cards of their own, and the deleted one becomes a square on the drone, so future chats still show up as squares. There was no other way to take one chat off while the drone keeps bringing the rest.
- **Dragging a square off a drone card** brings that chat onto the topic as its own card (Shift: all of them).
- **A folder dragged in the sidebar while its drone is open** moves as its drones there. On a topic it still comes as the group.
- **Workspaces and folders are entered like groups.** Their files and subfolders are the folder's own members. Delete on one of those does nothing (it says Shift+Delete moves files to the trash). Items dropped inside a folder belong to that folder's view.
- **Shift+Delete on a file:** files on this device go to the desktop trash (with the info file that lets the file manager restore them). Files in a drone's container have no trash, so they are deleted for good, and the question says so.
- **Shift+Delete on a workspace** works only for workspaces added in Settings → Workspaces (repositories and drone folders are workspaces anyway). The folder is never touched.
- **Shift+Delete on a group** deletes the group. Its drones or chats move to the group above, as in the sidebar. It does not offer to delete them too.
- **Layouts stay on each device.** Topics and their items are on the Hub; where the cards sit is kept per device, as before.
- **Agents can use topics:** `list_canvas_topics` and `add_to_canvas_topic` (with `create: true` to make one). They cannot take things off or delete.
- **Chat IDs:** a chat item keeps the chat's ID, so it follows renames made anywhere. A chat pasted before the Hub lists it is kept by name until its ID arrives.

## Open questions

- ~~**Moving existing topics to the Hub.** Topics in this device's storage could be uploaded once on first start, or started fresh. I'd upload them once.~~ ✅ Uploaded once (recommendation taken).
- ~~**Search box adding items.** It could add items to the current level (the topic, or the group you're inside), or only to the topic. I'd add to the current level, to match where a drop would put them.~~ ✅ Adds to the current level. It finds drones, chats and workspaces; files and worktrees are not searched.
- **A file that was renamed or moved.** Its card could follow the file where the Hub can tell, and otherwise show as missing and keep its place. ✏️ Not built: a card for a file that is gone stays as it was. Renames made from the card (F2) do follow.
- **Worktrees not on the host** ("or elsewhere"). ✏️ Worktree cards go through the drone's own repository routes, so a container drone's worktrees should work. Only host worktrees were tried.
- **Mobile.** ✏️ Not built.
- ✏️ **Toolbar crowding.** At narrow canvas widths the toolbar's middle buttons ran under the zoom controls (it did on Global before this too). The middle group now clips. Breadcrumbs got their own thin row. Worth a look in the real app.

## ✏️ New chats in existing drones

A topic could only make new drones, and which repository it used was hard to see: it came from the app's Repo picker when the topic was made. Now a draft says where it goes.

- **The draft's picker** (above the composer, where the Repo picker was) lists "New drone in *repo*" for each repository, then "New chat in *drone*" for each drone, the topic's own drones first. It searches once the list is long.
- **The topic remembers the choice** on the Hub (`chatDroneId`, set with the `set-chat-drone` change), so the next double-click goes to the same place. The empty-canvas menu says where: "New chat in beta" or "New drone". The global board remembers its choice on this device. Deleting the drone clears it.
- **Right-click a drone or chat card → New chat** makes a draft below the card (or as near as there is room) that goes to that drone. That choice is the draft's own: the topic's default stays.
- **The draft card shows its target** the way a chat card does: "alpha · app" for a chat in alpha, the repository for a new drone.
- **On send** the chat is made in the drone (one per Spawn count), the message goes to it, and it is added to the topic as a chat item, unless its drone is on the topic with its chats, which brings it anyway.
- **It opens only if its drone is the open one.** Opening another drone's chat swapped the workspace (and so took the canvas away) under the topic.
- **Inside groups:** in a drone group, "New drone" goes into the group and its repository, and the drone choice is the draft's own. In a chat group, drafts go to that group's drone, added beside the group's chats (not into the sidebar group).
