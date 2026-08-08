import { describe, expect, test } from 'bun:test';
import { hasIntentTransferCapability } from '../src/routes/broker';

describe('broker operator routes', () => {
  test('requires the exact dedicated intent ownership transfer capability', () => {
    expect(hasIntentTransferCapability(undefined, 'transfer-token')).toBe(false);
    expect(hasIntentTransferCapability('transfer-token', undefined)).toBe(false);
    expect(hasIntentTransferCapability('short', 'transfer-token')).toBe(false);
    expect(hasIntentTransferCapability('transfer-tokem', 'transfer-token')).toBe(false);
    expect(hasIntentTransferCapability('transfer-token', 'transfer-token')).toBe(true);
  });
});