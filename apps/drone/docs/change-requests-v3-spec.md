# Change Requests v3 spec

Status: proposed, 2026-10-29. Written from scratch after reviewing
[`change-requests-v2-implementation-plan.md`](./change-requests-v2-implementation-plan.md),
[`cross-workspace-change-requests-design.md`](./cross-workspace-change-requests-design.md),
[`change-requests-requirements.md`](./change-requests-requirements.md), the Codex design session
(`01a016f3-df90-7fe1-8e4f-a2478e890751`, 2026-08-19/20) and the current code. If accepted, this
document replaces all three; they should be deleted rather than kept beside it.

## 0. ✏️ Review pass 2026-10-29: what changed

I checked the spec against the code and against GitHub. Every change below is marked ✏️ where it
lands, and removed text is struck through.

1. **The safety gate checked the wrong thing (§6).** `nerfZael/drone` already has a ruleset on
   `main` that blocks deletion, force pushes and updates. But you are on its bypass list
   (`current_user_can_bypass: "always"`), and DroneHub pushes with your SSH key. So as written, the
   gate would have opened while protecting nothing. The gate now requires that the rules apply **to
   the identity DroneHub pushes with**. That makes a dedicated push identity necessary, not optional
   (new question 6).
2. **"Require a clean checkout" would block your main use (§4.4, §4.5).** The host main checkout is
   shared and almost never clean: it has untracked files right now. Staging and committing now allow
   unrelated local changes. Git refuses on its own if a changed file would be overwritten.
3. **Assessment cost (§3.3, §3.4).** "Fetch the tracking ref on every read" would run a container
   command and a full bundle per CR in the list view. Now: check the tip first (one cheap command),
   bundle only new commits, fetch only when a CR is opened or landed, and the list uses a cached
   assessment.
4. **Revisions don't always come from the source checkout (§3.4).** Fixes from a review workspace
   and revert CRs make revisions with no source checkout. The source is now recorded per revision.
   A revert CR has no refreshable source.
5. **Locks (§9).** "Two locks" could not serialize a policy save against an in-flight merge. There
   are now three: one origin lock per repository, one per checkout, and one per store.
6. **Correction to §1 problem 2.** The lean hybrid did include "apply and commit locally". What it
   lacked was a checkout branch as the CR's *destination*: assessment against that branch, and the
   CR becoming merged when it lands there.
7. **Smaller fixes:** commit identity is read in the checkout and passed to `commit-tree` (§4.4);
   hooks are disabled with `core.hooksPath=/dev/null`; `ff-only` is itself the compare-and-swap;
   chats working in a checkout are told when a landing changes their files (§4.4); publish is
   offered only for origin destinations; LFS handling is simplified; review workspaces work with
   checkout destinations; the catalog row is created on demand.

## 1. Review of v2 and the discussion

What the code does today: still v1. CRs are keyed by `repoRoot + droneId`, there is one bare store
per CR, the merge runs in a temporary worktree and pushes with force-with-lease, and the destination
is always an origin branch. The only v2 work that shipped is **Apply to host**
(`change-request-checkout-applier.ts`). It stages the candidate on the host main checkout only, and
the host must already be on the destination branch. Nothing else from v2 was built.

### What v2 and the discussion got right (kept in v3)

- A CR belongs to a repository, not to a drone or a path.
- Revisions are immutable and live in a Hub-owned bare Git store, so they survive deletion of the
  source container.
- Git objects move between runtimes as bundles. Host credentials never enter a container.
- The candidate is built with `merge-tree` + `commit-tree`, with no temporary worktree.
- The landing commit is a squash commit whose only parent is the observed tip. It is pushed
  normally (never forced) and the remote is read back afterwards. Before/after refs are retained.
- Rollback is a revert CR, never a reset.
- Staged apply and local commit sit beside merge as separate actions.
- Per-repository protected branches: no direct DroneHub push, but PR, staging and manual push stay
  available.
- The server returns the allowed landing methods; clients never re-derive policy.
- Wipe v1 with no migration.

### Problems found

1. **Three documents, three answers.** The requirements doc still specifies force-with-lease and
   creating planned branches on merge. The cross-workspace doc says the destination is origin only
   and the branch must already exist. v2 adds Hub-owned branches and sync queues. The lean hybrid
   you agreed to at the end of the session was never written back into v2, so v2 still contains
   everything that session recommended removing.
2. **The lean hybrid dropped your original ask.** You asked for a CR from a branch in container A
   into a branch in container B or the host. ~~The lean answer was "stage it there and commit by
   hand", so a container's local branch could never be a real CR destination.~~ ✏️ The lean answer
   was "apply there, then commit locally". That moves the code, but the CR still targets an origin
   branch, is assessed against origin, and never becomes merged. A container's local branch could not
   be the CR's destination. v3 restores it without Hub-owned branches (see §3.2): a checkout's branch
   is a first-class destination, and landing there is a real merge.
3. **The rule that apply needs `HEAD == reviewed destination SHA` is too strict for staging.** The
   host's `main` is usually a few commits away from what the CR was assessed against. Staging is
   non-destructive (clean tree required, nothing committed or pushed) and you review the staged diff
   yourself, so it should build against the checkout's actual tip. Exact review pins matter only
   for unattended agent merges.
4. **Checkout identity is over-built.** Fingerprints, a registration catalog table, move detection
   and unavailable markers are all there to give stable IDs to things DroneHub can already name: a
   drone plus a path inside it, or a host path. Since v2 was written, chats also report their
   worktree (`set_current_worktree`), so DroneHub already knows which checkout a chat works in.
5. **Rebuilding the catalog primary key is invasive.** It touches every feature that reads the
   repository catalog. Adding a stable `id` column alongside the existing key gives CRs a stable
   identity without that churn.
6. **The protected-branch design is heavier than needed and not secure by default.** It defines its
   own glob grammar, and the empty default allows direct merges everywhere. Exact names are enough,
   and the origin's default branch should start protected.
7. **There are five lock kinds plus a lock-order checker for development builds.** Two locks
   (destination and store) cover the real races once there is no sync queue and no Hub authority.
8. **The safety answer stops short of the cheapest fix.** "One DroneHub bug must not be able to
   destroy production" is solved by remote rules, not app code. On GitHub, a ruleset on
   `main`/`production` that blocks force pushes and deletions takes two minutes and needs no code.
   v2 mentions this only as advice. v3 makes it step zero, and the UI warns when it is missing
   (§6).
