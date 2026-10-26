import { useDroneCanvasStore, type DroneCanvasScope } from './use-drone-canvas-store';

/**
 * Where the canvas has been, like a browser's history: the board (global, a topic and the groups gone into from it,
 * or the open drone's), so the mouse's back and forward buttons step through it. Kept for this window only.
 */
export type CanvasPlace = { scope: DroneCanvasScope; topicId: string | null; groupKeys: string[] };

const MAX_PLACES = 100;
const history = { back: [] as CanvasPlace[], forward: [] as CanvasPlace[] };

export function currentCanvasPlace(): CanvasPlace {
  const state = useDroneCanvasStore.getState();
  return { scope: state.scope, topicId: state.activeTopicId, groupKeys: state.enteredGroupKeys };
}

function samePlace(a: CanvasPlace, b: CanvasPlace): boolean {
  return a.scope === b.scope && a.topicId === b.topicId && a.groupKeys.join('\n') === b.groupKeys.join('\n');
}

function show(place: CanvasPlace) {
  useDroneCanvasStore.setState({ scope: place.scope, activeTopicId: place.topicId, enteredGroupKeys: place.groupKeys });
}

/** Goes to `place`, remembering where the canvas was; what was ahead is forgotten, as in a browser. */
export function goToCanvasPlace(place: CanvasPlace): void {
  const here = currentCanvasPlace();
  if (samePlace(here, place)) return;
  history.back.push(here);
  if (history.back.length > MAX_PLACES) history.back.shift();
  history.forward.length = 0;
  show(place);
}

/** Goes back to `place` without it being remembered: what the canvas leaves is ahead, for forward. */
export function goBackToCanvasPlace(place: CanvasPlace): void {
  const here = currentCanvasPlace();
  if (samePlace(here, place)) return;
  history.forward.push(here);
  show(place);
}

/**
 * Steps back (or forward) to the nearest place `isValid` still allows (a topic deleted since is skipped). False when
 * there is none.
 */
export function stepCanvasHistory(direction: 'back' | 'forward', isValid: (place: CanvasPlace) => boolean): boolean {
  const from = direction === 'back' ? history.back : history.forward;
  const to = direction === 'back' ? history.forward : history.back;
  const here = currentCanvasPlace();
  while (from.length > 0) {
    const place = from.pop()!;
    if (!isValid(place) || samePlace(place, here)) continue;
    to.push(here);
    show(place);
    return true;
  }
  return false;
}

/** Test hook. */
export function resetCanvasHistory(): void {
  history.back.length = 0;
  history.forward.length = 0;
}
