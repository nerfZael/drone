import { beforeEach, expect, test } from 'bun:test';
import { currentCanvasPlace, goBackToCanvasPlace, goToCanvasPlace, resetCanvasHistory, stepCanvasHistory } from '../src/droneHub/canvas/canvas-history';
import { EMPTY_CANVAS_BOARD, useDroneCanvasStore } from '../src/droneHub/canvas/use-drone-canvas-store';

const all = () => true;
const where = () => {
  const place = currentCanvasPlace();
  return `${place.scope}:${place.groupKeys.join('/')}`;
};

beforeEach(() => {
  resetCanvasHistory();
  useDroneCanvasStore.setState({ ...EMPTY_CANVAS_BOARD, droneBoards: {}, scope: 'topic', activeTopicId: 't', enteredGroupKeys: [] });
});

test('back leaves a group and forward goes into it again, as in a browser', () => {
  goToCanvasPlace({ scope: 'topic', topicId: 't', groupKeys: ['a'] });
  goToCanvasPlace({ scope: 'topic', topicId: 't', groupKeys: ['a', 'b'] });
  expect(stepCanvasHistory('back', all)).toBe(true);
  expect(where()).toBe('topic:a');
  expect(stepCanvasHistory('back', all)).toBe(true);
  expect(where()).toBe('topic:');
  expect(stepCanvasHistory('back', all)).toBe(false);
  expect(stepCanvasHistory('forward', all)).toBe(true);
  expect(stepCanvasHistory('forward', all)).toBe(true);
  expect(where()).toBe('topic:a/b');
  expect(stepCanvasHistory('forward', all)).toBe(false);
});

test('a breadcrumb jump is one step back; going somewhere new forgets what was ahead', () => {
  goToCanvasPlace({ scope: 'topic', topicId: 't', groupKeys: ['a', 'b'] });
  goToCanvasPlace({ scope: 'topic', topicId: 't', groupKeys: [] });
  stepCanvasHistory('back', all);
  expect(where()).toBe('topic:a/b');
  goToCanvasPlace({ scope: 'drone', topicId: 't', groupKeys: ['a', 'b'] });
  expect(stepCanvasHistory('forward', all)).toBe(false);
  stepCanvasHistory('back', all);
  expect(where()).toBe('topic:a/b');
});

test('places that are gone are skipped; a back with nothing remembered leaves forward to return', () => {
  goToCanvasPlace({ scope: 'topic', topicId: 'gone', groupKeys: [] });
  goToCanvasPlace({ scope: 'global', topicId: 'gone', groupKeys: [] });
  expect(stepCanvasHistory('back', (place) => place.topicId !== 'gone' || place.scope !== 'topic')).toBe(true);
  expect(where()).toBe('topic:');
  resetCanvasHistory();
  useDroneCanvasStore.setState({ scope: 'drone' });
  goBackToCanvasPlace({ ...currentCanvasPlace(), scope: 'global' });
  expect(stepCanvasHistory('back', all)).toBe(false);
  expect(stepCanvasHistory('forward', all)).toBe(true);
  expect(where()).toBe('drone:');
});
