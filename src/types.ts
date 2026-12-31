import type { CommandOutput } from "./command-output.js";
import type { Client, ClientChannel } from "ssh2";

/** Configuration needed to open an SSH connection. */
export interface SSHSessionConfig {
  host: string;
  port: number;
  username: string;
  hostKeyFingerprint: string;
  agent?: string;
  privateKey?: Buffer;
  passphrase?: string;
}

/** A live (or previously live) SSH connection managed by the server. */
export interface SSHSession {
  id: string;
  host: string;
  username: string;
  client: Client;
  connectedAt: Date;
  lastUsedAt: Date;
}

/** Result of running a single command over SSH. */
export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  truncated: boolean;
}

/** An interactive PTY shell opened on an existing SSH session. */
export interface ShellSession {
  id: string;
  sshSessionId: string;
  stream: ClientChannel;
  buffer: CommandOutput;
}
