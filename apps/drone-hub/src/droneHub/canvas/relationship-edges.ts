import {
  buildLineagePath,
  resolveLineageEndpoint,
  type CanvasRect,
} from './lineage-geometry';

export type CanvasRelationshipEdge = {
  key: string;
  path: string;
  variant: 'lineage' | 'assigned' | 'chat-owner' | 'chat-fork' | 'chat-created' | 'chat-worktree';
};

type RelationshipCanvasNode = {
  droneId: string;
};

type BuildCanvasRelationshipEdgesParams = {
  preferredNodeByDroneId: Record<string, RelationshipCanvasNode>;
  droneNodeByDroneId?: Record<string, RelationshipCanvasNode>;
  chatNodesByDroneId?: Record<string, RelationshipCanvasNode[]>;
  renderedNodeBoundsById: Record<string, CanvasRect>;
  fallbackNodeBoundsById: Record<string, CanvasRect>;
  fleetParentIdByDroneId: Record<string, string>;
  fleetAssignedIdsByDroneId: Record<string, string[]>;
  /** Canvas node id of a forked chat -> canvas node id of the chat it branched from. */
  forkSourceNodeIdByNodeId?: Record<string, string>;
  /** Canvas node id of a chat -> canvas node id of the chat that created it through the DroneHub tools. */
  createdSourceNodeIdByNodeId?: Record<string, string>;
  /** Canvas node id of a chat -> canvas node id of the worktree it said it works in, when that worktree has a card. */
  worktreeNodeIdByChatNodeId?: Record<string, string>;
};

export function buildCanvasRelationshipEdges({
  preferredNodeByDroneId,
  droneNodeByDroneId = {},
  chatNodesByDroneId = {},
  renderedNodeBoundsById,
  fallbackNodeBoundsById,
  fleetParentIdByDroneId,
  fleetAssignedIdsByDroneId,
  forkSourceNodeIdByNodeId = {},
  createdSourceNodeIdByNodeId = {},
  worktreeNodeIdByChatNodeId = {},
}: BuildCanvasRelationshipEdgesParams): CanvasRelationshipEdge[] {
  const edges: CanvasRelationshipEdge[] = [];

  for (const [droneId, droneNode] of Object.entries(droneNodeByDroneId)) {
    const source = renderedNodeBoundsById[droneNode.droneId] ?? fallbackNodeBoundsById[droneNode.droneId];
    if (!source) continue;
    for (const chatNode of chatNodesByDroneId[droneId] ?? []) {
      // A copy hangs off the chat it came from; that chat's own line already leads to the drone.
      const forkSourceNodeId = forkSourceNodeIdByNodeId[chatNode.droneId];
      if (forkSourceNodeId && (renderedNodeBoundsById[forkSourceNodeId] ?? fallbackNodeBoundsById[forkSourceNodeId])) continue;
      const target = renderedNodeBoundsById[chatNode.droneId] ?? fallbackNodeBoundsById[chatNode.droneId];
      if (!target) continue;
      const { startX, startY, endX, endY } = resolveLineageEndpoint(source, target);
      edges.push({
        key: `${droneNode.droneId}~>${chatNode.droneId}`,
        path: buildLineagePath(startX, startY, endX, endY),
        variant: 'chat-owner',
      });
    }
  }

  for (const [childDroneId, parentDroneId] of Object.entries(fleetParentIdByDroneId)) {
    const childNode = preferredNodeByDroneId[childDroneId];
    const parentNode = preferredNodeByDroneId[parentDroneId];
    if (!childNode || !parentNode) continue;
    const source = renderedNodeBoundsById[parentNode.droneId] ?? fallbackNodeBoundsById[parentNode.droneId];
    const target = renderedNodeBoundsById[childNode.droneId] ?? fallbackNodeBoundsById[childNode.droneId];
    if (!source || !target) continue;
    const { startX, startY, endX, endY } = resolveLineageEndpoint(source, target);
    edges.push({
      key: `${parentDroneId}->${childDroneId}`,
      path: buildLineagePath(startX, startY, endX, endY),
      variant: 'lineage',
    });
  }

  for (const [ownerDroneId, assignedDroneIds] of Object.entries(fleetAssignedIdsByDroneId)) {
    const ownerNode = preferredNodeByDroneId[ownerDroneId];
    if (!ownerNode) continue;
    for (const assignedDroneId of assignedDroneIds) {
      const targetNode = preferredNodeByDroneId[assignedDroneId];
      if (!targetNode) continue;
      const source = renderedNodeBoundsById[ownerNode.droneId] ?? fallbackNodeBoundsById[ownerNode.droneId];
      const target = renderedNodeBoundsById[targetNode.droneId] ?? fallbackNodeBoundsById[targetNode.droneId];
      if (!source || !target) continue;
      const { startX, startY, endX, endY } = resolveLineageEndpoint(source, target);
      edges.push({
        key: `${ownerDroneId}=>${assignedDroneId}`,
        path: buildLineagePath(startX, startY, endX, endY),
        variant: 'assigned',
      });
    }
  }

  for (const [forkNodeId, sourceNodeId] of Object.entries(forkSourceNodeIdByNodeId)) {
    const source = renderedNodeBoundsById[sourceNodeId] ?? fallbackNodeBoundsById[sourceNodeId];
    const target = renderedNodeBoundsById[forkNodeId] ?? fallbackNodeBoundsById[forkNodeId];
    if (!source || !target) continue;
    const { startX, startY, endX, endY } = resolveLineageEndpoint(source, target);
    edges.push({
      key: `${sourceNodeId}|>${forkNodeId}`,
      path: buildLineagePath(startX, startY, endX, endY),
      variant: 'chat-fork',
    });
  }

  for (const [createdNodeId, creatorNodeId] of Object.entries(createdSourceNodeIdByNodeId)) {
    const source = renderedNodeBoundsById[creatorNodeId] ?? fallbackNodeBoundsById[creatorNodeId];
    const target = renderedNodeBoundsById[createdNodeId] ?? fallbackNodeBoundsById[createdNodeId];
    if (!source || !target) continue;
    const { startX, startY, endX, endY } = resolveLineageEndpoint(source, target);
    edges.push({
      key: `${creatorNodeId}*>${createdNodeId}`,
      path: buildLineagePath(startX, startY, endX, endY),
      variant: 'chat-created',
    });
  }

  for (const [chatNodeId, worktreeNodeId] of Object.entries(worktreeNodeIdByChatNodeId)) {
    const source = renderedNodeBoundsById[chatNodeId] ?? fallbackNodeBoundsById[chatNodeId];
    const target = renderedNodeBoundsById[worktreeNodeId] ?? fallbackNodeBoundsById[worktreeNodeId];
    if (!source || !target) continue;
    const { startX, startY, endX, endY } = resolveLineageEndpoint(source, target);
    edges.push({
      key: `${chatNodeId}#>${worktreeNodeId}`,
      path: buildLineagePath(startX, startY, endX, endY),
      variant: 'chat-worktree',
    });
  }

  return edges;
}
