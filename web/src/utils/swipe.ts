import type { Action } from 'svelte/action';

export interface SwipeActions {
  left?: () => void;
  right?: () => void;
}

const TRIGGER_PX = 90;

/** Horizontal swipes for touch screens. Vertical scrolling and mouse drags are left alone. */
export const swipe: Action<HTMLElement, SwipeActions> = (node, initial) => {
  let actions = initial;
  let start: { x: number; y: number; id: number } | null = null;
  let distance = 0;

  const reset = () => {
    start = null;
    distance = 0;
    node.style.transform = '';
    node.style.transition = '';
    delete node.dataset.swipe;
  };

  const onDown = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || (event.target as Element).closest('pre, input, a')) return;
    start = { x: event.clientX, y: event.clientY, id: event.pointerId };
  };

  const onMove = (event: PointerEvent) => {
    if (!start || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x;
    if (distance === 0 && Math.abs(dx) < 12) return;
    distance = (dx < 0 ? actions.left : actions.right) ? dx : 0;
    if (distance !== 0) node.setPointerCapture(event.pointerId);
    node.style.transition = 'none';
    node.style.transform = `translateX(${distance}px)`;
    if (Math.abs(distance) >= TRIGGER_PX) node.dataset.swipe = distance < 0 ? 'left' : 'right';
    else delete node.dataset.swipe;
  };

  const onUp = () => {
    const run =
      Math.abs(distance) < TRIGGER_PX ? undefined : distance < 0 ? actions.left : actions.right;
    reset();
    run?.();
  };

  node.addEventListener('pointerdown', onDown);
  node.addEventListener('pointermove', onMove);
  node.addEventListener('pointerup', onUp);
  node.addEventListener('pointercancel', reset);
  return {
    update: (next) => {
      actions = next;
    },
    destroy: () => {
      node.removeEventListener('pointerdown', onDown);
      node.removeEventListener('pointermove', onMove);
      node.removeEventListener('pointerup', onUp);
      node.removeEventListener('pointercancel', reset);
    },
  };
};
