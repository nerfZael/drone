# Sidebar performance check

`run.sh` starts an isolated Hub from this checkout, seeds it to the size of a busy real Hub (200 host drones,
~350 chats, 10 groups), and drives the desktop UI with Playwright. Each sidebar action is timed from your last
input (click, key, drop) to the first visible change: create chat, draft disappearing on click-away, create
group, drag a drone into a group, reorder, delete chat, delete drone, create drone.

It runs every action twice: with the Hub as it is, and with every write delayed by 2 s. An action that waits
for the Hub shows up as ~2 s in the second pass. `FAIL=1` adds a pass where every write fails, to check that
each change rolls back. `lostAfterShownMs` is non-null when a change showed, went away and came back (a flicker).

Build `apps/drone` and `apps/drone-hub` first. Needs Chrome (`CHROME=/path/to/chrome` if not
`/usr/bin/google-chrome`) and ~10 GB of memory for 200 host drone daemons (`DRONES=60` for a lighter run).

Result on 2026-11-02: every action showed in 20–100 ms in both passes, except delete chat and delete drone, which
by design keep the row with a spinner until the Hub confirms (so ~2 s in the delayed pass). Deleting 15 drones at
once blocked the page for 62 ms in total (was 884 ms); 20 chats at once took 5.6 s with 1 s writes (was ~40 s, one
request after another).
