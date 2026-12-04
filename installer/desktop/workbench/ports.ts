import { mkdir } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { PORT_BLOCK_SIZE, parsePortBase } from "../src/registry/model.ts";

const lastPort = 65535;

export function checkPortStart(start: number): void {
  if (parsePortBase(start) === null || start + PORT_BLOCK_SIZE - 1 > lastPort) {
    throw new Error(`Port must be a multiple of 10 from 1030 with room for a ${PORT_BLOCK_SIZE}-port block`);
  }
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen({ port, host: "::", exclusive: true }, accept);
  });
}

// Keep claims for the lifetime of the run. Even after Stop, the Unix installer can reject
// a port with connections in TIME_WAIT. UI reruns need their own blocks too.
export async function freePortBlock(start: number, runDir?: string): Promise<number> {
  checkPortStart(start);
  for (let base = start; base + PORT_BLOCK_SIZE - 1 <= lastPort; base += PORT_BLOCK_SIZE) {
    const sockets: Server[] = [];
    try {
      for (let port = base; port < base + PORT_BLOCK_SIZE; port++) {
        const socket = createServer();
        sockets.push(socket);
        await listen(socket, port);
      }
      if (runDir) await mkdir(join(runDir, `port-${base}`));
      return base;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EADDRINUSE" && code !== "EACCES" && code !== "EEXIST") throw error;
    } finally {
      await Promise.all(sockets.filter(socket => socket.listening).map(socket => new Promise<void>(done => socket.close(() => done()))));
    }
  }
  throw new Error(`No free ${PORT_BLOCK_SIZE}-port block found starting at ${start}`);
}
