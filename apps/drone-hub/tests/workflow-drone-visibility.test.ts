import { describe, expect, test } from 'bun:test';

import { isHiddenDrone, isWorkflowChildDrone } from '../src/droneHub/workflows/workflow-drone-visibility';

describe('workflow child drone visibility', () => {
  test('recognizes workflow-owned child drones without hiding ordinary fleet children', () => {
    expect(
      isWorkflowChildDrone({
        workflowChild: {
          ownerDroneId: 'owner',
          workflowId: 'workflow',
          runId: 'run',
          invocationId: 'invocation',
        },
      } as any),
    ).toBe(true);
    expect(isWorkflowChildDrone({ fleetParentId: 'owner' } as any)).toBe(false);
  });
});

describe('hidden drones', () => {
  test('hides workflow children and change request agent containers, not ordinary drones', () => {
    expect(isHiddenDrone({ workflowChild: { ownerDroneId: 'o', workflowId: 'w', runId: 'r', invocationId: 'i' } } as any)).toBe(true);
    expect(isHiddenDrone({ changeRequestAgents: { requestId: 'req', requestNumber: 4 } } as any)).toBe(true);
    expect(isHiddenDrone({ fleetParentId: 'owner' } as any)).toBe(false);
  });
});