9. **Branch creation is undecided.** v1 creates missing destinations and v2 forbids it. Collecting
   work into a new integration branch is one of your use cases. Creating a ref cannot overwrite
   anything, so v3 allows it explicitly (§3.4).
10. **Newer features are not used.** Per-chat workspace grants (`grant_workspace_access`, write
    access to another drone) are the permission model for "may this agent write into container B?".
    v2 invents separate checkout-sync and checkout-apply permissions for the same thing.
11. **Sync sets are a separate mechanism.** `sync-set-service.ts` mirrors files into the host and
    containers. It is not Git-aware and should stay out of CRs. This spec does not depend on it.

## 2. Use cases this must support

| #   | Use case                                                                         | v3 answer                                   |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------- |
| U1  | See every CR for a repository, like PRs, and link `CR #N` in chat                | Repository-scoped list (shipped)            |
| U2  | Agent opens a CR from its container branch or worktree                           | Source = any checkout, default = the chat's |
| U3  | CR into a branch that lives only in another container                            | Destination location = that checkout        |
| U4  | CR into a branch on the host checkout, or from host into a container             | Same: destination location = checkout       |
| U5  | CR into an origin branch, merged directly by DroneHub                            | Destination location = origin, method merge |
| U6  | Important branches can never be pushed by DroneHub                               | Protected origin branches                   |
| U7  | Put the changes into my checkout uncommitted so I inspect and commit them myself | Method **stage**                            |
| U8  | Commit them locally with my own message, without pushing                         | Method **commit**                           |
| U9  | Publish as a GitHub PR, optionally merge there                                   | Publication (user-only)                     |
| U10 | Several workers each CR into one integration branch                              | Any destination; new branch allowed         |
| U11 | Agent reviews a CR in an isolated worktree and pushes fixes as a revision        | Review workspaces (kept from v1)            |
| U12 | Undo a landed CR                                                                 | Revert CR                                   |
| U13 | No GitHub required; local-only repos work                                        | Checkout destinations need no remote        |

## 3. Model

### 3.1 Repository

~~The existing repository catalog row gains a generated, immutable `id` column (unique, not the
primary key).~~ ✏️ *Implementation:* a CR-owned table `change_request_repositories (id, path)` hands
out the stable id, so the shared repository catalog is untouched. CRs store `repositoryId`. The canonical host path stays the catalog key and may change
later without breaking CRs. ✏️ The first CR for a drone whose repository has no catalog row yet
creates that row.

### 3.2 Locations and checkouts

A **location** is where a branch lives:

```ts
type BranchLocation =
  | { kind: 'origin' } // the repository's configured remote, reached with host credentials
  | { kind: 'checkout'; checkout: CheckoutRef };

type CheckoutRef =
  | { runtime: 'host'; path: string } // host main checkout or linked worktree
  | { runtime: 'container'; droneId: string; path: string }; // e.g. /work/repo or a worktree
```

A checkout ID is derived, not registered: `host:<path>` or `drone:<droneId>:<path>`. It is
validated live each time it is used. The path must be the top level of a checkout or linked
worktree (`git worktree list`) whose repository matches `repositoryId`: same object format, and
shared history with the origin (or with the host repository when there is no origin). There is no
catalog table, no fingerprint and no move detection. A deleted or moved checkout is simply
unavailable. CRs that used it keep all their revisions.

`list_repository_checkouts` builds the list from the drones attached to the repository and their
`git worktree list` output: drone, path, current branch, clean/dirty, running/stopped.

Branches are named relative to their location. `main@origin`, `integration@drone:alpha:/work/repo`
and `feature-x@host:/home/zael/dev/me/drone` are three different destinations.

### 3.3 The review store: one bare repository per repository, with tracking refs

```text
<hub-storage>/change-requests/<repositoryId>.git

refs/drone/cr/<n>/source/<rev>          source head as captured (keeps worker history)
refs/drone/cr/<n>/rev/<rev>             snapshot commit: source tree, parent = merge base
refs/drone/cr/<n>/landed/<landing-id>   the squash commit that landed
refs/drone/history/<landing-id>/before  destination tip before a landing
refs/drone/history/<landing-id>/after   destination tip after a landing
refs/drone/track/origin/<branch>        last fetched origin tip
refs/drone/track/<checkoutKey>/<branch> last fetched tip of a branch inside a checkout
```

The `track/` refs are the core simplification. **Every checkout is treated like a remote of the
review store**, the same way `origin` is. Fetching from origin uses `git fetch` with host
credentials. Fetching from a checkout exports a bundle through the runtime adapter and imports it
under `track/<checkoutKey>/`. After that, stale/conflict assessment, candidate building and diffs run
the same way for every destination. A stopped container's branch is assessed against its last
fetched tip and shown as "as of <time>".

✏️ **Fetching from a checkout must be cheap.** It runs in three steps:

1. `git rev-parse refs/heads/<branch>` in the checkout. If the result equals the tracking ref,
   stop: nothing changed.
2. Otherwise `git bundle create - <tip> --not <tips the store already holds>`, where those tips
   are the checkout's and origin's tracking refs, filtered to the ones the checkout has (checked
   with `git cat-file -e`). Only the new commits travel.
3. If that fails (for example a missing prerequisite), fall back to a full bundle.

Fetches happen on capture, when a CR's detail is opened, on refresh and at landing. Never when the
list is drawn.

The store disables hooks, automatic gc, filters and external drivers. Every mutation is serialized
per store. `history/` and `cr/` refs are gc roots and are kept indefinitely.

### 3.4 Change request and revisions

```ts
type ChangeRequest = {
  number: number; // hub-wide public ID, `CR #N`
  repositoryId: string;
  status: 'open' | 'merged' | 'closed';
  source: { checkout: CheckoutRef; branch: string } | null; // ✏️ null for revert CRs
  destination: { location: BranchLocation; branch: string; createFrom?: string };
  revision: number;
  title: string;
  description: string;
  createdBy: Actor;
  provenance: { droneId: string | null; chatId: string | null };
  // merged/closed metadata, last error, timestamps
};

