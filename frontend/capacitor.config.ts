import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.asciiwebstudio.leaddesk",
  appName: "ASCII LeadDesk",
  webDir: "dist",
  server: {
    // Load live Cloudflare Pages UI so UI updates appear instantly without rebuilding APK versions
    url: "https://ascii-leaddesk.pages.dev",
    androidScheme: "https",
    allowNavigation: ["ascii-leaddesk.pages.dev", "ascii-leaddesk-api.onrender.com"],
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
