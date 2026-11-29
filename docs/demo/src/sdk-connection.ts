import type { Language } from "./model.ts";

export const defaultServerURL = "http://192.168.10.20:8080/api/v1";
const preference = "agent-sandbox-demo-v1:sdk-server-url";
let currentServerURL = defaultServerURL;

export function parseServerURL(value: string): string | null {
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw) || /[\s\\?#]/u.test(raw)) return null;
  const authority = raw.slice(raw.indexOf("//") + 2).split("/")[0];
  if (!authority || authority.includes("@")) return null;
  try {
    const server = new URL(raw);
    if (!server.hostname || server.username || server.password) return null;
    return server.origin + server.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function readServerURL() {
  try {
    const saved = sessionStorage.getItem(preference);
    if (saved !== null) {
      const endpoint = parseServerURL(saved);
      if (endpoint) return endpoint;
      sessionStorage.removeItem(preference);
    }
  } catch {
    /* Offline file previews can disable browser storage. */
  }
  return currentServerURL;
}

export function saveServerURL(value: string) {
  const endpoint = parseServerURL(value);
  if (!endpoint) return null;
  currentServerURL = endpoint;
  try {
    sessionStorage.setItem(preference, endpoint);
  } catch {
    /* Keep the value in this tab. */
  }
  return endpoint;
}

/** project and endpoint are already quoted in the target SDK language. */
export function clientConstructor(
  language: Language,
  name: "client" | "sdk",
  project: string,
  endpoint: string,
) {
  switch (language) {
    case "Python":
      return `${name} = SandboxClient(base_url=${endpoint}, project_id=${project}, token=os.environ["SANDBOX_TOKEN"])`;
    case "Node.js":
      return `const ${name} = new SandboxClient({ baseUrl: ${endpoint}, projectId: ${project}, token: process.env.SANDBOX_TOKEN });`;
    case "Go":
      return `${name} := sandbox.New(${project}, os.Getenv("SANDBOX_TOKEN"), sandbox.WithBaseURL(${endpoint}))`;
    case "Rust":
      return `let ${name} = Client::builder().base_url(${endpoint}).project_id(${project}).token(env::var("SANDBOX_TOKEN")?).build()?;`;
  }
}
