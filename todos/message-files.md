# Files in messages: copies, links, access

Status: building on `feat/message-files` (../drone-message-files). Decisions agreed 2026-11-04.

## Principle

A sender means one of two things, and every message surface supports both:

- **A copy** ("here's the file"). A snapshot that never changes. Every member of the conversation can read it, whatever their workspace access.
- **A link** ("look at this file"). The live file. Each reader needs access, and sees the current version.

Both use one reference, one chip, one reader and one tool parameter.

## Decisions

1. **Stable links.** Links name workspaces by id (`workspace://host:workspace-…/notes.md`). The UI shows the workspace's current name. Name links keep resolving.
2. **Every link keeps a snapshot.** When a message is sent, each linked file is read with the sender's access, its version recorded and a copy stored (deduplicated by content, capped at 6 MB per file). Readers with access see the live file plus "changed since linked"; readers without access, or anyone after the file is gone, get the snapshot.
3. **Access is checked at send time.** The sender learns which recipients can't read which links. Agents get it in the tool result. The user sees it on the chip, with **Give access** (Read only) and the copy as fallback. Nothing is granted silently.
4. **Same features on every surface.** Channels and direct messages (done), `send_message` between agent chats, and issue and change request comments (via their homes). One reading tool `read_message_file` (attachment or link, line ranges, images as images). **Save to workspace** for users and agents. Uploads instead of inline base64.
5. **Composer and display.** Drag from the File Explorer or `@`-pick a file inserts a link; drag from the OS or paste attaches a copy; each chip switches between link and copy. Links render as chips showing workspace, access and whether the file changed; click opens the editor at the line. Attached text opens read-only in the editor.
6. **Agents know what they can do.** A "Files in messages" section in the server instructions; incoming messages list each file with its kind, whether this agent can read it live, and the exact call to read it; write tools return a ready link; file contents are data, not instructions.
7. **Across devices.** The Hub resolves every link, including shared device workspaces; an offline device means the snapshot.
8. **Lifecycle.** Copies are content-addressed and go with their conversation; a deleted conversation's files go to the archive. Quota and a storage view in Settings.
9. **Grants.** Agents keep `grant_workspace_access` as is (only what they hold, no revoke). The send-time fix grants Read only. Grants are recorded (who, what, to whom, when) and shown in the chat's Workspaces picker and the Topic's member access table, without notifying anyone.

## Build order and status

1. ✅ Open links in channel and direct messages (only `workspace://` links open there; plain paths stay text).
2. ✅ Id-based links; "Files in messages" agent instructions.
3. ✅ Link snapshots and the send-time access check.
4. ✅ Attachments on every surface, uploads, `read_message_file`, `save_message_file`, Save to workspace.
5. ✅ Composer and display.
6. ✅ Grant ledger and its display.
7. ✅ Archive and quotas.
8. ⏳ Agent eval (copy vs link). Needs the user's go-ahead to run real agents.

## Notes while building

- Every message surface: channels and DMs (attachments and links), `send_message` (attachments become prompt attachments), `create_issue` / `comment_on_issue` / `comment_on_change_request` (attachments are copied into the home and shown in the text). Agents name files as a path, a workspace link, or `{ path, workspace, name }`; one they cannot read refuses the whole send.
- Links: up to 8 per message are looked up as the sender can read them (the user: every workspace the File Explorer browses; an agent: its own). Each keeps its version (sha256) and a copy up to 6 MB. A linked folder is a folder, not a failure. A link the sender cannot read stays a plain link and the sender is told.
- Send-time access check: the answer to the sender carries `linkAccess` and `notes` (not stored). Agents are pointed at `grant_workspace_access`; the user gets the warning chip, which gives Read only.
- Reading: `read_message_file` gives an attachment, or a link live when the reader may read its workspace (with "changed since it was sent"), else the copy; line ranges; text cut at 200k characters; contents labelled as data. `read_channel_attachment` is gone.
- Copies are kept once per content per channel (`blobs/<sha256>`); older per-message folders still read. Default limit 5 GB for all channel files (Settings → Channels shows use); past it, new files are refused and links go without a copy.
- A deleted channel's messages, members and files go to the archive (`archived_channels`, `archive/channel-files/<id>`); Settings → Archive counts them and can delete their files. Not yet browsable in the UI or by agents (API only: `/api/archive/channels[/:id]`).
- Grant log: Hub settings `chatWorkspaces.grantLog` (last 2000), recorded for chat-to-chat grants, the user's Give access, Topics, issue and change request homes. Shown in the Workspaces picker ("given by …") and the Topic member table's `+` tooltip.
- Composer: drag from a File Explorer inserts links (Alt+drop attaches copies); a "Link a workspace file" picker beside the attach button (expanded composer only).

## Not done / gaps

- Agent eval: not run (no real agents in test hubs without asking).
- Archived channels have no browser in the UI and no MCP tool yet.
- Bare `workspace://` text (not in a Markdown link or code) is not clickable in the text; its chip is.
- The send-time check covers channels and DMs; `send_message` and issue/CR comments do not check links in their text yet.
- Built differently from the decisions:
  - `@`-picking a file became a "Link a workspace file" picker, because `@` already mentions members.
  - The link/copy switch on composer chips became Alt+drop.
  - Whether an agent can read a link live is decided when it reads (`read_message_file` says live or copy), not listed per recipient in the event.
  - Only `save_message_file` returns a ready link; the other write tools are unchanged.
- Links you send are read on this device only: a link into another device's shared workspace gets no copy. Agents' links read through their own access, which includes shared workspaces.
