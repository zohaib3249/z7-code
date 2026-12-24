import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const backend = `http://127.0.0.1:${process.env.Z7_PORT ?? 4310}`;

/** The same for "vite" (made anew as the code changes) and "vite preview" (built files, much faster to open). */
const served = {
  port: 5310,
  host: "127.0.0.1",
  // On another port agents could reach it: only this one is closed to them.
  strictPort: true,
  // A page of a repo could lay the app under its own buttons.
  headers: { "content-security-policy": "frame-ancestors 'none'" },
  proxy: {
    "/api": backend,
    "/ws": { target: backend, ws: true },
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The editor is one big file. It is loaded after the chat is there.
  build: { chunkSizeWarningLimit: 5000 },
  server: served,
  preview: served,
});
