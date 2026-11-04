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
- The send-time check covers channels and DMs, and `send_message` (copies of files the recipient cannot open go with it); issue and change request comments have no fixed readers to check.
- Built differently from the decisions:
  - `@`-picking a file became a "Link a workspace file" picker, because `@` already mentions members.
  - The link/copy switch on composer chips became Alt+drop.
  - Whether an agent can read a link live is decided when it reads (`read_message_file` says live or copy), not listed per recipient in the event.
  - Only `save_message_file` returns a ready link; the other write tools are unchanged.
- Links you send are read on this device only: a link into another device's shared workspace gets no copy. Agents' links read through their own access, which includes shared workspaces.

# Unified messages (branch feat/unified-messages, on top of feat/message-files)

The user's ask (2026-11-04): mentions, file linking, attachments, link clicks, voice and the full editor should work the same in agent chats, channels and DMs, issue comments and descriptions, and change request comments and descriptions, with shared code instead of a copy per surface. Decision on mentions (Claude's recommendation, accepted): a mention notifies through subscriptions only.

1. ✅ **One Markdown behaviour.** The Hub's Markdown wrapper opens `workspace://` links (plain paths stay text unless a view resolves them), `I-12` issues, `CR #42` change requests and `chat://` mentions in every view: comments, descriptions and overviews too, which used to drop workspace links.
2. ✅ **One composer.** `CommentComposer` is `ChatInput` set up for comments: voice, live dictation, the full editor, link picker, explorer drops and attachments (saved into the issue's or change request's home on send). Enter sends; Escape cancels an edit or reply; new comments keep drafts. The issue description editor is the same composer. The two change request description fields sit inside forms (title, branches, Save) and are still textareas.
3. ✅ **One link store.** Comments, descriptions and chat prompts record the files they link, each with a copy (Hub table `message_links`, copies kept once by content). The same chips show under each. `read_message_file` reads a channel message's files, or an issue's or change request's comment or description. `send_message` attaches copies of linked files the recipient cannot open, and tells the sender. One function decides live or copy for channels and everything else.
4. ✅ **Mentions.**
   - One form, `[@name](chat://<chat id>)`. `@drone/chat` becomes it when saved.
   - The `@` menu is one shared component: channels offer members by handle, comments offer every agent chat.
   - A mentioned chat is subscribed to mentions on that issue or change request, unless it already follows it. Reply subscriptions also wake on mentions.
   - Comment events carry `mentionedChatIds`.
5. ✅ **Your messages in agent chats.**
   - Prompts show link chips.
   - Prompt attachments can be saved into a workspace.
   - An agent cannot yet read a prompt's link copies with `read_message_file`; only the chat itself or the user may, and the tool has no chat source.

Checked:
- Typecheck and all suites pass.
- A component test drives the comment composer: `@` menu, mention link, send.
- Hub tests cover comment link copies, live or copy reads, `send_message` copies, and mention delivery (only mentioning comments wake a mentions subscription).
- A live check in the browser test hub covered `I-12` and `CR #1` links in channels.
- The Issues and change request windows are Electron-only tool windows, so the composer and chips there were not seen live.

## Review (2026-11-04)

Fixed:
- **Channel member access check.** It read each member's saved workspace selection instead of building a full workspace catalog per member on every send and link-state check.
- **Sender notes.** They no longer say a member "gets the copy" when no copy was kept (too large). The UI warning says the same.
- **Uploaded channel files.** Files up to 100 MB are hashed as a stream and copied into place, not read whole into memory. Partial files are removed when a write fails, in channels and in the link store.
- **Link store limit.** Copies of files linked outside channels have a limit (2 GB). Past it, links are still recorded without a copy.
- **Mentions in descriptions.** They become links before the issue or request is saved, so create no longer makes a second update. They subscribe nobody, since only comments are announced. The change request comment edit records its links under the request's own number.
- **`send_message` with `createChat`.** It reads attachments before making the chat, so a file the sender cannot read leaves no empty chat behind.
- **Link a file.** Every composer offers it, even where attachments are off (a comment with no home).
- **New prompts' link chips.** The UI asks again for a short while when the links are not recorded yet.
- **Comment drafts.** They are now kept in the chat-draft store. Before, they were controlled state and never saved, contrary to what was reported.
- **Description editor.** It opens in the full editor, where Enter is a new line and Ctrl+Enter saves. In the chat box, Enter would have saved mid-paragraph.
- A stray doc comment and a stale file header.

Known limits:
- The `@` menu works in the text box, not in the full editor (as in channels).
- The two change request description fields inside forms are still textareas.
- Agents cannot read a chat prompt's link copies.

## Second review (2026-11-04)

Fixed:
- **Change request reviewer agents' mentions.** They become links but subscribe nobody: those agents only read and comment, and a mention would have let them wake other chats.
- **Files saved into a folder never replace one already there.** They take a free name (`name-2.ext`). Before, a second comment with pasted text overwrote the first comment's `pasted-text.txt` in the home, and Save to workspace could silently replace your file.
- **Link copy URLs for comments and descriptions.** They carry the copy's content id. Those links are recorded again on every edit, and the copies are served as cacheable for a year, so a stale copy could stand in.
- **Prompt link recording.** Only messages someone wrote (yours, or `send_message`) record their links. Subscription events and workflow steps don't.

Noted, by design: a file you link in an issue or change request comment keeps a copy that any chat may read, since every chat can read comments there. Link it only if it may be shared.

## Third review (2026-11-04)

Fixed:
- **Change request comment edits.** An edit now wakes only chats it newly mentions. Before, a chat mentioned in the original was woken again by every edit, typo fixes included.
- **Issue comment edits.** They are not announced, so mentions an edit adds are links only. Before, they subscribed a chat that would never hear about the comment.
- **Grant log.** The Hub shares one log, so concurrent grants cannot drop each other's entries.
- **Link picker.** The workspace it remembers is kept per profile, as other UI state is.

Checked and fine:
- The editor preview opens workspace links itself, the same way the new default does.
- Change request subscription ids normalize to the number, so mention subscriptions don't duplicate.
- Workspace folder creation is recursive, so saving into existing folders works.

Known limit: a chat that already follows a change request without comment events (status only) does not hear mentions there; a mention does not widen its subscription.

## Gaps closed (2026-11-04)

- **Cleanup.** A sweep runs soon after start, then every six hours. It removes:
  - link copies no message keeps any more (deleted chats', deleted or edited comments');
  - channel files no message keeps (a message refused after its files were written), and folders of channels that are gone.

  It only touches files an hour old. Deleting a comment drops its links, and deleting an issue drops all of its.
- **Your own messages' links.** `read_message_file` with `ownMessages: true` reads a file linked in a message sent to the chat, by the link: live if the chat can open it, else the copy.
- **Bare links.** Bare `workspace://` links in prose are clickable in every Markdown view.
- **Change request description fields.** They use the composer (`MarkdownField`): voice, dictation, the full editor (Enter is a new line), link picking. Ctrl+Enter saves the form. The edit form saves attached files into the request's home; the create form has no home yet.
- **Deleted channels.** Settings → Archive lists them and shows their messages read-only. Agents read the ones they were members of with `read_archived_channel`.
- **`@` in the full editor.** Monaco completions offer the same people as the text box's menu, drawn outside the editor's frame.

Live check in the browser test hub: a bare link clickable, `@pla` → Planner in the full editor, and a deleted channel with its messages in Settings → Archive.

Still open:
- Access checks for comments (no fixed readers).
- Links into other devices' shared workspaces.
- Mentions for status-only subscribers.
- The link button in the folded composer.
