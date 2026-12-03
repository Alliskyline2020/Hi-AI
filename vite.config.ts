import { createReadStream, existsSync, statSync } from "node:fs";
import { cpSync, mkdirSync } from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const dataRoot = path.resolve("data");

function contentType(file: string): string {
  if (file.endsWith(".json")) return "application/json; charset=utf-8";
  if (file.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

function serveData() {
  return (req: { url?: string }, res: { setHeader: (k: string, v: string) => void; end: (b?: string) => void }, next: () => void) => {
    const raw = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/").replace(/^\/+/, "");
    const file = path.resolve(dataRoot, raw);
    if (file !== dataRoot && !file.startsWith(dataRoot + path.sep)) {
      next();
      return;
    }
    try {
      const st = statSync(file);
      if (!st.isFile()) {
        next();
        return;
      }
      res.setHeader("Content-Type", contentType(file));
      res.setHeader("Cache-Control", "no-cache");
      createReadStream(file).pipe(res as unknown as NodeJS.WritableStream);
    } catch {
      next();
    }
  };
}

function dataPlugin(): Plugin {
  return {
    name: "kb-data",
    configureServer(server) {
      server.middlewares.use("/data", serveData());
    },
    configurePreviewServer(server) {
      server.middlewares.use("/data", serveData());
    },
    closeBundle() {
      if (!existsSync(dataRoot)) return;
      const out = path.resolve("dist/data");
      mkdirSync(path.dirname(out), { recursive: true });
      cpSync(dataRoot, out, { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), dataPlugin()],
  server: {
    host: "0.0.0.0",
    port: 43123,
    strictPort: true,
  },
  preview: {
    host: "0.0.0.0",
    port: 43123,
    strictPort: true,
  },
});