type Revision = {
  number: number;
  origin: // ✏️ where this revision came from
    | { kind: 'checkout'; checkout: CheckoutRef; branch: string }
    | { kind: 'review'; workspaceId: string } // fixes from a review workspace
    | { kind: 'revert'; revertsRequest: number }
    | { kind: 'retarget'; fromRevision: number };
  sourceHeadSha: string;
  destinationShaAtCapture: string;
  mergeBaseSha: string;
  snapshotSha: string; // tree = source HEAD tree, parent = merge base
  commits: SourceCommit[];
  createdBy: Actor;
  createdAt: string;
};
```

- **Source.** If omitted, the source is the calling chat's current worktree (reported with
  `set_current_worktree`), or else its drone's main checkout. The resolved checkout is always echoed
  back. The source must be clean and on an attached branch. Only committed work is captured.
- **Destination.** If omitted, the destination is the drone's base branch at origin, or in the host
  main checkout when the repository has no origin.
- **New branches.** If the destination branch does not exist at its location, creation fails unless
  `createFrom` names a branch at the same location. The new branch is then created from that branch's
  tip at landing time, with a ref creation that cannot overwrite anything (§4.4). This covers
  integration branches (U10).
- **Refresh** recaptures the pinned source checkout and branch and makes a new revision.
  **Retarget** makes a new revision from the retained source ref against the new destination; the
  source checkout does not need to be running.
- ✏️ **Refresh** is unavailable when `source` is null (revert CRs). A review-workspace revision
  doesn't change `source`, so a later refresh recaptures the original checkout and drops the review
  fixes unless they were also pushed there. The UI warns about this before refreshing.
- **Assessment** ~~(computed when read, never stored)~~: fetch the destination's tracking ref if the
  location is reachable (cheaply, §3.3), then build the candidate (§4.2) against the
  snapshot. The result shows stale, conflicted with paths, "destination as of <time>", and the
  allowed landing methods. ✏️ Results are cached in memory, keyed by `(snapshotSha,
  destination tip)`. The list view reads only this cache plus the tracking refs and never contacts a
  checkout. A cache entry is never stale, because a new tip means a new key.

### 3.5 Landings: one table for every way changes leave a CR

All four actions are a **landing** with the same lifecycle, recorded in one table. This replaces
v2's separate merge-attempt, checkout-sync and application-receipt tables. It also gives the CR
activity timeline for free.

```ts
type Landing = {
  id: string;
  requestNumber: number;
  revision: number;
  method: 'merge' | 'commit' | 'stage' | 'publish';
  location: BranchLocation;
  branch: string;
  beforeSha: string | null; // observed tip
  afterSha: string | null; // squash commit (merge/commit), null for stage
  candidateTreeSha: string;
  status: 'prepared' | 'done' | 'failed';
  completesRequest: boolean; // true when this landed into the CR's own destination
  actor: Actor;
  message: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};
```

| Method      | Where                    | What it does                                                               | CR status after                       |
| ----------- | ------------------------ | -------------------------------------------------------------------------- | ------------------------------------- |
| **merge**   | origin branch            | squash commit, normal push, read-back                                      | merged, if it is the CR's destination |
| **commit**  | branch in a checkout     | squash commit with a custom message; moves only that local branch          | merged, if it is the CR's destination |
| **stage**   | a checkout's current branch | index and working tree contain the result; no commit, no ref moves      | open                                  |
| **publish** | provider PR              | push an owned head branch, open/update the PR; merge only through the provider | merged when the provider merges   |

✏️ **Publish** is offered only when the CR's destination is an origin branch, because a PR needs a
base on the remote.

A CR becomes **merged** only when a landing with `completesRequest` is done. Committing into a
checkout branch other than the CR's destination, or staging anywhere, is a delivery: the CR stays
open and the timeline shows it.

## 4. Algorithms

### 4.1 Capture (create and refresh)

1. Resolve the source checkout, then inspect it through its adapter: attached branch, clean,
   `HEAD`, not shallow or partial. ~~LFS pointers present on the LFS server.~~ ✏️ If the proposal
   adds or changes Git LFS pointer files, capture is refused (`lfs_unsupported`). None of the
   current repositories use LFS. Support can come when one does.
2. Export a bundle of `HEAD`. Inspect again and reject if the branch, `HEAD` or cleanliness changed.
3. Under the store lock: verify and import the bundle into a temporary ref, refresh the destination
   tracking ref, require shared history, build the snapshot commit, reject an empty proposal, and
   create the `source/` and `rev/` refs in one `update-ref --stdin` transaction.
4. Persist the revision. If that fails, delete the refs. At startup, refs left without a database
   row are removed.

### 4.2 Candidate

`merge-tree --write-tree --merge-base=<revision base>` of the snapshot against the destination tip
that is current for this operation gives the candidate tree. ✏️ The merge base is always the
revision's own `baseSha` (the snapshot's parent), never one Git picks, so the candidate is exactly
the reviewed diff. Git's own pick goes wrong when the destination dropped commits the revision was
built on (a reset): it falls back to an older ancestor and lands those commits too, unreviewed. This
needs Git 2.40 or newer on the Hub host. Exit 1 is a conflict (report the paths); any other non-zero exit
is an error. Squash commit `M = commit-tree <tree> -p <tip>` with the message: the user's message,
otherwise the CR title plus `CR #N`.

Before any ref moves, verify that `M` has exactly one parent, that the parent is the observed tip,
and that the tree is the candidate tree. If review pins were supplied (agents), they must also
match: revision, destination, tip SHA and candidate tree.

### 4.3 Merge to origin

1. Under the destination lock `origin:<branch>`, read the repository policy. If the branch is
   protected, reject with `direct_merge_protected_branch` before preparing anything.
2. Under the store lock, fetch the tip `O`, build and verify `M`, and write the `history/before` ref
   and a `landed/` ref.
3. Persist the landing as `prepared`.
4. Run `git push origin <landed-ref>:refs/heads/<branch>`. The refspec is fixed: never `--force`,
   never `+`, never a caller-supplied ref.
5. Run `ls-remote` and require `M`, or a descendant of `M` during recovery. Then write the
   `history/after` ref and mark the landing and CR done.

A non-fast-forward rejection means the branch moved: mark the landing failed and reassess. A
transport error leaves the landing `prepared`. Startup recovery resolves every `prepared` origin
landing by reading the remote: if `M` is contained, finish; if the tip is still `O`, mark it failed;
anything else is failed with `concurrent_update`. Recovery never pushes.

