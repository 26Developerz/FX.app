import "react-native-reanimated";
import React, { useEffect } from "react";
import { useFonts } from "expo-font";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { SystemBars } from "react-native-edge-to-edge";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DarkTheme, ThemeProvider } from "@react-navigation/native";
import { StatusBar } from "expo-status-bar";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { COLORS } from "@/constants/Colors";

const DevErrorBoundary = __DEV__
  ? ErrorBoundary
  : ({ children }: { children: React.ReactNode }) => <>{children}</>;

SplashScreen.preventAutoHideAsync();

const AlgoEdgeDarkTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: COLORS.primary,
    background: COLORS.background,
    card: COLORS.surface,
    text: COLORS.text,
    border: COLORS.border,
    notification: COLORS.danger,
  },
};

function NavigationGuard({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const segments = useSegments();

  useEffect(() => {
    if (loading) return;
    const inAuthScreen = segments[0] === "auth-screen";
    if (!user && !inAuthScreen) {
      console.log("[Nav] No user found, redirecting to auth-screen");
      router.replace("/auth-screen");
    } else if (user && inAuthScreen) {
      console.log("[Nav] User authenticated, redirecting to tabs");
      router.replace("/(tabs)/(home)");
    }
  }, [user, loading, segments]);

  return <>{children}</>;
}

export const unstable_settings = {
  initialRouteName: "(tabs)",
};

export default function RootLayout() {
  const [loaded] = useFonts({
    SpaceMono: require("../assets/fonts/SpaceMono-Regular.ttf"),
    "SpaceMono-Bold": require("../assets/fonts/SpaceMono-Bold.ttf"),
  });

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) return null;

  return (
    <DevErrorBoundary>
      <StatusBar style="light" animated />
      <ThemeProvider value={AlgoEdgeDarkTheme}>
        <SafeAreaProvider>
          <GestureHandlerRootView style={{ flex: 1 }}>
            <AuthProvider>
              <NavigationGuard>
                <Stack>
                  <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                  <Stack.Screen name="auth-screen" options={{ headerShown: false }} />
                  <Stack.Screen
                    name="connect-oanda"
                    options={{
                      headerShown: true,
                      title: "Connect OANDA",
                      headerStyle: { backgroundColor: COLORS.surface },
                      headerTintColor: COLORS.text,
                      headerTitleStyle: { color: COLORS.text },
                      presentation: "card",
                    }}
                  />
                  <Stack.Screen
                    name="trade/[id]"
                    options={{
                      headerShown: true,
                      title: "Trade Detail",
                      headerStyle: { backgroundColor: COLORS.surface },
                      headerTintColor: COLORS.text,
                      headerTitleStyle: { color: COLORS.text },
                    }}
                  />
                </Stack>
              </NavigationGuard>
            </AuthProvider>
            <SystemBars style="light" />
          </GestureHandlerRootView>
        </SafeAreaProvider>
      </ThemeProvider>
    </DevErrorBoundary>
  );
}
