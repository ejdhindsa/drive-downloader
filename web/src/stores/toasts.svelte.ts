export type ToastVariant = 'success' | 'danger' | 'info';

export interface ToastAction {
  label: string;
  run: () => void | Promise<void>;
}

export interface ToastItem {
  id: number;
  variant: ToastVariant;
  message: string;
  action?: ToastAction;
}

class ToastStore {
  items = $state<ToastItem[]>([]);
  private nextId = 1;
  private timers = new Map<number, ReturnType<typeof setTimeout>>();

  push(
    variant: ToastVariant,
    message: string,
    action?: ToastAction,
    durationMs = action ? 10_000 : 4500,
  ) {
    const id = this.nextId++;
    this.items.push({ id, variant, message, action });

    if (durationMs > 0) {
      const timer = setTimeout(() => this.dismiss(id), durationMs);
      this.timers.set(id, timer);
    }
  }

  async runAction(item: ToastItem) {
    this.dismiss(item.id);
    try {
      await item.action?.run();
    } catch (err) {
      this.push('danger', err instanceof Error ? err.message : 'That did not work');
    }
  }

  dismiss(id: number) {
    const timer = this.timers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
    this.items = this.items.filter((item) => item.id !== id);
  }
}

export const toasts = new ToastStore();
