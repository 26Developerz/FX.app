import React, { useEffect, useState, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Animated,
  Modal,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COLORS } from "@/constants/Colors";
import { apiGet, apiPost } from "@/utils/api";
import {
  TrendingUp,
  TrendingDown,
  Clock,
  DollarSign,
  Target,
  X,
  AlertTriangle,
  CheckCircle,
} from "lucide-react-native";

// ─── Types ───────────────────────────────────────────────────────────────────

interface TradeDetail {
  id: string;
  instrument: string;
  direction: "LONG" | "SHORT";
  units: number;
  entryPrice: number;
  currentPrice?: number;
  exitPrice?: number;
  pl: number;
  plPercent: number;
  stopLoss?: number;
  trailingStop?: number;
  status: "open" | "closed" | "cancelled";
  openedAt: string;
  closedAt?: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatPrice(val: number): string {
  return Number(val).toFixed(5);
}

function formatPL(val: number): string {
  const n = Number(val);
  const prefix = n >= 0 ? "+" : "";
  return `${prefix}${n.toFixed(2)}`;
}

function formatDateTime(dateStr: string): string {
  return new Date(dateStr).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDuration(openedAt: string, closedAt?: string): string {
  const start = new Date(openedAt).getTime();
  const end = closedAt ? new Date(closedAt).getTime() : Date.now();
  const diff = Math.floor((end - start) / 1000);
  if (diff < 60) return `${diff}s`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ${diff % 60}s`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ${Math.floor((diff % 3600) / 60)}m`;
  return `${Math.floor(diff / 86400)}d ${Math.floor((diff % 86400) / 3600)}h`;
}

// ─── Skeleton ────────────────────────────────────────────────────────────────

function SkeletonBox({ height, style }: { height: number; style?: any }) {
  const anim = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 1, duration: 800, useNativeDriver: true }),
        Animated.timing(anim, { toValue: 0.4, duration: 800, useNativeDriver: true }),
      ])
    ).start();
  }, []);
  return (
    <Animated.View
      style={[{ height, borderRadius: 12, backgroundColor: COLORS.surface2, opacity: anim }, style]}
    />
  );
}

// ─── Info Row ─────────────────────────────────────────────────────────────────

function InfoRow({ label, value, valueColor }: { label: string; value: string; valueColor?: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={[styles.infoValue, valueColor ? { color: valueColor } : {}]} selectable>
        {value}
      </Text>
    </View>
  );
}

// ─── Main Screen ─────────────────────────────────────────────────────────────