### 4.4 Commit into a checkout

1. Under the ~~destination lock `checkout:<key>:<branch>`~~ ✏️ checkout lock `checkout:<key>`,
   inspect the checkout through its adapter. It must be running, and the branch must exist (or
   `createFrom` resolves).
2. Fetch the branch tip into its tracking ref, then build and verify `M` on that tip. ✏️ The
   author and committer are read in the checkout (`git config user.name` and `user.email`) and
   passed to `commit-tree` in the store as `GIT_AUTHOR_*`/`GIT_COMMITTER_*`.
3. Ship `M` to the checkout as a bundle, imported without moving any ref.
4. Move the branch:
   - **branch checked out in that checkout:** ~~require a clean tree and that `HEAD` is still the
     observed tip, then run `git merge --ff-only M` there.~~ ✏️ require that `HEAD` is still the
     observed tip and that no merge, rebase or cherry-pick is in progress. Then run
     `git -c core.hooksPath=/dev/null merge --ff-only M`. Unrelated uncommitted changes and
     untracked files are allowed and kept. Git itself refuses, and changes nothing, if a file the
     landing touches has local changes or would overwrite an untracked file. That is reported as
     `checkout_conflicts_local_changes` with the paths. `--ff-only` is the compare-and-swap: if
     `HEAD` moved after the inspection, `M` is no longer a fast-forward and Git refuses. The
     working tree follows.
   - **branch not checked out anywhere:** `git update-ref refs/heads/<branch> M <tip>`.
   - **branch checked out in a different worktree of that repository:** reject and name that
     worktree. Git does not move a branch under another worktree.
   - **new branch:** `git update-ref refs/heads/<branch> M <zero-sha>`, which only creates and
     fails if the branch already exists.
5. Record the before/after refs in the review store and mark the landing done.
6. ~~✏️ When the branch moved was checked out, every chat whose current worktree is that checkout gets
   a short notice in its next turn: "CR #N landed in this checkout; these files changed". Agents in
   container B otherwise find files changing under them without warning.~~ ✏️ *Removed 2026-10-29:*
   chats are only ever notified through subscriptions (§11, §14.6). A chat that cares about its
   checkout changing subscribes to `workspace.files_changed`, which already exists.

✏️ *Added 2026-10-29 (decision Q4):* the squash commit is authored and committed with **that
checkout's own Git identity**: `user.name` and `user.email` as resolved inside the checkout, so a
container's commit carries the identity configured there. If the checkout has no identity, the
landing is refused with `commit_identity_missing` and nothing moves. Origin merges (§4.3) still use
the host identity.

This is how U3 and U4 work: a CR from container A into `integration@drone:B:/work/repo` really
merges into B's branch. No Hub-owned branch and no sync queue are needed. If B is stopped, the CR
waits. The UI offers **Start drone and land**, or you land it later.

### 4.4a ✏️ Landing into a stopped drone (added 2026-10-29, decision Q1)

Reviewing and assessing a CR never needs the destination drone. Assessment uses the last fetched
tip and shows "as of <time>". Only commit and stage need the drone running.

- **User:** the land menu shows **Start drone and land** for a stopped destination. One click starts
  the drone, waits until it is ready, then runs the landing. Nothing starts without that click.
- **Agents:** `land_change_request` never starts a drone. It returns `checkout_unavailable` with the
  message "Drone B is stopped. Ask the user to start it or to land the CR." The agent reports this
  instead of retrying.
- If the drone fails to start, the landing is not attempted. The CR stays open and the error is shown
  on it.

### 4.5 Stage into a checkout

The same as 4.4 up to building the candidate, against the checkout's **current** `HEAD` (any
attached branch). Then generate the full binary `HEAD^{tree}..candidate` diff, run the whole
preflight, and apply it with `git apply --index`. Verify that `git write-tree` equals the candidate
tree.

✏️ Preconditions: the **index** must be empty (nothing already staged), so that `write-tree` proves
exactly what was staged. Unrelated working-tree changes and untracked files are allowed. A path the
CR touches must have no local changes and must not be an untracked file. The preflight
(`git apply --index --check`) enforces this and refuses with the paths. Nothing is written unless
the whole preflight passes. If the
candidate differs from the one last reviewed against the CR's destination, the result says so ("built
against `main@host` at abc123, which differs from the reviewed destination"). This is the existing
`applyToHostCheckout`, generalized to any checkout and any branch.

Conflicts are refused by default. A later opt-in mode may leave conflict markers.

### 4.6 Publish to a provider

Kept from v1 ~~and user-only~~: an owned mirror branch, PR open/update/merge/close, and auto-update.
✏️ Agents with the **Publish PRs** permission can open and update a CR's PR through
`publish_change_request` (§7). Merging the PR and turning auto-update off stay user-only. Closing
the CR still closes its PR, as in v1. One
change: updating the mirror uses force-with-lease **only on the DroneHub-owned mirror branch**,
which is the one place a rewrite is expected. The PR's base branch is never pushed by this path.

### 4.7 Revert

**Revert CR #N** creates a new CR whose snapshot reverses the landed squash commit on top of the
destination's current tip. It goes through review and landing like any other CR. Nothing is ever
reset.

## 5. Permissions

| Action                                    | Agents                                                                                                       | User   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------ |
| create, refresh, retarget, close own CR   | on by default                                                                                                | always |
| review tools and review workspaces        | always                                                                                                       | always |
| stage or commit into a checkout           | needs write access to the workspace holding that checkout: its own drone, or another drone or host folder granted with `grant_workspace_access` | always |
| merge to an unprotected origin branch     | per-chat **Merge to origin** permission, off by default                                                      | always |
| merge to a protected origin branch        | never                                                                                                        | never  |
| ~~publish,~~ merge PR, edit protected branches | never (not MCP tools)                                                                                  | always |
| ✏️ publish: open or update the CR's PR    | per-chat **Publish PRs** permission, off by default                                                          | always |

Reusing workspace grants means that "may this agent write into container B" has one answer across
files, terminals and CRs.

## 6. Protected branches and safety layers

Repository policy, edited in repository settings:

```ts
type RepositoryChangeRequestPolicy = { protectedOriginBranches: string[] }; // exact names
```

- When a repository is added, the list defaults to the origin's default branch (`origin/HEAD`). It
  is safe by default and you can remove it.
