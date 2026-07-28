import React, { useState, useRef, useEffect } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Modal,
  Animated,
  ActivityIndicator,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { COLORS } from "@/constants/Colors";
import { useAuth } from "@/contexts/AuthContext";
import { apiPost, apiGet } from "@/utils/api";
import {
  User,
  LogOut,
  Link2,
  Settings,
  Shield,
  AlertTriangle,
  ChevronRight,
  CheckCircle,
  XCircle,
  X,
} from "lucide-react-native";

// ─── Types ───────────────────────────────────────────────────────────────────

interface OandaStatus {
  connected: boolean;
  accountId?: string;
  environment?: "PRACTICE" | "LIVE";
  maskedKey?: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getInitials(name?: string, email?: string): string {
  if (name) {
    const parts = name.trim().split(" ");
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return parts[0].slice(0, 2).toUpperCase();
  }
  if (email) return email.slice(0, 2).toUpperCase();
  return "FX";
}

// ─── Confirm Modal ────────────────────────────────────────────────────────────

function ConfirmModal({
  visible,
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
  danger,
}: {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
}) {
  const scaleAnim = useRef(new Animated.Value(0.85)).current;
  const opacityAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      Animated.parallel([
        Animated.spring(scaleAnim, { toValue: 1, useNativeDriver: true, damping: 18, stiffness: 200 }),
        Animated.timing(opacityAnim, { toValue: 1, duration: 200, useNativeDriver: true }),
      ]).start();
    } else {
      scaleAnim.setValue(0.85);
      opacityAnim.setValue(0);
    }
  }, [visible]);

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onCancel}>
      <Animated.View style={[styles.modalOverlay, { opacity: opacityAnim }]}>
        <Animated.View style={[styles.modalCard, { transform: [{ scale: scaleAnim }] }]}>
          <View style={styles.modalHeader}>
            <AlertTriangle size={24} color={danger ? COLORS.danger : COLORS.warning} />
            <Text style={styles.modalTitle}>{title}</Text>
            <TouchableOpacity onPress={onCancel} style={styles.modalClose}>
              <X size={18} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>
          <Text style={styles.modalMessage}>{message}</Text>
          <View style={styles.modalButtons}>
            <TouchableOpacity style={styles.modalCancelBtn} onPress={onCancel} activeOpacity={0.7}>
              <Text style={styles.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modalConfirmBtn, { backgroundColor: danger ? COLORS.danger : COLORS.primary }]}
              onPress={onConfirm}
              activeOpacity={0.8}
            >
              <Text style={styles.modalConfirmText}>{confirmLabel}</Text>
            </TouchableOpacity>
          </View>
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

