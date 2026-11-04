# Issues

Status: 2026-11-04. Steps 1–6 and phase 2 (change request homes) built; see Build order. Branch `feat/issues` in `../drone-issues`, from `feat/topics` (52e9cd56).

**How to read this doc:** later edits will be marked: ~~struck text~~ is removed, ✏️ marks added text. Open
questions are at the bottom. ✏️ Round 2 (2026-11-04): Q1–Q7 answered and applied. Comments come in now, reusing what
change requests have; change requests get a home in phase 2.

## Problem

While working with an agent chat, more work turns up: task B on top of task A, or issue C that the agent finds but
shouldn't do yet. Today there is nowhere to put C:
- cloning the chat or starting a new one starts the work, which is not wanted yet;
- a note in the repository is tracked by git; one in a gitignored folder gets lost;
- a separate workspace needs creating and granting each time.

What's missing is a place to **log work for later** that both you and agents can write to, browse, search and refer
to.

## Name: Issues

Proposal: **Issues**, not tasks. "Task" already means something in DroneHub: agents' background tasks, resident
tasks and wake-ups. "Issue" is free, and familiar from GitHub and Jira. The UI says "issue"; the description can say
that issues cover tasks, bugs and ideas alike (Q1).

## What an issue is

| Field | What it holds |
|---|---|
| **Number** | `I-12`: one sequence per profile, never reused. `I-` keeps it apart from change requests (`#12`) and channels (`#name`). |
| **Title** | One line. |
| **Description** | Markdown. Images and videos from the issue's home show inline, as in chats. |
| **Status** | **Open**, **In progress**, **Done**, or ✏️ **Dropped** (closed without doing it: not needed, already fixed, a duplicate). |
| **Scope** | **Profile** (everywhere), a **repository**, or a **Topic** (see *Scope*). |
| **Created by** | You, or an agent chat (by its stable id, so a rename keeps it). |
| **Assigned to** | You (the default), or an agent chat. |
| **Home** | A folder of its own (see *The issue's home*). |
| **History** | Who changed what and when: status, scope, assignee, title, description. |
| ✏️ **Comments** | Threads as on change requests: comments by you and agents, replies, edits with their history, resolve. |
| **Created / updated / done at** | Times. |

No priorities, labels, due dates or boards yet. ~~History is what shows who did what; a comment thread can come later
(Q2).~~ ✏️ Comments come in now (Q2). Change requests' comment threads, edit history and their UI are made reusable:
one discussion store and one thread view, used by change requests and issues alike.

## Scope

An issue belongs to one scope:
- **Profile:** shown everywhere, for work that spans repositories or isn't about code.
- **Repository:** one repository (by its main checkout path, as change requests are).
- **Topic:** one Topic. If the Topic goes to trash, its issues go with it, and they come back on restore.

**Who sets it:**
- **An agent** creating an issue gets a scope chosen for it: its home Topic if it has one, else its drone's
  repository, else the profile. It may name another scope when creating, but can't change it afterwards.
- **You** set the scope when creating, and move issues between scopes at any time (one or many at once).

## The issue's home

Every issue gets a folder of its own, like a chat's home: `<data>/issue-homes/I-12/`, made the first time anything
writes to it.
- **Images and files in the description:** `![screenshot](shot.png)` resolves against the home, so pasted images and
  agent screenshots show inline. Plain links (`[log](run.log)`) open the file in the editor.
- **In the explorer** it is a workspace like any other (`host:issue-home-12`), with the usual file tools.
- **Agents** can write to an issue's home if they created the issue or it is assigned to them. The access is granted
  when that happens, and stays until it is unassigned. ✏️ Every agent can read every issue's home; you can always read
  and write (Q3).
- **Pasting or dropping an image** into the description editor saves it into the home and inserts the `![](…)` line.
- **Deleting an issue** moves its home into the archive, as a deleted chat's home does.

The same pattern ~~could give~~ ✏️ gives **change requests a home** (screenshots, review notes): ✏️ phase 2 of this
branch (Q4), once issue homes work. Its author chat writes to it; reviewers read it.

## What agents can do (MCP)

| Tool | Does |
|---|---|
| `create_issue` | Title, description, optional scope (defaults as above), optional assignee (default you). Returns the number. |
| `list_issues` | Filters: scope, status, assignee (`me` = the calling chat, `user`), creator, text search. Newest first, paged. |
| `get_issue` | One issue with its history and its home's id (for the file tools). |
| `update_issue` | Status, title, description, assignee. |
| ✏️ `comment_on_issue` | A comment, or a reply in a thread; agents can edit and resolve their own, as on change requests. |

- Agents **cannot delete** issues or change their scope.
- **Nothing wakes an agent.** Assigning an issue to an agent doesn't prompt it (DroneHub's rule: only subscriptions
  wake chats). An agent that wants to hear about changes subscribes with `subscribe_to_resource_events`; issues
  become a resource type with `issue.created`, `issue.updated` and `issue.status_changed` events.
