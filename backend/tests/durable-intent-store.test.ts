import { describe, expect, test } from 'bun:test';
import { assertIntentTransition } from '../src/services/durable-intent-store';

describe('durable intent state transitions', () => {
  test('routes submission timeout through reconciliation only', () => {
    expect(() => assertIntentTransition('SUBMITTING', 'UNKNOWN')).not.toThrow();
    expect(() => assertIntentTransition('UNKNOWN', 'RECONCILING')).not.toThrow();
    expect(() => assertIntentTransition('RECONCILING', 'BROKER_ACKNOWLEDGED')).not.toThrow();
    expect(() => assertIntentTransition('UNKNOWN', 'BROKER_ACKNOWLEDGED'))
      .toThrow('Invalid intent transition');
    expect(() => assertIntentTransition('UNKNOWN', 'SUBMITTING')).toThrow('Invalid intent transition');
  });

  test('separates broker acknowledgement from working, protection, and closure', () => {
    expect(() => assertIntentTransition('SUBMITTING', 'BROKER_ACKNOWLEDGED')).not.toThrow();
    expect(() => assertIntentTransition('BROKER_ACKNOWLEDGED', 'WORKING')).not.toThrow();
    expect(() => assertIntentTransition('WORKING', 'PARTIALLY_FILLED')).not.toThrow();
    expect(() => assertIntentTransition('PARTIALLY_FILLED', 'FILLED')).not.toThrow();
    expect(() => assertIntentTransition('FILLED', 'EXIT_PROTECTION_CONFIRMED')).not.toThrow();
    expect(() => assertIntentTransition('EXIT_PROTECTION_CONFIRMED', 'CLOSED')).not.toThrow();
  });

  test('does not reopen terminal intents', () => {
    expect(() => assertIntentTransition('CLOSED', 'SUBMITTING')).toThrow('Invalid intent transition');
    expect(() => assertIntentTransition('REJECTED', 'RESERVED')).toThrow('Invalid intent transition');
  });
});