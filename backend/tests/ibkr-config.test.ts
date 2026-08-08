import { describe, expect, test } from 'bun:test';
import { getIBKRConfig } from '../src/config/ibkr-config';

describe('getIBKRConfig LIVE activation gates', () => {
  test('keeps transmission disabled by default', () => {
    const config = getIBKRConfig({ IBKR_PORT: '7496' });
    expect(config.tradingEnabled).toBe(false);
    expect(config.marketDataEnabled).toBe(false);
  });

  test('enables startup market data independently from transmission', () => {
    const config = getIBKRConfig({
      IBKR_PORT: '4001',
      IBKR_MARKET_DATA_ENABLED: 'true',
      IBKR_TRADING_ENABLED: 'false',
    });
    expect(config.marketDataEnabled).toBe(true);
    expect(config.tradingEnabled).toBe(false);
  });

  test('accepts IBKR client zero and rejects negative client IDs', () => {
    expect(getIBKRConfig({ IBKR_PORT: '4001', IBKR_CLIENT_ID: '0' }).clientId).toBe(0);
    expect(() => getIBKRConfig({
      IBKR_PORT: '4001',
      IBKR_CLIENT_ID: '-1',
    })).toThrow('non-negative integer');
  });

  test('rejects transmission through the non-live connector', () => {
    expect(() => getIBKRConfig({
      IBKR_EXPECTED_ACCOUNT_CLASS: 'NON_LIVE',
      IBKR_PORT: '7497',
      IBKR_TRADING_ENABLED: 'true',
      LIVE_TRADING_ENABLED: 'true',
      IBKR_ACCOUNT: 'U-LIVE',
      LIVE_DEPLOYMENT_HASH: 'deployment-1',
    })).toThrow('LIVE account class');
  });

  test('requires account and separate live capability', () => {
    expect(() => getIBKRConfig({
      IBKR_EXPECTED_ACCOUNT_CLASS: 'LIVE',
      IBKR_PORT: '7496',
      IBKR_TRADING_ENABLED: 'true',
    })).toThrow('explicit live account');
    expect(() => getIBKRConfig({
      IBKR_EXPECTED_ACCOUNT_CLASS: 'LIVE',
      IBKR_PORT: '7496',
      IBKR_TRADING_ENABLED: 'true',
      IBKR_ACCOUNT: 'U-LIVE',
    })).toThrow('LIVE_TRADING_ENABLED=true');
  });

  test('permits configuration only when every static LIVE gate is explicit', () => {
    const config = getIBKRConfig({
      IBKR_EXPECTED_ACCOUNT_CLASS: 'LIVE',
      IBKR_PORT: '7496',
      IBKR_TRADING_ENABLED: 'true',
      LIVE_TRADING_ENABLED: 'true',
      IBKR_ACCOUNT: 'U-LIVE',
      LIVE_DEPLOYMENT_HASH: 'deployment-1',
    });
    expect(config.expectedAccountClass).toBe('LIVE');
    expect(config.tradingEnabled).toBe(true);
    expect(config.expectedLiveAccountId).toBe('U-LIVE');
    expect(config.deploymentHash).toBe('deployment-1');
  });
});