- **Server instructions** gain one line: "When you find work that shouldn't be done now, log it with `create_issue`
  instead of doing it or noting it in the repository."

## Where you see issues

**An Issues window**, a tool window like Channels and Change requests, belonging to the Hub, not a drone:
- **List**: number, title, status, scope, assignee, creator, updated. Search box. Filters for status, scope (profile,
  this repository, a Topic), creator and assignee. Sort by updated or number.
- **Multi-select**: Ctrl-click and Shift-click, then change status, assignee or scope, or delete, for all of them.
- **Detail**, beside the list: the title and description (edited in place, Markdown preview with inline media), status,
  scope, assignee, history, and the home's files.
- **New issue**: title first, then description; scope defaults to the open Topic or repository.
- **Delete** (yours only): asks first. Deleted issues go to the archive with their homes; numbers are not reused.

**Elsewhere:**
- ~~**The Topic page** gets an Issues tab: the same list narrowed to the Topic's scope.~~ ✏️ Since feat/topics made the
  Topic page admin-only, the Issues window follows the current Topic instead (like Change requests): it shows the
  Topic's issues until you pick another scope.
- **A chat's Related** lists the issues it created or is assigned.

No board yet: the list, with status as a column, is enough to start (you said so). A board is the same data in columns
later.

## References and backlinks

- **Writing `I-12`** in a chat message, channel message, change request description or comment, or another issue
  makes it a link that opens the issue. Links of the form `issue://12` work too, for agents that prefer explicit
  links.
- **Agents see the same**: `get_issue` accepts `I-12` or `12`.
- **Backlinks:** an issue's detail lists where it is mentioned. The Hub records a mention when it stores a message,
  comment or issue description containing `I-<number>`. That is cheap, because the text is already being stored, and
  it doesn't need a search at read time. Mentions in older text aren't backfilled (Q5).

This is the first piece of the typed references from the Topics plan (`@chat`, `#channel`, `!12`, `I-12`). The
others can use the same mention recording later.

## Data

On the Hub, in `hub.sqlite`, beside change requests:
- `issues`: number, title, description, status, scope kind and id, creator, assignee, times, `deleted_at`.
- `issue_events`: the history (who, what, before and after, when).
- `issue_mentions`: issue number, where it was mentioned (chat turn, channel message, change request, issue), when.
- Homes are folders under `issue-homes/`, served as folder workspaces like chat homes.

## Build order

1. **Hub:** tables, the issue service (create, list with filters and search, update, bulk update, delete), routes,
   history, and the MCP tools. Tests.
2. **Issues window:** list, filters, search, multi-select bulk status/assignee/scope/delete, detail with editing.
3. **Homes:** the folder, grants for creator and assignee, inline media in the description, paste and drop of images,
   files in the detail, archive on delete.
4. **Scope in the app:** ~~the Topic page's Issues tab~~ ✏️ the Issues window follows the current Topic; scope defaults from the open Topic or repository; moving
   between scopes. Topic trash and restore carry their issues.
5. **References:** `I-12` links in chats, channels, change requests and issues; mention recording; backlinks in the
   detail; issues in a chat's Related.