- It applies to **origin merges only**. Committing into a local checkout branch is never blocked,
  because it is local, reversible with the retained `before` ref, and pushed only by you.
- It is checked on the server at landing time, under the destination lock, so a policy change
  applies immediately to open CRs. No API or MCP call can bypass it.
- For a protected destination, the CR shows **Stage**, **Commit locally** (into any checkout on that
  branch) and **Publish PR**.

The layers, from cheapest to strongest:

1. **Remote rules (step zero, no code).** On GitHub, add a ruleset to each protected branch that
   blocks force pushes and restricts deletions for everyone. This alone makes the "one DroneHub bug
   deletes or replaces `main`" scenario impossible, whatever DroneHub's code does. When a GitHub
   repository is connected, DroneHub reads the active rules (`GET /repos/{owner}/{repo}/rules/branches/{branch}`)
   and shows a warning in repository settings for each protected branch that lacks them.
2. **The policy above.** It keeps DroneHub's own merge path away from those branches.
3. **Code invariants.** The single parent is the observed tip, the refspec is fixed, there is no
   force, and the remote is read back.
4. **Retained history.** Every landing keeps `before`/`after` refs in the review store, and the store
   holds every object it has fetched. Even if the branch were destroyed, the last tip DroneHub saw
   could be pushed back from the store.

✏️ *Added 2026-10-29 (decision Q3):* layer 1 is a **gate**, not just a warning. **Merge to origin**
is disabled for *every* branch of a repository until each of its protected branches has remote rules
that block force pushes and deletions ✏️ **for the identity DroneHub pushes with**. The server checks
the rules (with a short cache) as part of computing `allowedLandings` and again at landing time.

✏️ *Added in the review pass:* rules that DroneHub's own push identity can bypass protect nothing.
That is the case today: the `main-push` ruleset on `nerfZael/drone` blocks deletion, force pushes
and updates, but lists you as an "always" bypass actor, and DroneHub pushes with your SSH key. The
gate therefore checks:

- the branch has active ruleset rules of type `deletion` and `non_fast_forward`
  (`GET /repos/{o}/{r}/rules/branches/{b}`);
- none of those rulesets lists DroneHub's push identity as a bypass actor (read
  `bypass_actors` from `GET /repos/{o}/{r}/rulesets/{id}`).

~~So the gate can only open once DroneHub pushes with **its own identity** (see question 6), and
layer 5 below moves from "optional, later" to required for direct merge.~~ ✏️ *(Decisions Q6 and Q7)*
There are two ways to open the gate, and you choose per repository in repository settings:

- **Verified:** DroneHub pushes with its own deploy key (layer 5), and GitHub confirms that the
  rules apply to that key.
- **Accept the risk:** a checkbox reading "Allow direct merge without verified protection. A
  DroneHub bug could change or delete these branches." This is one checkbox for every case the gate
  can't verify: no deploy key, a private repository on GitHub Free with no rulesets, a plain Git
  server or local remote (decision Q5), and rules that DroneHub can bypass. It is user-only and
  never an MCP tool. It resets when the remote URL, the protected-branch list or the push identity
  changes.

Repository settings say why the gate is closed and offer both ways. Classic branch protection
(not rulesets) is not read. A branch protected only that way keeps the gate closed, with the message
"use a repository ruleset".

An empty protected list means there is nothing to check, so the gate is open. Removing the default
branch from the list is an explicit choice in repository settings. While the gate is closed, the CR shows stage,
commit and publish, plus a note: "Direct merge is off until `main` blocks force pushes and deletions
on GitHub." Repository settings link to the GitHub ruleset page.

~~✏️ *Added 2026-10-29 (decision Q5):* for a remote whose rules DroneHub can't read (a plain Git
server or a local bare remote), repository settings show a checkbox: "I've protected these branches
on the server: no force pushes, no deletions". Ticking it opens the gate for that repository. It is
a user-only setting, never an MCP tool, and it resets when the remote URL or the protected-branch
list changes, so you confirm it again for the new setup.~~ ✏️ Merged into the single "accept the
risk" checkbox below.
5. ~~**Optional, later:** a dedicated DroneHub Git identity, or a GitHub App, without bypass rights.
   This is worth doing when other people share the repositories, not before.~~ ✏️ **Optional,
   per repository (decision Q6):** a deploy key that DroneHub generates. You add it on GitHub with
   write access, and DroneHub then uses it for origin merges and mirror-branch pushes; fetches keep
   using your credentials. Deploy keys aren't bypass actors unless added, so your rules then bind
   DroneHub while you keep your own bypass. Without a deploy key, DroneHub pushes as you, and direct
   merge needs the "accept the risk" checkbox.

## 7. Agent tools (DroneHub MCP)

