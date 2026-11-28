import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  envDir: "../..",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@polyglot-intel/contracts": fileURLToPath(
        new URL("../../packages/contracts/types.ts", import.meta.url)
      ),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
      "/health": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized.includes("/src/lib/seedData")) {
            return "seed-data";
          }
          if (!normalized.includes("/node_modules/")) {
            return undefined;
          }
          if (normalized.includes("/node_modules/pdfjs-dist/")) {
            return "pdfjs-dist";
          }
          if (
            normalized.includes("/node_modules/recharts/") ||
            normalized.includes("/node_modules/d3-") ||
            normalized.includes("/node_modules/victory-vendor/") ||
            normalized.includes("/node_modules/recharts-scale/") ||
            normalized.includes("/node_modules/react-smooth/") ||
            normalized.includes("/node_modules/decimal.js-light/") ||
            normalized.includes("/node_modules/internmap/")
          ) {
            return "recharts";
          }
          if (normalized.includes("/node_modules/lucide-react/")) {
            return "lucide-react";
          }
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/scheduler/") ||
            normalized.includes("/node_modules/react-is/") ||
            normalized.includes("/node_modules/zustand/")
          ) {
            return "vendor-react";
          }
          if (normalized.includes("/node_modules/@supabase/")) {
            return "vendor-supabase";
          }
          if (normalized.includes("/node_modules/@capacitor/")) {
            return "vendor-capacitor";
          }
          return undefined;
        },
      },
    },
  },
});
