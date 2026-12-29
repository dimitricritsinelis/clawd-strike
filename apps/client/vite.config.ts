import { defineConfig } from "vite";
import { createSharedChampionDevPlugin } from "../../server/highScoreVitePlugin";
import { coplanarPlans } from "./scripts/coplanarPlansPlugin";
import { sceneDelivery } from "./scripts/sceneDeliveryPlugin";
import { mobileFacadeTextures } from "./scripts/mobileFacadeTextures";

export default defineConfig(({ command }) => ({
  // The build fingerprints the imported lobby loops. In development Vite
  // serves the same generated files directly at their public root.
  resolve: {
    alias: command === "serve" ? { "../../public/loading-screen/assets": "/loading-screen/assets" } : {},
  },
  plugins: [createSharedChampionDevPlugin(), mobileFacadeTextures(), sceneDelivery(), coplanarPlans()],
  server: {
    port: parseInt(process.env.PORT || "5174", 10),
    strictPort: true,
  },
  build: {
    // Content-hashed bundles go to /build/, keeping them out of /assets/, which
    // is the public folder's unhashed textures and models. That separation lets
    // the CDN cache hashed output as immutable for a year without also freezing
    // an unhashed texture that a later deploy replaces under the same URL.
    assetsDir: "build",
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ["three"],
        },
      },
    },
  },
}));
