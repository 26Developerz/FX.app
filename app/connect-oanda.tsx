import React, { useState, useRef } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Animated,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { COLORS } from "@/constants/Colors";
import { apiPost } from "@/utils/api";
import { Eye, EyeOff, Key, Hash, ChevronDown, ChevronUp, CheckCircle, AlertCircle } from "lucide-react-native";

type Environment = "PRACTICE" | "LIVE";

interface OandaConnectionResult {
  account_id: string;
  authenticated: boolean;
  balance: number;
  currency: string;
}

export default function ConnectOandaScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [environment, setEnvironment] = useState<Environment>("PRACTICE");
  const [apiKey, setApiKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [helpExpanded, setHelpExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [connectionResult, setConnectionResult] = useState<OandaConnectionResult | null>(null);

  const helpAnim = useRef(new Animated.Value(0)).current;
  const successAnim = useRef(new Animated.Value(0)).current;

  const toggleHelp = () => {
    console.log("[Action] Toggle OANDA help section");
    const toValue = helpExpanded ? 0 : 1;
    setHelpExpanded(!helpExpanded);
    Animated.timing(helpAnim, { toValue, duration: 250, useNativeDriver: false }).start();
  };

  const validate = (): string | null => {
    if (!apiKey.trim()) return "API key is required";
    if (apiKey.trim().length < 20) return "API key must be at least 20 characters";
    if (!accountId.trim()) return "Account ID is required";
    return null;
  };

  const handleSave = async () => {
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }
    console.log(`[Action] Save OANDA credentials: env=${environment}, accountId=${accountId}`);
    console.log("[API] POST /api/oanda/credentials");
    setError(null);
    setSubmitting(true);
    try {
      const result = await apiPost<OandaConnectionResult>("/api/oanda/credentials", {
        api_key: apiKey.trim(),
        account_id: accountId.trim(),
        environment: environment.toLowerCase(),
      });
      console.log("[API] POST /api/oanda/credentials success");
      setConnectionResult(result);
      setSuccess(true);
      Animated.timing(successAnim, { toValue: 1, duration: 300, useNativeDriver: true }).start();
      setTimeout(() => {
        router.replace("/(tabs)/(home)");
      }, 1500);
    } catch (e: any) {
      console.error("[API] Failed to save OANDA credentials:", e);
      setError(e?.message || "Failed to save credentials. Please check your details.");
    } finally {
      setSubmitting(false);
    }
  };

  const helpHeight = helpAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 220],
  });

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 40 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Environment Selector */}
        <View style={styles.section}>
          <Text style={styles.label}>Environment</Text>
          <View style={styles.envToggle}>
            {(["PRACTICE", "LIVE"] as Environment[]).map((env) => (
              <TouchableOpacity
                key={env}
                style={[
                  styles.envBtn,
                  environment === env && {
                    backgroundColor: env === "LIVE" ? "rgba(255,71,87,0.15)" : "rgba(0,212,170,0.15)",
                    borderColor: env === "LIVE" ? COLORS.danger : COLORS.primary,
                  },
                ]}
                onPress={() => {
                  console.log(`[Action] Select environment: ${env}`);
                  setEnvironment(env);
                }}
                activeOpacity={0.7}
              >
                <Text
                  style={[
                    styles.envBtnText,
                    environment === env && {
                      color: env === "LIVE" ? COLORS.danger : COLORS.primary,
                      fontWeight: "700",
                    },
                  ]}
                >
                  {env}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          {environment === "LIVE" && (
            <View style={styles.warningBanner}>
              <AlertCircle size={14} color={COLORS.warning} />
              <Text style={styles.warningText}>
                Live trading uses real money. Ensure your strategy is tested.
              </Text>
            </View>
          )}
        </View>

        {/* API Key */}
        <View style={styles.section}>
          <Text style={styles.label}>API Key</Text>
          <View style={styles.inputWrapper}>
            <Key size={16} color={COLORS.textSecondary} />
            <TextInput
              style={[styles.input, { flex: 1 }]}
              placeholder="Your OANDA API key"
              placeholderTextColor={COLORS.textSecondary}
              value={apiKey}
              onChangeText={setApiKey}
              secureTextEntry={!showApiKey}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <TouchableOpacity
              onPress={() => {
                console.log("[Action] Toggle API key visibility");
                setShowApiKey((v) => !v);
              }}
              style={styles.eyeBtn}
            >
              {showApiKey ? (
                <EyeOff size={16} color={COLORS.textSecondary} />
              ) : (
                <Eye size={16} color={COLORS.textSecondary} />
              )}
            </TouchableOpacity>
          </View>
        </View>

        {/* Account ID */}
        <View style={styles.section}>
          <Text style={styles.label}>Account ID</Text>
          <View style={styles.inputWrapper}>
            <Hash size={16} color={COLORS.textSecondary} />
            <TextInput
              style={styles.input}
              placeholder="e.g. 101-001-12345678-001"
              placeholderTextColor={COLORS.textSecondary}
              value={accountId}
              onChangeText={setAccountId}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
          <Text style={styles.hint}>Format: 101-001-XXXXXXXX-001</Text>
        </View>

        {/* Help Section */}
        <TouchableOpacity
          style={styles.helpHeader}
          onPress={toggleHelp}
          activeOpacity={0.7}
        >
          <Text style={styles.helpHeaderText}>How to find these credentials</Text>
          {helpExpanded ? (
            <ChevronUp size={16} color={COLORS.primary} />
          ) : (
            <ChevronDown size={16} color={COLORS.primary} />
          )}
        </TouchableOpacity>
        <Animated.View style={[styles.helpContent, { height: helpHeight, overflow: "hidden" }]}>
          <View style={styles.helpInner}>
            {[
              { step: "1", text: "Log in to your OANDA account at oanda.com" },
              { step: "2", text: "Go to My Account → Manage API Access" },
              { step: "3", text: "Generate a new API token (Personal Access Token)" },
              { step: "4", text: "Copy the token — it won't be shown again" },
              { step: "5", text: "Find your Account ID in the account overview page" },
            ].map((item) => (
              <View key={item.step} style={styles.helpStep}>
                <View style={styles.helpStepNum}>
                  <Text style={styles.helpStepNumText}>{item.step}</Text>
                </View>
                <Text style={styles.helpStepText}>{item.text}</Text>
              </View>
            ))}
          </View>
        </Animated.View>

        {/* Error */}
        {error && (
          <View style={styles.errorRow}>
            <AlertCircle size={14} color={COLORS.danger} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {/* Success */}
        {success && (
          <Animated.View style={[styles.successRow, { opacity: successAnim }]}>
            <CheckCircle size={16} color={COLORS.success} />
            <Text style={styles.successText}>
              Connected to {connectionResult?.account_id}. Balance: {connectionResult?.balance}{" "}
              {connectionResult?.currency}. Redirecting...
            </Text>
          </Animated.View>
        )}

        {/* Save Button */}
        <TouchableOpacity
          style={[styles.saveBtn, (submitting || success) && { opacity: 0.7 }]}
          onPress={handleSave}
          disabled={submitting || success}
          activeOpacity={0.85}
        >
          {submitting ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <Text style={styles.saveBtnText}>Save & Connect</Text>
          )}
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    padding: 20,
    gap: 20,
  },
  section: {
    gap: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textSecondary,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  envToggle: {
    flexDirection: "row",
    gap: 10,
  },
  envBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: "center",
    backgroundColor: COLORS.surface,
    borderWidth: 1.5,
    borderColor: COLORS.border,
  },
  envBtnText: {
    fontSize: 14,
    fontWeight: "600",
    color: COLORS.textSecondary,
    letterSpacing: 1,
  },
  warningBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(255,184,0,0.1)",
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: "rgba(255,184,0,0.2)",
  },
  warningText: {
    fontSize: 12,
    color: COLORS.warning,
    flex: 1,
    lineHeight: 16,
  },
  inputWrapper: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 14,
    height: 52,
    gap: 10,
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: COLORS.text,
    height: "100%",
  },
  eyeBtn: {
    padding: 4,
  },
  hint: {
    fontSize: 11,
    color: COLORS.textSecondary,
    paddingHorizontal: 4,
  },
  helpHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  helpHeaderText: {
    fontSize: 14,
    fontWeight: "600",
    color: COLORS.primary,
  },
  helpContent: {
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginTop: -8,
  },
  helpInner: {
    padding: 14,
    gap: 10,
  },
  helpStep: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  helpStepNum: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "rgba(0,212,170,0.15)",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  helpStepNumText: {
    fontSize: 11,
    fontWeight: "800",
    color: COLORS.primary,
  },
  helpStepText: {
    fontSize: 13,
    color: COLORS.textSecondary,
    flex: 1,
    lineHeight: 18,
  },
  errorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(255,71,87,0.1)",
    borderRadius: 10,
    padding: 12,
  },
  errorText: {
    fontSize: 13,
    color: COLORS.danger,
    flex: 1,
  },
  successRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(0,212,170,0.1)",
    borderRadius: 10,
    padding: 12,
  },
  successText: {
    fontSize: 13,
    color: COLORS.success,
    fontWeight: "600",
  },
  saveBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 14,
    height: 54,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  saveBtnText: {
    fontSize: 16,
    fontWeight: "800",
    color: "#fff",
    letterSpacing: 0.5,
  },
});
