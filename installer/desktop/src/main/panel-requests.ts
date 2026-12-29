// The requests the panel's sign-in makes (../environments/panel-sign-in.ts), in the panel window's
// own session, so they carry and keep its cookies. A session's fetch cannot make them: it throws on
// a redirect it was told not to follow, and does not say where the ones it followed ended.
import { net, type Session } from "electron";
import type { SignInDeps } from "../environments/panel-sign-in.ts";

type Answer = { readonly status: number; readonly url: string; readonly body: string };

function get(session: Session, address: string, follow: boolean): Promise<Answer> {
  return new Promise((resolve, reject) => {
    let url = address;
    const request = net.request({ url: address, session, useSessionCookies: true, redirect: follow ? "follow" : "manual", bypassCustomProtocolHandlers: true });
    request.on("redirect", (status, _method, to) => {
      url = to;
      // Not followed, Electron cancels the request after this and reports it as an error.
      if (!follow) resolve({ status, url: address, body: "" });
    });
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, url, body: Buffer.concat(chunks).toString("utf8") }));
      response.on("aborted", () => reject(new Error("aborted")));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.end();
  });
}

export function signInRequests(session: Session): Pick<SignInDeps, "read" | "check" | "login"> {
  return {
    read: (url) => get(session, url, false),
    check: (url) => get(session, url, true),
    login: async (url, body) =>
      (await session.fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, credentials: "include", bypassCustomProtocolHandlers: true })).status,
  };
}
