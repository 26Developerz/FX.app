import { describe, test, expect } from "bun:test";
import { api, authenticatedApi, signUpTestUser, expectStatus, connectWebSocket, connectAuthenticatedWebSocket, waitForMessage } from "./helpers";

describe("API Integration Tests", () => {
  let authToken: string;
  let userId: string;
  let oandaCredentialsSaved = false;

  // ==================== Auth Setup ====================
  test("Sign up test user", async () => {
    const { token, user } = await signUpTestUser();
    authToken = token;
    userId = user.id;
    expect(authToken).toBeDefined();
    expect(userId).toBeDefined();
  });

  // ==================== OANDA Credentials ====================
  test("Save OANDA credentials", async () => {
    const res = await authenticatedApi("/api/oanda/credentials", authToken, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: "test-key-12345",
        account_id: "acc-123456",
        environment: "practice",
      }),
    });
    await expectStatus(res, 201, 400, 502);
    if (res.status === 201) {
      const data = await res.json();
      expect(data.id).toBeDefined();
      expect(data.account_id).toBe("acc-123456");
      expect(data.api_key_masked).toBeDefined();
      expect(data.environment).toBe("practice");
      expect(data.is_active).toBeDefined();
      expect(data.authenticated).toBe(true);
      expect(data.balance).toBeDefined();
      expect(data.currency).toBeDefined();
      expect(data.created_at).toBeDefined();
      oandaCredentialsSaved = true;
    }
  });

  test("Get OANDA credentials", async () => {
    const res = await authenticatedApi("/api/oanda/credentials", authToken);
    await expectStatus(res, oandaCredentialsSaved ? 200 : 404);
    if (res.status === 200) {
      const data = await res.json();
      expect(data.id).toBeDefined();
      expect(data.account_id).toBe("acc-123456");
      expect(data.api_key_masked).toBeDefined();
      expect(data.environment).toBe("practice");
      expect(data.is_active).toBeDefined();
    }
  });

  test("Get OANDA credentials without auth should fail", async () => {
    const res = await api("/api/oanda/credentials");
    await expectStatus(res, 401);
  });

  test("Save OANDA credentials without auth should fail", async () => {
    const res = await api("/api/oanda/credentials", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: "test-key",
        account_id: "acc-123",
        environment: "practice",
      }),
    });
    await expectStatus(res, 401);
  });

  // ==================== OANDA Account ====================
  test("Get OANDA account summary", async () => {
    const res = await authenticatedApi("/api/oanda/account", authToken);
    // May return 502 if OANDA API is unavailable, or 404 if credentials not found
    await expectStatus(res, 200, 401, 404, 502);
  });

  test("Get OANDA account summary without auth should fail", async () => {
    const res = await api("/api/oanda/account");
    await expectStatus(res, 401);
  });

  // ==================== OANDA Prices ====================
  test("Get OANDA prices", async () => {
    const res = await authenticatedApi("/api/oanda/prices", authToken);
    // May return 502 if OANDA API is unavailable, or 404 if credentials not found
    await expectStatus(res, 200, 401, 404, 502);
  });

  test("Get OANDA prices without auth should fail", async () => {
    const res = await api("/api/oanda/prices");
    await expectStatus(res, 401);
  });

  // ==================== OANDA Instruments ====================
  test("Scan OANDA instruments", async () => {
    const res = await authenticatedApi("/api/oanda/instruments", authToken);
    // May return 502 if OANDA API is unavailable, or 400 on validation errors
    await expectStatus(res, 200, 400, 401, 502);
    if (res.status === 200) {
      const data = await res.json();
      expect(data.top_pairs).toBeDefined();
      expect(Array.isArray(data.top_pairs)).toBe(true);
      expect(data.scanned_count).toBeDefined();
    }
  });

  test("Scan OANDA instruments without auth should fail", async () => {
    const res = await api("/api/oanda/instruments");
    await expectStatus(res, 401);
  });

  // ==================== Trading Session Management ====================
  test("Start trading session", async () => {
    const res = await authenticatedApi("/api/trading/start", authToken, {
      method: "POST",
    });
    await expectStatus(res, 200, 401, 404);
    if (res.status === 200) {
      const data = await res.json();
      expect(data.id).toBeDefined();
      expect(data.is_running).toBeDefined();
      expect(data.started_at).toBeDefined();
    }
  });

  test("Start trading session without auth should fail", async () => {
    const res = await api("/api/trading/start", {
      method: "POST",
    });
    await expectStatus(res, 401);
  });

  test("Get trading session status", async () => {
    const res = await authenticatedApi("/api/trading/status", authToken);
    await expectStatus(res, 200, 401, 404);
    if (res.status === 200) {
      const data = await res.json();
      expect(data.id).toBeDefined();
      expect(data.is_running).toBeDefined();
      expect(data.started_at).toBeDefined();
    }
  });

  test("Get trading session status without auth should fail", async () => {
    const res = await api("/api/trading/status");
    await expectStatus(res, 401);
  });

  test("Stop trading session", async () => {
    const res = await authenticatedApi("/api/trading/stop", authToken, {
      method: "POST",
    });
    await expectStatus(res, 200, 401);
    if (res.status === 200) {
      const data = await res.json();
      expect(data.id).toBeDefined();
      expect(data.is_running).toBeDefined();
      expect(data.stopped_at).toBeDefined();
    }
  });

  test("Stop trading session without auth should fail", async () => {
    const res = await api("/api/trading/stop", {
      method: "POST",
    });
    await expectStatus(res, 401);
  });

  // ==================== Trades ====================
  test("List trades", async () => {
    const res = await authenticatedApi("/api/trades", authToken);
    await expectStatus(res, 200, 401);
    if (res.status === 200) {
      const data = await res.json();
      expect(data.trades).toBeDefined();
      expect(Array.isArray(data.trades)).toBe(true);
      expect(data.total).toBeDefined();
    }
  });

  test("List trades with status filter", async () => {
    const res = await authenticatedApi("/api/trades?status=open", authToken);
    await expectStatus(res, 200, 401);
  });

  test("List trades with limit and offset", async () => {
    const res = await authenticatedApi("/api/trades?limit=10&offset=0", authToken);
    await expectStatus(res, 200, 401);
  });

  test("List trades without auth should fail", async () => {
    const res = await api("/api/trades");
    await expectStatus(res, 401);
  });

  test("Get trade by valid UUID (not found)", async () => {
    const res = await authenticatedApi("/api/trades/00000000-0000-0000-0000-000000000000", authToken);
    await expectStatus(res, 404, 401);
  });

  test("Get trade by invalid UUID format", async () => {
    const res = await authenticatedApi("/api/trades/invalid-uuid", authToken);
    await expectStatus(res, 400, 401);
  });

  test("Get trade without auth should fail", async () => {
    const res = await api("/api/trades/00000000-0000-0000-0000-000000000000");
    await expectStatus(res, 401);
  });

  // ==================== Close All Trades ====================
  test("Close all trades", async () => {
    const res = await authenticatedApi("/api/trading/close-all", authToken, {
      method: "POST",
    });
    await expectStatus(res, 200, 401, 404);
    if (res.status === 200) {
      const data = await res.json();
      expect(data.closed_count).toBeDefined();
      expect(typeof data.closed_count).toBe("number");
    }
  });

  test("Close all trades without auth should fail", async () => {
    const res = await api("/api/trading/close-all", {
      method: "POST",
    });
    await expectStatus(res, 401);
  });

  // ==================== Engine Pairs ====================
  test("Get current trading session selected pairs", async () => {
    const res = await authenticatedApi("/api/engine/pairs", authToken);
    await expectStatus(res, 200, 401);
    if (res.status === 200) {
      const data = await res.json();
      expect(data.pairs).toBeDefined();
      expect(Array.isArray(data.pairs)).toBe(true);
    }
  });

  test("Get current trading session selected pairs without auth should fail", async () => {
    const res = await api("/api/engine/pairs");
    await expectStatus(res, 401);
  });
});
