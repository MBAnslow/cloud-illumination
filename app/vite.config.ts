import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const STORAGE_SCOPE = "cloud-illumination";
const configFile = path.resolve(import.meta.dirname, "..", "cloud-led-config.yaml");

/** Read and write only this repo's YAML. The path is fixed here. */
function repoConfigPlugin(): Plugin {
  return {
    name: "cloud-illumination-config",
    configureServer(server) {
      server.middlewares.use("/__cloud-illumination-config", (req, res, next) => {
        if (req.method === "GET") {
          res.setHeader("Content-Type", "text/yaml; charset=utf-8");
          fs.createReadStream(configFile).pipe(res);
          return;
        }
        if (req.method === "PUT") {
          void readBody(req).then((text) => {
            if (!text.includes(`# storage-scope: ${STORAGE_SCOPE}`)) {
              res.statusCode = 400;
              res.end("refused: config is not for cloud-illumination");
              return;
            }
            fs.writeFileSync(configFile, text);
            res.end("ok");
          });
          return;
        }
        next();
      });
    },
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export default defineConfig({
  plugins: [react(), repoConfigPlugin()],
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(import.meta.dirname, "..")],
    },
    watch: {
      ignored: ["**/cloud-led-config.yaml", "**/ios/**"],
    },
  },
});
