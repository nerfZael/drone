import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChangeRequestCheckoutView } from '@drone/hub-model/change-requests';

import { ChangeRequestCheckoutPicker } from '../src/droneHub/changeRequests/ChangeRequestCheckoutPicker';

const host = (path: string, label: string, branch: string, main = false): ChangeRequestCheckoutView => ({
  id: `host:${path}`,
  checkout: { runtime: 'host', path },
  label,
  droneId: null,
  droneName: null,
  available: true,
  branch,
  headSha: null,
  clean: true,
  isMainCheckout: main,
});

describe('ChangeRequestCheckoutPicker', () => {
  test('says the list is loading while it has none yet', () => {
    const html = renderToStaticMarkup(
      <ChangeRequestCheckoutPicker ariaLabel="Destination location" includeOrigin value="origin" onChange={() => {}} checkouts={[]} loading />,
    );
    expect(html).toContain('origin');
    expect(html).toContain('Loading checkouts…');
  });

  test('names the chosen checkout with its branch, and no loader once loaded', () => {
    const html = renderToStaticMarkup(
      <ChangeRequestCheckoutPicker
        ariaLabel="Checkout"
        value="host:/repo"
        onChange={() => {}}
        checkouts={[host('/repo/wt', 'Host worktree wt', 'feat/x'), host('/repo', 'StorySpark (host)', 'release/dev', true)]}
        loading={false}
      />,
    );
    expect(html).toContain('StorySpark (host) · release/dev');
    expect(html).not.toContain('Loading checkouts');
  });
});
