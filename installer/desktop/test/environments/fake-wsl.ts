// A stand-in for wsl.exe in tests (started as node + this file): it records the arguments it got
// after Windows' own command-line round trip and its stdin, then answers as FAKE_WSL_* say.
import { appendFileSync } from "node:fs";

const argv = process.argv.slice(2);
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => (stdin += chunk));
process.stdin.on("end", () => {
  if (process.env.FAKE_WSL_RECORD) appendFileSync(process.env.FAKE_WSL_RECORD, JSON.stringify({ argv, stdin }) + "\n");
  if (argv[0] === "--list") {
    // wsl.exe's own messages are UTF-16LE, as on a Windows without WSL_UTF8.
    process.stdout.write(Buffer.from(process.env.FAKE_WSL_LIST ?? "", "utf16le"));
  } else {
    process.stdout.write(process.env.FAKE_WSL_STDOUT ?? "");
  }
  process.exitCode = Number(process.env.FAKE_WSL_CODE ?? 0);
});