✏️ *Implementation:* chat permissions are granted per MCP tool, so the single `land_change_request`
below became three tools: `land_change_request` (commit or stage; needs write access to the
checkout's workspace), `merge_change_request` (needs **Merge to origin**; review pins required) and
`publish_change_request` (needs **Publish PRs**). Review pins are optional for commit, which is local
and reversible. `revert_change_request` is also an MCP tool. The create tool's source argument is
named `sourceCheckout`, because the MCP authorizer treats any argument called `source` as a drone.

```ts
list_repository_checkouts({ repository?: string })
create_change_request({
  title, description?,
  source?: string,                   // checkout ID; default = this chat's current worktree
  destinationBranch: string,                // ✏️ required: agents name where it lands
  destinationLocation: 'origin' | string,   // ✏️ required; checkout ID. Ask the user when unsure.
  createFrom?: string,
})
update_change_request({ number, title?, description?, refresh?, destinationBranch?, destinationLocation?, createFrom? })
close_change_request({ number })
land_change_request({
  number,
  method: 'merge' | 'commit' | 'stage',
  checkout?: string,                 // required for stage; for commit when it is not the CR destination
  branch?: string,                   // commit into a branch other than the destination
  message?: string,
  pins?: { revision, destinationSha, candidateTreeSha }, // required for agent merge/commit
})
// ✏️ added: open the CR's PR, or push the current revision to it if it is already open.
// Only for origin destinations; the result returns the PR URL to include in the chat reply.
publish_change_request({ number, draft?: boolean })
// review tools kept as-is: get_change_request, list_change_request_revisions,
// get_change_request_changes, get_change_request_diff, prepare_change_request_review,
// update_change_request_from_review
```

Every CR view includes `allowedLandings` computed by the server, for example
`[{method:'stage'}, {method:'commit', location:…}, {method:'publish'}]`. Errors are specific
(`direct_merge_protected_branch`, `checkout_dirty`, `checkout_unavailable`,
`branch_checked_out_elsewhere`, `destination_moved`, `conflict`) so an agent can recover. The create
result keeps the `CR #N` linking instruction.

## 8. UI

- **CR list:** repository-wide (already shipped). Each row shows the destination as
  `branch @ location`.
- **CR detail header:** source `branch @ checkout`, destination `branch @ location`, and stale,
  conflict or "as of <time>" state.
- **Land menu:** **Merge to origin** (hidden when the branch is protected, with the reason shown),
  **Commit to…** (a picker of checkouts that have the branch, with the destination preselected),
  **Stage in…** (a checkout picker, with the host main checkout first), and **Publish PR**. Commit
  and merge ask for a message, prefilled with the title.
- **Timeline:** revisions plus every landing (staged in X, committed to Y, merged, published,
  reverted), each with its SHAs.
- **Repository settings:** protected origin branches, plus the remote-rules ~~warning~~ ✏️ gate
  status for each branch (§6).

## 9. Storage and code

Tables: `change_requests`, `change_request_revisions`, `change_request_landings`,
`change_request_publications`. Lists, events and message cards are indexed by `repository_id`.

Proposed modules in `apps/drone/src/hub/change-requests/`:

- `checkout-adapter.ts`, with host and container implementations: inspect, export bundle, import
  bundle, fast-forward, `update-ref`, apply index. Runtime branching exists only here.
- `review-store.ts`: the per-repository bare store, refs, fetch and tracking refs, and gc.
- `capture.ts`, `assessment.ts`, `candidate.ts` (exists: `prepare-change-request-candidate.ts`).
- `landing-service.ts`: merge, commit, stage, recovery.
- `policy.ts`: protected branches and allowed landings.
- `publication/` (the current GitHub mirror, ported).
- ✏️ Review workspaces (`change-request-review-workspace.ts`) build their candidate from the
  destination's tracking ref, so they work for checkout destinations too.
- ✏️ The checked-out-elsewhere check reuses `checkedOutElsewhere` from `repo-worktrees.ts`.
- `change-request-service.ts` stays the orchestrator and runs no Git itself.

~~Locks: `dest:<location>:<branch>` (landings and policy writes for that branch), then
`store:<repositoryId>`. A checkout's own operations run inside the destination lock of the branch
being moved. Staging takes `dest:<checkout>:<HEAD branch>`. There are no other locks.~~

✏️ Locks, always taken in this order:

1. `origin:<repositoryId>`: every origin merge, every policy save and every gate change for that
   repository. Origin merges in one repository are serialized, which is fine at this scale, and a
   policy save can never interleave with a merge.
2. `checkout:<key>`: commit, stage and fetch for that checkout.
3. `store:<repositoryId>`: every review-store mutation, held only briefly.

Agents and you also run Git in checkouts outside DroneHub's locks, so the locks don't protect
against that. Git's own compare-and-swaps do: `update-ref <new> <old>`, `merge --ff-only`, and the
preflight before `apply --index`.

## 10. Cutover and build order

A single destructive cutover: drop the v1 CR tables, subscriptions and outbox rows for
`change_request`; delete `change-request-objects/` and `refs/drone/change-requests/**` in known host
repositories; start numbering at 1. No compatibility code.

1. Repository `id` column, checkout adapters, `list_repository_checkouts`, review store, capture
   from any checkout, and assessment against origin and checkout destinations.
2. The landing engine: commit and stage into checkouts (§4.4–4.5), then merge to origin with
   recovery (§4.3). Delete the temporary-worktree merger and the per-CR stores.
3. Policy, permissions through workspace grants, the remote-rules ~~warning~~ ✏️ gate and DroneHub's
   push identity, and the UI land menu and timeline.
4. Port publication. Revert CR.

### Tests that matter

- The matrix of source {host main, host worktree, container main, container worktree} × destination
  {origin, host checkout, other container, same container, other worktree}, for commit and stage,
  plus merge to origin.
- Stopped destination container: assessment "as of", landing refused with `checkout_unavailable`.
- Branch checked out elsewhere, dirty checkout, `HEAD` moved between inspect and land.
- Two CRs racing to one branch: exactly one lands, the other reports `destination_moved`.
- Process killed after push and before persistence: recovery finishes the landing without pushing
  again.
- Protected branch: merge rejected through the UI, HTTP, MCP and recovery; stage, commit and
  publish still offered.
- The fixed refspec: no code path can produce `--force`, a `+` refspec or a deletion (unit test the
  push command builder).

## 11. What v3 deliberately does not do

- **Hub-owned branches.** A local-only branch lives in its checkout. If that checkout is deleted, the
  branch is gone, but every CR revision survives.
- **Automatic follow-up syncing.** Checkouts are not updated after a merge, and nothing is queued for
  stopped containers. Updating a container branch from origin is a general "update branch" repo
  action, not part of CRs.
- **Capturing uncommitted work.** Rebasing, stashing, resetting or cleaning anyone's checkout.
- **Credentials in containers.**
- **Glob patterns** for protected branches. Add them if exact names ever become painful.
- ✏️ **Notifying chats any way other than subscriptions** (added 2026-10-29). Nothing in change
  requests wakes or messages a chat on its own. A chat hears about a CR only through a subscription
  it holds, including the one it gets automatically when it creates the CR (§14.6).

## 12. Open questions

1. ~~**Start drone and land.** Should landing into a stopped container start it automatically, or
   only offer the button?~~ ✅ **Decided 2026-10-29:** see §4.4a.
2. ~~**Agent commit into its own checkout.** Should committing into the agent's own drone's branches
   need the merge permission, or only its existing write access?~~ ✅ **Decided 2026-10-29:** write
   access only, as §5 says.
3. ~~**Remote-rules warning.** Only a warning, or should missing GitHub rules disable direct merge to
   *any* branch of that repository until they are added?~~ ✅ **Decided 2026-10-29:** disable direct
   merge for the whole repository until the rules exist (§6).
4. ~~**Local commit identity.** When committing into a checkout, use that checkout's Git identity, or
   always the host identity?~~ ✅ **Decided 2026-10-29:** the checkout's own identity (§4.4).
5. ~~✏️ *Added:* **Remotes that aren't GitHub.** DroneHub can't read branch rules on a plain Git
   server or a local bare remote, so the §6 gate can never open for them. Should direct merge stay
   off for those repositories, or should you be able to tick "I've protected these branches on the
   server" in repository settings?~~ ✅ **Decided 2026-10-29:** the checkbox (§6).
6. ~~**DroneHub's push identity.** Should DroneHub push with its own deploy key?~~ ✅ **Decided
   2026-10-29:** yes, if you set one up for that repository. It is never required (§6 layer 5).
7. ~~**GitHub repositories without rulesets.** Offer a checkbox, or keep direct merge off?~~ ✅
   **Decided 2026-10-29:** offer an "accept the risk" checkbox. It is the same single checkbox that
   covers every case the gate can't verify (§6).

## 13. ✏️ Implementation status (2026-10-29, branch `feat/change-requests-v3`)

Built and tested:

- Repository ids, checkout ids, the host and container checkout adapters, and
  `list_repository_checkouts`.
- The per-repository review store with tracking refs and cheap fetches (§3.3).
- Capture, refresh, retarget, revert, assessment with its cache, and review workspaces on the store.
- Landings: merge to origin, commit into a checkout, and stage into a checkout, plus recovery.
- The protected-branch policy, the gate (GitHub rules and bypass check), the accept-risk checkbox and
  the optional deploy key.
- Publication pushing from the store with the push identity, and drafts.
- Permissions: workspace write access for commit and stage, and the **Merge to origin** and
  **Publish PRs** toggles.
- UI: the land panel with **Start drone and land**, destination location and create-from, the
  timeline, Revert, the chat-card quick action, and the policy section in repository settings.
- The v1 reset migration.

Tests: `apps/drone/tests/node/change-requests-v3.test.ts` covers the matrix with real Git repositories
and simulated containers. The other change-request tests were updated.

Not done yet:

- ~~**§4.4 step 6, the notice to chats in a changed checkout.** The `notifyCheckoutChanged` hook exists
  but nothing is connected to it, because DroneHub has no "note for the next turn" mechanism yet.~~
  ✏️ Dropped (§11). The unconnected `notifyCheckoutChanged` hook is to be deleted from the code.
- **No run against real Docker containers or a real GitHub repository.** Containers are simulated by
  running their commands on host folders.

## 14. ✏️ Comments on change requests (built 2026-10-29, branch `feat/change-request-comments`)

~~Not built yet.~~ ✏️ Built as planned, with the differences listed in §14.11. Like GitHub pull-request comments, but every comment is pinned to an exact immutable
revision, so "outdated" is computed rather than guessed. Agents leaving review comments is one of the
main use cases.

### 14.1 What can be commented on

- **The change request** as a whole.
- **A file** in a revision.
- **A line or a range of lines**, on the new side (added or unchanged lines) or the old side (removed
  lines) of the diff.

Every comment can be replied to, which makes it a thread. A thread can be resolved and reopened.
Comments are allowed on open, merged and closed change requests.

### 14.2 Model

```ts
type ChangeRequestComment = {
  id: string;
  requestNumber: number;
  threadId: string; // the id of the first comment in the thread
  revision: number; // the revision the thread was started on
  anchor:
    | { kind: 'request' }
    | { kind: 'file'; path: string }
    | {
        kind: 'lines';
        path: string;
        side: 'new' | 'old';
        startLine: number;
        endLine: number;
        /** The commented lines as they were, shown when the thread is outdated. */
        excerpt: string;
      };
  body: string; // Markdown
  author: Actor; // a user or a chat
  createdAt: string;
  editedAt: string | null;
};

type ChangeRequestThreadState = {
  threadId: string;
  resolved: boolean;
  resolvedBy: Actor | null;
  resolvedAt: string | null;
};
```

Stored in `change_request_comments` and `change_request_threads`. Only the first comment of a thread
carries the anchor; replies inherit it.

### 14.3 Outdated threads

Anchors are computed against a revision when a CR is read, never rewritten in storage:

- **Request** threads never go out of date.
- **File** threads go out of date when the file is deleted or renamed away in the current revision.
- **Line** threads: DroneHub diffs the file between the thread's revision snapshot and the current
  revision snapshot (both are in the review store) and maps the line range through the hunks.
  - If no hunk touches the range, the thread moves to the mapped line numbers and stays current.
  - If any hunk touches it, or the file is gone, the thread is **outdated**. It stays in the
    conversation with its `excerpt` and revision number, and no longer appears inline in the diff.
- The result is cached per (thread, current revision), like assessments.

### 14.4 Permissions

- **Anyone can comment**, users and agents alike. Read access to the CR is enough, the same rule as
  the review tools.
- **Anyone can resolve and reopen** a thread.
- **Only the author** can edit or delete their own comment. Deleting the first comment of a thread
  that has replies keeps the thread and shows "comment deleted".

### 14.5 Agent tools

```ts
list_change_request_comments({ requestNumber, revision?, includeResolved?, includeOutdated? })
// Threads with their comments, each with current/outdated state and current line numbers.

comment_on_change_request({
  requestNumber,
  body,
  path?, // file or line comment
  side?: 'new' | 'old',
  startLine?, endLine?,
  revision?, // defaults to the current revision; the anchor is checked against it
  replyTo?, // a comment or thread id: adds a reply instead of a new thread
})

resolve_change_request_thread({ requestNumber, threadId, resolved: boolean })
edit_change_request_comment({ requestNumber, commentId, body }) // own comments only
delete_change_request_comment({ requestNumber, commentId }) // own comments only
```

`get_change_request` reports the number of open (unresolved, current) threads, so a reviewer or
author sees at a glance whether there is feedback.

### 14.6 Notifications: subscriptions only

- A new subscription event, **`change_request.comment.created`**, fires for every new comment and
  reply. Its payload names the thread, the anchor (path and current lines, or outdated), the author
  and the comment body.
- **A chat never hears its own comments**: events authored by the subscribing chat are not delivered
  to it.
- Comments are **not** CR updates: they do not bump the CR's state version and do not fire
  `change_request.updated`, so subscribers to updates aren't notified twice.
- Resolving, editing and deleting fire no events in the first version.
- **Auto-subscribe on creation:** when a chat creates a CR (including a revert), it is subscribed to
  that CR's `change_request.comment.created`, `change_request.merged` and `change_request.closed`
  events, like a chat is subscribed to chats it creates. `change_request.updated` is left out because
  it also fires for routine refreshes. `create_change_request` and `revert_change_request` take
  `subscribe: false` to opt out. The subscription ends on merged or closed, as CR subscriptions
  already do, so merged and closed CRs can still be commented on but the author no longer hears
  about it.
- Nothing else notifies chats (§11).

### 14.7 UI

- **Files changed:** a "+" in the diff gutter starts a line thread (drag across lines for a range);
  file headers get a "comment on file" action and show the file's thread count. Current threads
  show inline under their last line, with reply, resolve and reopen.
- **Overview:** a **Conversation** section merges request-level threads, file and line threads (with
  their file and lines), outdated threads (collapsed, marked outdated, showing the excerpt and
  revision) and the existing landing timeline, in time order. A box at the bottom adds a request
  comment.
- The CR list and chat cards show the count of open threads.

### 14.8 Not included

- **Syncing comments with GitHub pull requests**, in either direction. Not planned.
- Suggested changes ("apply this suggestion"), reactions, review approvals and required reviews.
- Mentions that notify someone: notifications stay with subscriptions.

### 14.9 Build order

1. Tables, routes, the outdated mapping and its tests (moved, outdated by edit, deleted file, renamed
   file, old-side lines).
2. MCP tools, the `change_request.comment.created` event with self-filtering, and auto-subscribe on
   create and revert.
3. UI: inline threads in the diff, file actions, the Conversation section, counts.
4. Remove the unused `notifyCheckoutChanged` hook (§4.4 step 6).

### 14.10 Decisions (2026-10-29)

- Agents can comment; that is a main use case.
- New comments never wake a chat by themselves; notifications only come through subscriptions.
- The CR's creator is auto-subscribed to comments, merged and closed (not updated), with an opt-out.
- A chat's own comments are not delivered to it.
- Only new comments and replies are events in v1; resolving is not.
- The checkout-changed notice (§4.4 step 6) is dropped.
- Anyone can resolve or reopen; only authors edit or delete their comments; merged and closed CRs
  accept comments.
- No GitHub comment sync, now or later.

### 14.11 ✏️ Implementation notes (2026-10-29)

- **Ranges are selected by shift-click**, not drag: click "+" on the first line, then shift-click "+"
  on the last.
- **Counts:** `openThreadCount` on a request counts unresolved threads, including outdated ones, so
  list views stay cheap. File rows count unresolved threads that are current on the viewed revision.
- **Delivery needed two rules in the subscription fan-out.** Comment events skip the "already seen
  this state version" baseline that change-request subscriptions use, because comments don't bump the
  version. They are also not delivered to the chat that wrote them.
- **Event payload:** it carries the thread's anchor as written on its revision. The agent calls
  `list_change_request_comments` for current line numbers.
- **Open views refresh on every thread change.**
  - Edits, deletes, resolves and reopens queue an internal `change_request.comments.changed` event.
  - That event only refreshes open Hub views; it is never a subscription event.
  - The request view carries `commentsUpdatedAt`, and the thread list reloads when it changes.
- **Threads on lines the diff doesn't show** are listed above the file's diff, under "On lines outside the
  shown diff", instead of disappearing.
- **The `notifyCheckoutChanged` hook is removed.**
- **Tests:**
  - `tests/node/change-request-comments.test.ts`: line mapping, and delivery with the self-filter and
    baseline exemption.
  - A comments scenario in `tests/node/change-requests-v3.test.ts`: anchors, threads moving or going
    outdated across revisions, replies, resolve, and author-only edit and delete.
  - Authorization tests for the comment tools.


## 15. ✏️ Stacked change requests (built 2026-10-29, branch `feat/stacked-change-requests`)

The plan and its decisions are in `todos/stacked-change-requests.md` (in the main checkout, not committed). What was built:

- **Detection.** A request is stacked on an open request when its destination is that request's source branch: the same branch in the same checkout, or the origin branch that the source branch tracks (`<branch>@{upstream}` is `origin/<branch>`). Upstream checks are cached for 5 minutes. When the checkout can't be read, such as a stopped drone, matching branch names count as stacked. Views carry `stackedOn`, `stackedBelow`, `stackedOnClosed`, `sourceAhead` and `landingNotes`.
- **A child lands into the parent's source branch** (Merge or Commit through the Hub). The parent gets a revision with origin `{ kind: 'stacked_landing', request }`, built straight from the landing commit already in the review store. It doesn't recapture the checkout, so a dirty or switched checkout doesn't block it. Landings on origin don't refresh a parent whose source is a checkout; `sourceAhead` shows once that checkout pulls.
- **A parent completes.** Each open child is retargeted to the parent's destination in one transaction, with a revision of origin `{ kind: 'restacked', onto }`.
  - **Base:** `merge-base(child source head, parent's landed source head)`, so the diff and commit list show only the child's own work.
  - **Landing:** ✏️ like every candidate (§4.2), it merges from the revision's base, here that fork point, so it applies only the child's own work onto the parent's squash commit. Real conflicts show as `conflicted` like any other request.
  - **If the move fails,** the child keeps its target and gets `lastError`.
- **`change_request.stack_updated`.** It is queued with each revision the stack causes, with payload `stack: { reason, otherRequest, revision }` and its own outbox key. Creators are auto-subscribed to it.
- **Locks.** The follow-up updates run after the landing's lock is released, so a parent and a child landing at the same time can't deadlock.
- **`sourceAhead`** compares the last revision captured from the source branch (`checkout` or `stacked_landing` origin) with the tracked tip of that branch. Like the destination tip, it updates when the request is refreshed.
- **UI.**
  - **List:** "Stacked on #N" and "New commits" chips.
  - **Detail:** strips for stacked-on (with Open #N), builds-on-this, parent-closed, and source-ahead (with Refresh).
  - **Land panel:** the landing notes.
  - **History:** a line explaining stack revisions.
- **Not covered yet:**
  - A parent merged through its GitHub pull request doesn't restack its children.
  - Landings confirmed by startup recovery don't run the follow-ups.
- **Tests:** seven real-repo scenarios in `tests/node/change-requests-v3.test.ts` (`stacks:`), and delivery in `tests/node/change-request-stack-events.test.ts`.
