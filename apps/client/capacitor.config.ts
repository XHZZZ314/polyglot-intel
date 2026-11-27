import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.polyglot.intel",
  appName: "Polyglot Intel",
  webDir: "dist",
  server: {
    androidScheme: "https",
    allowNavigation: ["127.0.0.1", "localhost"],
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
