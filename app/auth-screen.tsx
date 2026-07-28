import React, { useState, useEffect, useRef } from "react";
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
import { useAuth } from "@/contexts/AuthContext";
import { COLORS } from "@/constants/Colors";
import { apiGet } from "@/utils/api";
import { Eye, EyeOff, Mail, Lock, User, AlertCircle } from "lucide-react-native";
import Svg, { Path, G, Rect, Circle } from "react-native-svg";

// ─── SVG Logos ───────────────────────────────────────────────────────────────

function AppleLogo({ size = 20, color = "#fff" }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 814 1000">
      <Path
        fill={color}
        d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76 0-103.7 40.8-165.9 40.8s-105-57.8-155.5-127.4C46 790.7 0 663 0 541.8c0-207.5 135.4-317.3 269-317.3 70.1 0 128.4 46.4 172.5 46.4 42.8 0 109.6-49 192.5-49 30.9 0 108.2 2.6 168.6 71.9zm-174.5-89.4c-31.5-37.5-85.5-65.8-135.4-65.8-6.4 0-12.8.6-19.2 1.9 1.9-19.2 7.7-38.4 19.2-57.6 34.6-52.5 96.8-90.3 154.4-90.3 3.8 0 7.7.6 11.5 1.3-1.9 22.4-9.6 44.8-22.4 64.6-25.6 37.5-64 65.8-108.1 65.8z"
      />
    </Svg>
  );
}

function GoogleLogo({ size = 20 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48">
      <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </Svg>
  );
}

// ─── Main Screen ─────────────────────────────────────────────────────────────

