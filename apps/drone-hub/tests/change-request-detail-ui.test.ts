import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

function source(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

describe('change request presentation', () => {
  test('defaults the list to open requests', () => {
    const dock = source('../src/droneHub/changeRequests/DroneChangeRequestsDock.tsx');

    expect(dock).toContain("React.useState<ChangeRequestFilter>('open')");
    expect(dock).toContain("setStatusFilter('open')");
  });

  test('opens linked requests from their title and uses pull-request-style state pills', () => {
    const cards = source('../src/droneHub/chat/LinkedChangeRequestCards.tsx');

    expect(cards).toContain('data-change-request-state="merged"');
    expect(cards).toContain('<MergedChangeRequestIcon />');
    expect(cards).toContain('changeRequestStatePillClassName(status)');
    expect(cards).toContain('title={`Open ${title}`}');
    expect(cards).toContain('getRepositoryChangeRequestByNumber(droneId, requestNumber)');
    expect(cards).not.toContain('Open in change requests');
  });

  test('loads the repository-wide change request collection for the selected drone context', () => {
    const dock = source('../src/droneHub/changeRequests/DroneChangeRequestsDock.tsx');
    const api = source('../src/droneHub/changeRequests/change-request-api.ts');

    expect(dock).toContain('listRepositoryChangeRequests(droneId)');
    expect(api).toContain('/api/change-requests?droneId=${encodeURIComponent(droneId)}');
  });

  test('keeps native review selection isolated from pull-request navigation state', () => {
    const changes = source('../src/droneHub/changes/DroneChangesDock.tsx');

    expect(changes).toContain(
      "React.useEffect(() => {\n    if (reviewOverride) return;\n    if (fixedContextMode === 'branch')",
    );
  });

  test('offers description and files-changed tabs for native and GitHub requests', () => {
    const detail = source('../src/droneHub/changeRequests/ChangeRequestDetail.tsx');
    const changes = source('../src/droneHub/changes/DroneChangesDock.tsx');
    const github = source('../../drone/src/hub/github-pull-requests.ts');

    expect(detail).toContain('label="Change request sections"');
    expect(detail).toContain("label: 'Description'");
    expect(detail).toContain("label: 'Files changed'");
    expect(detail).toContain('<ChangeRequestOverview');
    expect(detail).toContain('<ChangeRequestDetails');
    expect(detail).toContain("label: 'Details'");
    expect(changes).toContain('label="Pull request sections"');
    expect(changes).toContain('<PullRequestOverview payload={activePullRequestChanges} />');
    expect(changes).toContain('<PullRequestDetails payload={activePullRequestChanges} />');
    expect(github).toContain("body: String(pull?.body ?? '')");
  });

  test('lets reviewers select immutable revisions and inspect their source commits', () => {
    const detail = source('../src/droneHub/changeRequests/ChangeRequestDetail.tsx');
    const api = source('../src/droneHub/changeRequests/change-request-api.ts');

    expect(detail).toContain('aria-label="Change request revision"');
    expect(detail).toContain('Revision {revision.number}');
    // A revision's commits read in the conversation timeline, where it was pushed.
    expect(source('../src/droneHub/changeRequests/ChangeRequestTimeline.tsx')).toContain('revision.commits.map((commit) =>');
    expect(detail).toContain('loadChangeRequestDiff(request.number, path, selectedRevisionNumber)');
    expect(api).toContain('/revisions`');
    expect(api).toContain('revision=${encodeURIComponent(revision)}');
  });

  test('lands through one panel with merge, commit, stage and publish, and can start a stopped drone', () => {
    const detail = source('../src/droneHub/changeRequests/ChangeRequestDetail.tsx');
    const panel = source('../src/droneHub/changeRequests/ChangeRequestLandPanel.tsx');
    const api = source('../src/droneHub/changeRequests/change-request-api.ts');

    expect(detail).toContain('<ChangeRequestLandPanel');
    expect(panel).toContain('Nothing was committed or pushed.');
    expect(panel).toContain('Start drone and land');
    expect(panel).toContain("data?.code === 'checkout_unavailable'");
    expect(api).toContain('/land`');
  });
});