// ─── Main Screen ─────────────────────────────────────────────────────────────

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, signOut } = useAuth();

  const [oanda, setOanda] = useState<OandaStatus>({ connected: false });
  const [oandaLoading, setOandaLoading] = useState(true);
  const [activePairs, setActivePairs] = useState<string[]>([]);
  const [showCloseAllModal, setShowCloseAllModal] = useState(false);
  const [showStopModal, setShowStopModal] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [signOutLoading, setSignOutLoading] = useState(false);

  useEffect(() => {
    fetchOandaStatus();
    fetchActivePairs();
  }, []);

  const fetchOandaStatus = async () => {
    console.log("[API] GET /api/oanda/credentials");
    try {
      const data = await apiGet<{ connected: boolean; account_id?: string; environment?: string }>("/api/oanda/credentials");
      setOanda({
        connected: data.connected,
        accountId: data.account_id,
        environment: data.environment?.toUpperCase() as "PRACTICE" | "LIVE" | undefined,
        maskedKey: data.connected ? "••••••••••••••••••••" : undefined,
      });
    } catch (e) {
      console.error("[API] OANDA credentials check failed:", e);
      setOanda({ connected: false });
    } finally {
      setOandaLoading(false);
    }
  };

  const fetchActivePairs = async () => {
    try {
      const data = await apiGet<{ pairs: string[] }>("/api/engine/pairs");
      setActivePairs(data.pairs);
    } catch (e) {
      // silently fail, keep empty
    }
  };

  const handleSignOut = async () => {
    console.log("[Action] Sign out pressed");
    setSignOutLoading(true);
    try {
      await signOut();
    } catch (e) {
      console.error("[Action] Sign out failed:", e);
    } finally {
      setSignOutLoading(false);
    }
  };

  const handleCloseAll = async () => {
    console.log("[Action] Close all trades confirmed");
    setShowCloseAllModal(false);
    setActionLoading(true);
    try {
      await apiPost("/api/trading/close-all", {});
      console.log("[API] POST /api/trading/close-all success");
    } catch (e) {
      console.error("[API] Failed to close all trades:", e);
    } finally {
      setActionLoading(false);
    }
  };

  const handleStopEngine = async () => {
    console.log("[Action] Stop engine confirmed");
    setShowStopModal(false);
    setActionLoading(true);
    try {
      await apiPost("/api/trading/stop", {});
      console.log("[API] POST /api/trading/stop success");
    } catch (e) {
      console.error("[API] Failed to stop engine:", e);
    } finally {
      setActionLoading(false);
    }
  };

  const initials = getInitials(user?.name, user?.email);
  const displayName = user?.name || user?.email || "Trader";
  const displayEmail = user?.email || "";

  return (
    <>
      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 16, paddingBottom: 100 }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.headerTitle}>Settings</Text>

        {/* Account Section */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>ACCOUNT</Text>
          <View style={styles.card}>
            <View style={styles.profileRow}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>{initials}</Text>
              </View>
              <View style={styles.profileInfo}>
                <Text style={styles.profileName}>{displayName}</Text>
                <Text style={styles.profileEmail} selectable>{displayEmail}</Text>
              </View>
            </View>
            <View style={styles.divider} />
            <TouchableOpacity
              style={styles.actionRow}
              onPress={handleSignOut}
              disabled={signOutLoading}
              activeOpacity={0.7}
            >
              {signOutLoading ? (
                <ActivityIndicator size="small" color={COLORS.danger} />
              ) : (
                <LogOut size={18} color={COLORS.danger} />
              )}
              <Text style={[styles.actionText, { color: COLORS.danger }]}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* OANDA Connection */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>OANDA CONNECTION</Text>
          <View style={styles.card}>
            {oandaLoading ? (
              <ActivityIndicator color={COLORS.primary} />
            ) : (
              <>
                <View style={styles.connectionStatus}>
                  {oanda.connected ? (
                    <CheckCircle size={20} color={COLORS.success} />
                  ) : (
                    <XCircle size={20} color={COLORS.danger} />
                  )}
                  <Text style={[styles.connectionText, { color: oanda.connected ? COLORS.success : COLORS.danger }]}>
                    {oanda.connected ? "Connected" : "Not Connected"}
                  </Text>
                  {oanda.environment && (
                    <View style={[styles.envBadge, { backgroundColor: oanda.environment === "LIVE" ? "rgba(255,71,87,0.15)" : "rgba(255,184,0,0.15)" }]}>
                      <Text style={[styles.envText, { color: oanda.environment === "LIVE" ? COLORS.danger : COLORS.warning }]}>
                        {oanda.environment}
                      </Text>
                    </View>
                  )}
                </View>
                {oanda.connected && oanda.accountId && (
                  <View style={{ gap: 6 }}>
                    <View style={styles.infoRow}>
                      <Text style={styles.infoLabel}>Account ID</Text>
                      <Text style={styles.infoValue} selectable>{oanda.accountId}</Text>
                    </View>
                    <View style={styles.infoRow}>
                      <Text style={styles.infoLabel}>API Key</Text>
                      <Text style={styles.infoValue}>{oanda.maskedKey}</Text>
                    </View>
                  </View>
                )}
                <View style={styles.divider} />
                <TouchableOpacity
                  style={styles.actionRow}
                  onPress={() => {
                    console.log("[Action] Navigate to connect-oanda");
                    router.push("/connect-oanda");
                  }}
                  activeOpacity={0.7}
                >
                  <Link2 size={18} color={COLORS.primary} />
                  <Text style={[styles.actionText, { color: COLORS.primary }]}>
                    {oanda.connected ? "Update Credentials" : "Connect OANDA Account"}
                  </Text>
                  <ChevronRight size={16} color={COLORS.primary} style={{ marginLeft: "auto" }} />
                </TouchableOpacity>
              </>
            )}
          </View>
        </View>

        {/* Trading Preferences */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>TRADING PREFERENCES</Text>
          <View style={styles.card}>
            {[
              {
                label: "Instruments",
                value: activePairs.length > 0
                  ? activePairs.map((p) => p.replace("_", "/")).join(", ")
                  : "Scanning on engine start...",
              },
              { label: "Strategy", value: "M15 EMA21 + DI10, M5 RSI10, M1 EMA9 + DI10" },
              { label: "Risk / Reward", value: "1%+ broker-cushioned stop / 3R target" },
              { label: "Trailing Stop", value: "1% after fee-adjusted breakeven" },
            ].map((item) => (
              <View key={item.label} style={styles.prefRow}>
                <Text style={styles.prefLabel}>{item.label}</Text>
                <Text style={styles.prefValue}>{item.value}</Text>
              </View>
            ))}
          </View>
        </View>

        {/* Danger Zone */}
        <View style={styles.section}>
          <Text style={[styles.sectionLabel, { color: COLORS.danger }]}>DANGER ZONE</Text>
          <View style={[styles.card, { borderColor: "rgba(255,71,87,0.2)" }]}>
            <TouchableOpacity
              style={[styles.dangerRow, { opacity: actionLoading ? 0.5 : 1 }]}
              onPress={() => {
                console.log("[Action] Close all trades button pressed");
                setShowCloseAllModal(true);
              }}
              disabled={actionLoading}
              activeOpacity={0.7}
            >
              <AlertTriangle size={18} color={COLORS.danger} />
              <Text style={[styles.dangerText]}>Close All Trades</Text>
            </TouchableOpacity>
            <View style={styles.divider} />
            <TouchableOpacity
              style={[styles.dangerRow, { opacity: actionLoading ? 0.5 : 1 }]}
              onPress={() => {
                console.log("[Action] Stop engine button pressed");
                setShowStopModal(true);
              }}
              disabled={actionLoading}
              activeOpacity={0.7}
            >
              <Shield size={18} color={COLORS.danger} />
              <Text style={styles.dangerText}>Stop Engine</Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>

      <ConfirmModal
        visible={showCloseAllModal}
        title="Close All Trades"
        message="This will immediately close all open positions. This action cannot be undone."
        confirmLabel="Close All"
        onConfirm={handleCloseAll}
        onCancel={() => setShowCloseAllModal(false)}
        danger
      />
      <ConfirmModal
        visible={showStopModal}
        title="Stop Engine"
        message="The trading engine will stop and no new trades will be opened."
        confirmLabel="Stop Engine"
        onConfirm={handleStopEngine}
        onCancel={() => setShowStopModal(false)}
        danger
      />
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    gap: 20,
    paddingHorizontal: 16,
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: "800",
    color: COLORS.text,
    letterSpacing: -0.5,
  },
  section: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.textSecondary,
    letterSpacing: 1,
    paddingHorizontal: 4,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 12,
  },
  profileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "rgba(0,212,170,0.15)",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: COLORS.primary,
  },
  avatarText: {
    fontSize: 18,
    fontWeight: "800",
    color: COLORS.primary,
  },
  profileInfo: {
    flex: 1,
    gap: 3,
  },
  profileName: {
    fontSize: 16,
    fontWeight: "700",
    color: COLORS.text,
  },
  profileEmail: {
    fontSize: 13,
    color: COLORS.textSecondary,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 2,
  },
  actionText: {
    fontSize: 15,
    fontWeight: "600",
  },
  connectionStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  connectionText: {
    fontSize: 15,
    fontWeight: "700",
  },
  envBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    marginLeft: 4,
  },
  envText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  infoLabel: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: "500",
  },
  infoValue: {
    fontSize: 12,
    color: COLORS.text,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  prefRow: {
    gap: 3,
  },
  prefLabel: {
    fontSize: 11,
    color: COLORS.textSecondary,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  prefValue: {
    fontSize: 14,
    color: COLORS.text,
    fontWeight: "500",
  },
  dangerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 2,
  },
  dangerText: {
    fontSize: 15,
    fontWeight: "600",
    color: COLORS.danger,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.7)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  modalCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    padding: 24,
    width: "100%",
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 16,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: COLORS.text,
    flex: 1,
  },
  modalClose: {
    padding: 4,
  },
  modalMessage: {
    fontSize: 14,
    color: COLORS.textSecondary,
    lineHeight: 20,
  },
  modalButtons: {
    flexDirection: "row",
    gap: 10,
  },
  modalCancelBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 12,
    backgroundColor: COLORS.surface2,
    alignItems: "center",
  },
  modalCancelText: {
    fontSize: 15,
    fontWeight: "600",
    color: COLORS.text,
  },
  modalConfirmBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: "center",
  },
  modalConfirmText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#fff",
  },
});
