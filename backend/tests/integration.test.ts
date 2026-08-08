import { describe, test, expect } from "bun:test";
import { api, authenticatedApi, signUpTestUser, expectStatus, connectWebSocket, connectAuthenticatedWebSocket, waitForMessage } from "./helpers";

describe("API Integration Tests", () => {
  let authToken: string;
  let userId: string;

  // ==================== Auth Setup ====================
  test("Sign up test user", async () => {
    const { token, user } = await signUpTestUser();
    authToken = token;
    userId = user.id;
    expect(authToken).toBeDefined();
    expect(userId).toBeDefined();
  });

  // ==================== Broker Migration ====================
  test("Broker endpoints remain unavailable until provisioning completes", async () => {
    const res = await authenticatedApi("/api/broker/credentials", authToken);
    await expectStatus(res, 503);
  });

  test("Broker endpoints without auth should fail", async () => {
    const res = await api("/api/broker/credentials");
    await expectStatus(res, 401);
  });

  test("Gateway health reports authenticated infrastructure state", async () => {
    const res = await authenticatedApi("/api/gateway-health", authToken);
    await expectStatus(res, 200);
    const data = await res.json();
    expect(data.nodeIdentifier).toBe("samsonmutuafx");
    expect(["CONNECTED", "DISCONNECTED"]).toContain(
      data.brokerInfrastructure.socketStatus
    );
    expect(data.brokerInfrastructure.targetZoneHub).toContain("Secaucus, New Jersey");
    expect(data.architectureGuardrails.oneMinuteRequestsBlocked).toBe(true);
    expect(data.architectureGuardrails.postgresWritesDeferred).toBe(true);
    expect(data.architectureGuardrails.orderTransmissionDisabled).toBe(true);
    expect(data.architectureGuardrails.antiLooseningRuleEnforced).toBe(true);
  });

  test("Gateway health requires authentication", async () => {
    const res = await api("/api/gateway-health");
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

});