export default function AuthScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, loading, signInWithEmail, signUpWithEmail, signInWithApple, signInWithGoogle } = useAuth();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [socialLoading, setSocialLoading] = useState<"apple" | "google" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(30)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
      Animated.timing(slideAnim, { toValue: 0, duration: 500, useNativeDriver: true }),
    ]).start();
  }, []);

  useEffect(() => {
    if (!loading && user) {
      console.log("[Nav] Auth success, checking OANDA credentials");
      (async () => {
        try {
          console.log("[API] GET /api/oanda/credentials (post-auth check)");
          const credData = await apiGet<{ connected: boolean }>("/api/oanda/credentials");
          if (!credData.connected) {
            console.log("[Nav] OANDA not connected, redirecting to connect-oanda");
            router.replace("/connect-oanda");
          } else {
            console.log("[Nav] OANDA connected, navigating to dashboard");
            router.replace("/(tabs)/(home)");
          }
        } catch (e) {
          console.error("[API] Failed to check OANDA credentials, defaulting to dashboard:", e);
          router.replace("/(tabs)/(home)");
        }
      })();
    }
  }, [user, loading]);

  const handleEmailAuth = async () => {
    if (!email.trim() || !password.trim()) {
      setError("Please fill in all fields");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters");
      return;
    }
    console.log(`[Action] ${mode === "signin" ? "Sign in" : "Sign up"} with email: ${email}`);
    setError(null);
    setSubmitting(true);
    try {
      if (mode === "signin") {
        await signInWithEmail(email.trim(), password);
      } else {
        await signUpWithEmail(email.trim(), password, name.trim() || undefined);
      }
    } catch (e: any) {
      console.error("[Auth] Email auth failed:", e);
      setError(e?.message || "Authentication failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleApple = async () => {
    console.log("[Action] Sign in with Apple pressed");
    setError(null);
    setSocialLoading("apple");
    try {
      await signInWithApple();
    } catch (e: any) {
      console.error("[Auth] Apple sign in failed:", e);
      if (!e?.message?.includes("cancel")) {
        setError(e?.message || "Apple sign in failed");
      }
    } finally {
      setSocialLoading(null);
    }
  };

  const handleGoogle = async () => {
    console.log("[Action] Sign in with Google pressed");
    setError(null);
    setSocialLoading("google");
    try {
      await signInWithGoogle();
    } catch (e: any) {
      console.error("[Auth] Google sign in failed:", e);
      setError(e?.message || "Google sign in failed");
    } finally {
      setSocialLoading(null);
    }
  };

  const toggleMode = () => {
    console.log(`[Action] Toggle auth mode to: ${mode === "signin" ? "signup" : "signin"}`);
    setMode((m) => (m === "signin" ? "signup" : "signin"));
    setError(null);
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 40 }]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Logo */}
        <Animated.View style={[styles.logoSection, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
          <View style={styles.logoIcon}>
            <Text style={styles.logoIconText}>⚡</Text>
          </View>
          <Text style={styles.appName}>AlgoEdge FX</Text>
          <Text style={styles.tagline}>Algorithmic Forex Trading, Automated</Text>
        </Animated.View>

        {/* Mode Toggle */}
        <Animated.View style={[styles.modeToggle, { opacity: fadeAnim }]}>
          <TouchableOpacity
            style={[styles.modeBtn, mode === "signin" && styles.modeBtnActive]}
            onPress={() => mode !== "signin" && toggleMode()}
            activeOpacity={0.7}
          >
            <Text style={[styles.modeBtnText, mode === "signin" && styles.modeBtnTextActive]}>Sign In</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.modeBtn, mode === "signup" && styles.modeBtnActive]}
            onPress={() => mode !== "signup" && toggleMode()}
            activeOpacity={0.7}
          >
            <Text style={[styles.modeBtnText, mode === "signup" && styles.modeBtnTextActive]}>Sign Up</Text>
          </TouchableOpacity>
        </Animated.View>

        {/* Form */}
        <Animated.View style={[styles.form, { opacity: fadeAnim }]}>
          {mode === "signup" && (
            <View style={styles.inputWrapper}>
              <User size={16} color={COLORS.textSecondary} style={styles.inputIcon} />
              <TextInput
                style={styles.input}
                placeholder="Full Name (optional)"
                placeholderTextColor={COLORS.textSecondary}
                value={name}
                onChangeText={setName}
                autoCapitalize="words"
                returnKeyType="next"
              />
            </View>
          )}
          <View style={styles.inputWrapper}>
            <Mail size={16} color={COLORS.textSecondary} style={styles.inputIcon} />
            <TextInput
              style={styles.input}
              placeholder="Email address"
              placeholderTextColor={COLORS.textSecondary}
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
            />
          </View>
          <View style={styles.inputWrapper}>
            <Lock size={16} color={COLORS.textSecondary} style={styles.inputIcon} />
            <TextInput
              style={[styles.input, { flex: 1 }]}
              placeholder="Password"
              placeholderTextColor={COLORS.textSecondary}
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              returnKeyType="done"
              onSubmitEditing={handleEmailAuth}
            />
            <TouchableOpacity
              onPress={() => {
                console.log("[Action] Toggle password visibility");
                setShowPassword((v) => !v);
              }}
              style={styles.eyeBtn}
            >
              {showPassword ? (
                <EyeOff size={16} color={COLORS.textSecondary} />
              ) : (
                <Eye size={16} color={COLORS.textSecondary} />
              )}
            </TouchableOpacity>
          </View>

          {error && (
            <View style={styles.errorRow}>
              <AlertCircle size={14} color={COLORS.danger} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          <TouchableOpacity
            style={[styles.primaryBtn, submitting && { opacity: 0.7 }]}
            onPress={handleEmailAuth}
            disabled={submitting}
            activeOpacity={0.85}
          >
            {submitting ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <Text style={styles.primaryBtnText}>
                {mode === "signin" ? "Sign In" : "Create Account"}
              </Text>
            )}
          </TouchableOpacity>
        </Animated.View>

        {/* Divider */}
        <Animated.View style={[styles.dividerRow, { opacity: fadeAnim }]}>
          <View style={styles.dividerLine} />
          <Text style={styles.dividerText}>or continue with</Text>
          <View style={styles.dividerLine} />
        </Animated.View>

        {/* Social Buttons */}
        <Animated.View style={[styles.socialButtons, { opacity: fadeAnim }]}>
          {/* Apple FIRST (App Store requirement) */}
          <TouchableOpacity
            style={[styles.socialBtn, styles.appleBtn]}
            onPress={handleApple}
            disabled={!!socialLoading}
            activeOpacity={0.85}
          >
            {socialLoading === "apple" ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <>
                <AppleLogo size={18} color="#fff" />
                <Text style={styles.appleBtnText}>Continue with Apple</Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.socialBtn, styles.googleBtn]}
            onPress={handleGoogle}
            disabled={!!socialLoading}
            activeOpacity={0.85}
          >
            {socialLoading === "google" ? (
              <ActivityIndicator color={COLORS.text} size="small" />
            ) : (
              <>
                <GoogleLogo size={18} />
                <Text style={styles.googleBtnText}>Continue with Google</Text>
              </>
            )}
          </TouchableOpacity>
        </Animated.View>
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
    paddingHorizontal: 24,
    gap: 24,
  },
  logoSection: {
    alignItems: "center",
    gap: 10,
    paddingVertical: 16,
  },
  logoIcon: {
    width: 72,
    height: 72,
    borderRadius: 20,
    backgroundColor: "rgba(0,212,170,0.12)",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "rgba(0,212,170,0.3)",
  },
  logoIconText: {
    fontSize: 36,
  },
  appName: {
    fontSize: 32,
    fontWeight: "800",
    color: COLORS.primary,
    letterSpacing: 0.5,
  },
  tagline: {
    fontSize: 14,
    color: COLORS.textSecondary,
    textAlign: "center",
    fontWeight: "400",
  },
  modeToggle: {
    flexDirection: "row",
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 4,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    borderRadius: 10,
  },
  modeBtnActive: {
    backgroundColor: COLORS.primary,
  },
  modeBtnText: {
    fontSize: 14,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  modeBtnTextActive: {
    color: "#fff",
    fontWeight: "700",
  },
  form: {
    gap: 12,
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
  inputIcon: {
    flexShrink: 0,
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
  errorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "rgba(255,71,87,0.1)",
    borderRadius: 8,
    padding: 10,
  },
  errorText: {
    fontSize: 13,
    color: COLORS.danger,
    flex: 1,
  },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 14,
    height: 54,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  primaryBtnText: {
    fontSize: 16,
    fontWeight: "800",
    color: "#fff",
    letterSpacing: 0.5,
  },
  dividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: COLORS.border,
  },
  dividerText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: "500",
  },
  socialButtons: {
    gap: 12,
  },
  socialBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    height: 54,
    borderRadius: 14,
  },
  appleBtn: {
    backgroundColor: "#000",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.15)",
  },
  appleBtnText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#fff",
  },
  googleBtn: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  googleBtnText: {
    fontSize: 15,
    fontWeight: "600",
    color: COLORS.text,
  },
});
