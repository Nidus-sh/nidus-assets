import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { minify, transform } from "rolldown/utils";
import { defineConfig, type Plugin } from "vite";
import { swVersionPlugin } from "./sw-version-plugin.ts";

// Emscripten ships browser and Node paths in the same CommonJS factory.
// Fold the worker's environment before Vite resolves the Node-only requires.
function browserHeif(): Plugin {
  return {
    name: "nidus:browser-heif",
    enforce: "pre",
    async transform(source, id) {
      if (!id.endsWith("/libheif-js/libheif-wasm/libheif.js")) return;
      const browser = await transform(id, source, { define: { process: "undefined" } });
      const result = await minify(id, browser.code, { compress: true, mangle: false });
      return { code: result.code, map: null };
    },
  };
}

export default defineConfig({
  worker: {
    plugins: () => [browserHeif()],
  },
  server: {
    host: "0.0.0.0",
    port: 43123,
  },
  preview: {
    host: "0.0.0.0",
    port: 43123,
  },
  resolve: {
    tsconfigPaths: true,
  },
  ssr: {
    noExternal: ["@convex-dev/better-auth"],
  },
  plugins: [
    tailwindcss(),
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tanstackStart(),
    react(),
    swVersionPlugin(),
  ],
});
