import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import type { SSHSessionConfig } from "./types.js";
import { validateHost, validateUsername } from "./validation.js";

export const profileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

const profileSchema = z.object({
  host: z.string().refine(validateHost),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().refine(validateUsername),
  hostKeyFingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/),
  identityFile: z.string().min(1).optional(),
  passphraseEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional(),
}).strict().refine((profile) => !profile.passphraseEnv || !!profile.identityFile);

export async function loadProfile(name: string): Promise<SSHSessionConfig> {
  const path = resolve(process.env.SSH_MCP_PROFILES ?? join(homedir(), ".ssh", "mcp-profiles.json"));
  let profiles: unknown;
  try {
    profiles = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error("Cannot read SSH profiles. Check SSH_MCP_PROFILES or ~/.ssh/mcp-profiles.json.");
  }
  if (!profiles || typeof profiles !== "object" || Array.isArray(profiles)) {
    throw new Error("SSH profiles must be a JSON object keyed by profile name.");
  }
  if (!Object.hasOwn(profiles, name)) throw new Error("SSH profile not found.");
  const parsed = profileSchema.safeParse((profiles as Record<string, unknown>)[name]);
  if (!parsed.success) throw new Error("Invalid SSH profile. Check the local profile configuration.");
  const { host, port, username, hostKeyFingerprint, identityFile, passphraseEnv } = parsed.data;
  const target = { host: host.replace(/^\[(.*)\]$/, "$1"), port, username, hostKeyFingerprint };
  if (!identityFile) {
    const agent = process.env.SSH_AUTH_SOCK || (process.platform === "win32" ? String.raw`\\.\pipe\openssh-ssh-agent` : undefined);
    if (!agent) throw new Error("No SSH agent configured. Set SSH_AUTH_SOCK or configure a local identity file.");
    return { ...target, agent };
  }

  const passphrase = passphraseEnv ? process.env[passphraseEnv] : undefined;
  if (passphraseEnv && passphrase === undefined) {
    throw new Error("The SSH profile's passphrase environment variable is missing.");
  }
  let privateKey: Buffer;
  try {
    privateKey = await readFile(resolve(dirname(path), identityFile));
  } catch {
    throw new Error("Cannot read the SSH profile's identity file.");
  }
  return { ...target, privateKey, passphrase };
}