6. **Events:** issues as a subscription resource type. ✅ Built: `issue` (one issue: `issue.updated`,
   `issue.status_changed`, `issue.comment.created`) and `issues` (`all`, `profile`, `repo:<root>`, `topic:<id>`:
   `issue.created`, `issue.status_changed`). A chat is not told about its own changes. Assigning still wakes no one.
7. ~~Later: a home for change requests (Q4), a board view, comments.~~ ✏️ **Phase 2: change request homes** (Q4). ✅ Built: `change-request-homes/CR-12`
   (workspace `host:change-request-home-12`). The request's chat gets read and write when the request is made (or
   first heard of, for older ones); others read it with `read_change_request_home_file`. Relative images in the
   description and comments load from the revision, then the home. Paste or drop into a comment or the description
   saves into the home; the overview lists its files. Issue and change request homes share `NumberedHomes`.
   Later: a board view.

✏️ Comments are part of steps 1 and 2: first make the change request discussion store and thread view reusable, then
use them for issues.

## Open questions

- **Q1.** "Issues" rather than "Tasks", because "task" already means agent background tasks in DroneHub? Proposal:
  Issues.
  ✅ ✏️ Issues.
- **Q2.** A comment thread on each issue now, or only the history and an editable description to start? Proposal:
  history only. Agents and you edit the description, and the history shows who changed what.
  ✅ ✏️ Comments too, as on change requests, made reusable; plus the editable description and history.
- **Q3.** Who gets write access to an issue's home: only its creator and assignee (and you), or every agent chat?
  Proposal: creator and assignee, granted when they become one. Others can read it.
  ✅ ✏️ Creator and assignee write; every agent reads; you always read and write.
- **Q4.** A home for change requests too: in this branch, or after? Proposal: after, as a small follow-up.
  ✅ ✏️ In this branch, as phase 2.
- **Q5.** Backlinks only from mentions written after this ships, or also scan existing messages once? Proposal: from
  now on only. Old mentions still turn into links when shown, but aren't listed in the issue's backlinks.
  ✅ ✏️ From now on.
- **Q6.** Should assigning an issue to an agent tell it (a message in its chat, or a DM)? Proposal: no. Nothing wakes
  agents; you message it yourself, or it finds its issues with `list_issues` (assignee `me`).
- **Q7.** Status set: Open, In progress, Done. Do you want a fourth for "won't do" (closed without doing)? Proposal:
  add **Won't do**, because an agent that finds an issue already fixed or not needed has no honest status otherwise.
  ✅ ✏️ Yes. Named **Dropped**: short in a list, and it fits all three cases (not needed, already fixed, duplicate).
  Say if you prefer another word.

## Pages (2026-11-04)

✅ An `index.html` at the root of an issue's or change request's home is its **page**: shown in place of the
description, rendered like the editor's HTML preview, with **Page / Description** tabs. The pick is remembered per kind
(all issues, all change requests), not per item. The same goes for Topics: the overview shows `index.html` from the
root of the Topic's workspace, else its `status.md`, with **Page / Status** tabs. With neither file, the overview lists
members. The old "Status document…" setting on the Files tab is gone. Pages update when an agent edits the file.

## Follow-ups (2026-11-04)

✅ **Mentions in agent replies:** an `I-12` in a reply an agent just finished (Claude/Codex turns, and built-in chats'
replies) is listed under the issue's "Mentioned in". Replies imported from older transcripts aren't (from now on only).

✅ **Change request home cleanup:** while the request is open its chat reads and writes the home; when it lands or
closes the chat keeps reading but no longer writes; 30 days after that the Hub moves the home into the archive
(`archive/change-request-homes/CR-12-…`), drops its grant, and it leaves the workspace lists. Images in the request's
description and comments, and `read_change_request_home_file`, still read it from the archive. Checked soon after the
Hub starts and every six hours.

✏️ 2026-11-04: the page is called the **Index** in the app (after its file, index.html): a change request's tabs read Index ·
Description · Conversation · Files changed (Description was Overview); issues and Topics show INDEX · DESCRIPTION and
INDEX · STATUS.
