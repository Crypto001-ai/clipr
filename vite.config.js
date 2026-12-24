import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset paths, so the built site works from any folder or subpath.
  base: "./",
  // The bundled FFmpeg engine lives in public/ffmpeg and is loaded at runtime
  // with a relative URL, so it is copied as-is and never rewritten by the bundler.
  server: { host: "127.0.0.1", port: 5173 },
  preview: { host: "127.0.0.1", port: 4173 },
});
