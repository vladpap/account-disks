import { describe, expect, it } from 'vitest';
import { createRefreshBus } from './refresh-bus.js';

/**
 * Decision #5 (issue #45): after a successful save the summary and the
 * lists refresh immediately. The screens own their fetching (tickets
 * #41/#43); this bus is the seam the intake sheet signals through — a
 * pure pub/sub so the emit is testable without a DOM.
 */

describe('createRefreshBus', () => {
  it('notifies every subscriber when emitted', () => {
    const bus = createRefreshBus();
    let firstNotifications = 0;
    let secondNotifications = 0;
    bus.subscribe(() => {
      firstNotifications += 1;
    });
    bus.subscribe(() => {
      secondNotifications += 1;
    });

    bus.emit();

    expect(firstNotifications).toBe(1);
    expect(secondNotifications).toBe(1);
  });

  it('stops notifying a listener after its unsubscribe function ran', () => {
    const bus = createRefreshBus();
    let notifications = 0;
    const unsubscribe = bus.subscribe(() => {
      notifications += 1;
    });

    bus.emit();
    unsubscribe();
    bus.emit();

    expect(notifications).toBe(1);
  });

  it('survives an emit with no subscribers', () => {
    const bus = createRefreshBus();
    expect(() => bus.emit()).not.toThrow();
  });

  it('lets a listener unsubscribed twice stay consistent', () => {
    const bus = createRefreshBus();
    let notifications = 0;
    const unsubscribe = bus.subscribe(() => {
      notifications += 1;
    });

    unsubscribe();
    unsubscribe();
    bus.emit();

    expect(notifications).toBe(0);
  });
});