export default function TradeDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [trade, setTrade] = useState<TradeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    fetchTrade();
  }, [id]);

  const fetchTrade = async () => {
    console.log(`[API] GET /api/trades/${id}`);
    try {
      const data = await apiGet<TradeDetail>(`/api/trades/${id}`);
      setTrade(data);
    } catch (e) {
      console.error(`[API] Failed to fetch trade ${id}:`, e);
    } finally {
      setLoading(false);
    }
  };

  const handleCloseTrade = async () => {
    console.log(`[Action] Close trade confirmed: ${id}`);
    setShowCloseModal(false);
    setClosing(true);
    try {
      await apiPost("/api/trading/close-all", { tradeId: id });
      console.log(`[API] Trade ${id} closed successfully`);
      setClosed(true);
      setTimeout(() => router.back(), 1500);
    } catch (e) {
      console.error(`[API] Failed to close trade ${id}:`, e);
    } finally {
      setClosing(false);
    }
  };

  if (loading) {
    return (
      <View style={[styles.container, { paddingTop: 16 }]}>
        <View style={{ padding: 16, gap: 12 }}>
          <SkeletonBox height={120} />
          <SkeletonBox height={200} />
          <SkeletonBox height={100} />
        </View>
      </View>
    );
  }

  if (!trade) {
    return (
      <View style={[styles.container, styles.centered]}>
        <AlertTriangle size={48} color={COLORS.danger} strokeWidth={1.5} />
        <Text style={styles.errorTitle}>Trade Not Found</Text>
        <Text style={styles.errorSubtitle}>This trade may have been removed</Text>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
          <Text style={styles.backBtnText}>Go Back</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const isLong = trade.direction === "LONG";
  const plPositive = trade.pl >= 0;
  const plDisplay = formatPL(trade.pl);
  const plPercentDisplay = `${trade.pl >= 0 ? "+" : ""}${Number(trade.plPercent).toFixed(2)}%`;
  const instrumentDisplay = trade.instrument.replace("_", "/");
  const durationDisplay = formatDuration(trade.openedAt, trade.closedAt);
  const openedDisplay = formatDateTime(trade.openedAt);
  const closedDisplay = trade.closedAt ? formatDateTime(trade.closedAt) : null;

  return (
    <>
      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 100 }]}
        showsVerticalScrollIndicator={false}
      >
        {/* P&L Hero Card */}
        <View style={[styles.plCard, { borderColor: plPositive ? "rgba(0,212,170,0.3)" : "rgba(255,71,87,0.3)" }]}>
          <View style={styles.plCardTop}>
            <View>
              <Text style={styles.plInstrument}>{instrumentDisplay}</Text>
              <View style={[styles.dirBadge, { backgroundColor: isLong ? "rgba(0,212,170,0.12)" : "rgba(255,71,87,0.12)" }]}> 
                <Text style={[styles.dirText, { color: isLong ? COLORS.long : COLORS.short }]}> 
                  {trade.direction}
                </Text>
              </View>
            </View>
            <View style={[styles.statusBadge, {
              backgroundColor: trade.status === "open"
                ? "rgba(0,212,170,0.12)"
                : trade.status === "closed"
                ? "rgba(139,156,200,0.12)"
                : "rgba(255,71,87,0.12)"
            }]}>
              <Text style={[styles.statusText, {
                color: trade.status === "open" ? COLORS.success : trade.status === "closed" ? COLORS.textSecondary : COLORS.danger
              }]}>
                {trade.status.toUpperCase()}
              </Text>
            </View>
          </View>
          <Text style={[styles.plAmount, { color: plPositive ? COLORS.success : COLORS.danger }]}>
            {plDisplay}
          </Text>
          <Text style={[styles.plPercent, { color: plPositive ? COLORS.success : COLORS.danger }]}>
            {plPercentDisplay}
          </Text>
        </View>

        {/* Trade Details */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Trade Details</Text>
          <InfoRow label="Instrument" value={instrumentDisplay} />
          <View style={styles.divider} />
          <InfoRow label="Direction" value={trade.direction} valueColor={isLong ? COLORS.long : COLORS.short} />
          <View style={styles.divider} />
          <InfoRow label="Units" value={Number(trade.units).toLocaleString()} />
          <View style={styles.divider} />
          <InfoRow label="Entry Price" value={formatPrice(trade.entryPrice)} />
          {trade.currentPrice && trade.status === "open" && (
            <>
              <View style={styles.divider} />
              <InfoRow label="Current Price" value={formatPrice(trade.currentPrice)} valueColor={COLORS.primary} />
            </>
          )}
          {trade.exitPrice && (
            <>
              <View style={styles.divider} />
              <InfoRow label="Exit Price" value={formatPrice(trade.exitPrice)} />
            </>
          )}
          {trade.stopLoss && (
            <>
              <View style={styles.divider} />
              <InfoRow label="Stop Loss" value={formatPrice(trade.stopLoss)} valueColor={COLORS.danger} />
            </>
          )}
          {trade.trailingStop && (
            <>
              <View style={styles.divider} />
              <InfoRow label="Trailing Stop" value={`${Number(trade.trailingStop).toFixed(1)} pips`} />
            </>
          )}
        </View>

        {/* Timeline */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Timeline</Text>
          <View style={styles.timelineRow}>
            <View style={styles.timelineDot} />
            <View style={styles.timelineContent}>
              <Text style={styles.timelineLabel}>Opened</Text>
              <Text style={styles.timelineValue}>{openedDisplay}</Text>
            </View>
          </View>
          {closedDisplay && (
            <>
              <View style={styles.timelineLine} />
              <View style={styles.timelineRow}>
                <View style={[styles.timelineDot, { backgroundColor: COLORS.textSecondary }]} />
                <View style={styles.timelineContent}>
                  <Text style={styles.timelineLabel}>Closed</Text>
                  <Text style={styles.timelineValue}>{closedDisplay}</Text>
                </View>
              </View>
            </>
          )}
          <View style={styles.durationRow}>
            <Clock size={14} color={COLORS.textSecondary} />
            <Text style={styles.durationText}>Duration: {durationDisplay}</Text>
          </View>
        </View>

        {/* Close Trade Button */}
        {trade.status === "open" && !closed && (
          <TouchableOpacity
            style={[styles.closeTradeBtn, closing && { opacity: 0.6 }]}
            onPress={() => {
              console.log("[Action] Close trade button pressed");
              setShowCloseModal(true);
            }}
            disabled={closing}
            activeOpacity={0.8}
          >
            {closing ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <>
                <X size={18} color="#fff" />
                <Text style={styles.closeTradeBtnText}>Close Trade</Text>
              </>
            )}
          </TouchableOpacity>
        )}

        {closed && (
          <View style={styles.closedSuccess}>
            <CheckCircle size={18} color={COLORS.success} />
            <Text style={styles.closedSuccessText}>Trade closed successfully</Text>
          </View>
        )}
      </ScrollView>

      {/* Confirm Modal */}
      <Modal visible={showCloseModal} transparent animationType="fade" onRequestClose={() => setShowCloseModal(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <AlertTriangle size={22} color={COLORS.danger} />
              <Text style={styles.modalTitle}>Close Trade</Text>
            </View>
            <Text style={styles.modalMessage}>
              Close {instrumentDisplay} {trade.direction} position at market price? Current P&L: {plDisplay}
            </Text>
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={styles.modalCancelBtn}
                onPress={() => setShowCloseModal(false)}
                activeOpacity={0.7}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalConfirmBtn}
                onPress={handleCloseTrade}
                activeOpacity={0.8}
              >
                <Text style={styles.modalConfirmText}>Close Trade</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    padding: 16,
    gap: 14,
  },
  centered: {
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  plCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 20,
    borderWidth: 1.5,
    gap: 6,
  },
  plCardTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 8,
  },
  plInstrument: {
    fontSize: 20,
    fontWeight: "800",
    color: COLORS.text,
    marginBottom: 6,
  },
  dirBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
  },
  dirText: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  statusText: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  plAmount: {
    fontSize: 44,
    fontWeight: "800",
    letterSpacing: -1,
    fontVariant: ["tabular-nums"],
  },
  plPercent: {
    fontSize: 18,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 10,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textSecondary,
    letterSpacing: 0.8,
    textTransform: "uppercase",
    marginBottom: 2,
  },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  infoLabel: {
    fontSize: 13,
    color: COLORS.textSecondary,
    fontWeight: "500",
  },
  infoValue: {
    fontSize: 14,
    fontWeight: "600",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
  },
  timelineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  timelineDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.primary,
  },
  timelineLine: {
    width: 2,
    height: 20,
    backgroundColor: COLORS.border,
    marginLeft: 4,
  },
  timelineContent: {
    gap: 2,
  },
  timelineLabel: {
    fontSize: 11,
    color: COLORS.textSecondary,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
  timelineValue: {
    fontSize: 14,
    fontWeight: "600",
    color: COLORS.text,
  },
  durationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
  },
  durationText: {
    fontSize: 13,
    color: COLORS.textSecondary,
  },
  closeTradeBtn: {
    backgroundColor: COLORS.danger,
    borderRadius: 14,
    height: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  closeTradeBtnText: {
    fontSize: 16,
    fontWeight: "800",
    color: "#fff",
    letterSpacing: 0.5,
  },
  closedSuccess: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "rgba(0,212,170,0.1)",
    borderRadius: 12,
    padding: 14,
  },
  closedSuccessText: {
    fontSize: 15,
    fontWeight: "600",
    color: COLORS.success,
  },
  errorTitle: {
    fontSize: 20,
    fontWeight: "700",
    color: COLORS.text,
  },
  errorSubtitle: {
    fontSize: 14,
    color: COLORS.textSecondary,
  },
  backBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 8,
  },
  backBtnText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#fff",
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
    backgroundColor: COLORS.danger,
    alignItems: "center",
  },
  modalConfirmText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#fff",
  },
});
