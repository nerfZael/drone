/**
 * Branches a chat has worked in, kept in its metadata as `branchHistory`: appended each time it reports a worktree
 * (set_current_worktree), so a branch stays on the chat's Topics after the chat moves on to another one.
 */
export type BranchHistoryEntry = { branch: string; path: string; firstSeen: string; lastSeen: string };

const MAX_BRANCHES = 50;

export function parseBranchHistory(value: unknown): BranchHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: any) => {
    const branch = typeof raw?.branch === 'string' ? raw.branch.trim() : '';
    if (!branch) return [];
    const path = typeof raw?.path === 'string' ? raw.path : '';
    const firstSeen = typeof raw?.firstSeen === 'string' ? raw.firstSeen : '';
    const lastSeen = typeof raw?.lastSeen === 'string' ? raw.lastSeen : firstSeen;
    return [{ branch, path, firstSeen, lastSeen }];
  });
}

/** The history with the reported worktree's branch added, or seen again; the oldest go past 50. */
export function appendBranchHistory(
  value: unknown,
  worktree: { path?: unknown; branch?: unknown } | null | undefined,
  now = new Date().toISOString(),
): BranchHistoryEntry[] {
  const history = parseBranchHistory(value);
  const branch = typeof worktree?.branch === 'string' ? worktree.branch.trim() : '';
  if (!branch) return history;
  const path = typeof worktree?.path === 'string' ? worktree.path : '';
  const existing = history.find((entry) => entry.branch === branch);
  const next = existing
    ? history.map((entry) => (entry === existing ? { ...entry, path: path || entry.path, lastSeen: now } : entry))
    : [...history, { branch, path, firstSeen: now, lastSeen: now }];
  return next.slice(-MAX_BRANCHES);
}

/** A chat's branches from its metadata: its history, and the one it is in now. */
export function chatBranches(chat: any): Array<{ branch: string; path: string; current: boolean }> {
  const current = typeof chat?.currentWorktree?.branch === 'string' ? chat.currentWorktree.branch.trim() : '';
  const out = parseBranchHistory(chat?.branchHistory).map((entry) => ({ branch: entry.branch, path: entry.path, current: entry.branch === current }));
  if (current && !out.some((entry) => entry.branch === current)) {
    out.push({ branch: current, path: String(chat?.currentWorktree?.path ?? ''), current: true });
  }
  return out;
}
