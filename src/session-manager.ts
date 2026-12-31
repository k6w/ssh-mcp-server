import { createHash, randomUUID } from "node:crypto";
import { Client } from "ssh2";
import { CommandOutput } from "./command-output.js";
import type { ClientChannel, ConnectConfig } from "ssh2";
import type {
  ExecResult,
  SSHSession,
  SSHSessionConfig,
  ShellSession,
} from "./types.js";

export interface SessionSummary {
  id: string;
  host: string;
  username: string;
  connectedAt: Date;
}

const READY_TIMEOUT_MS = 20000;

export class SessionManager {
  readonly sessions = new Map<string, SSHSession>();
  readonly shellSessions = new Map<string, ShellSession>();

  /** Open a connection and return its session ID. */
  connect(config: SSHSessionConfig): Promise<string> {
    const { host, port, username, hostKeyFingerprint, agent, privateKey, passphrase } = config;
    return new Promise<string>((resolve, reject) => {
      const client = new Client();
      const id = randomUUID();
      let settled = false;

      let hostKeyRejected = false;
      const connectConfig: ConnectConfig = {
        host,
        port,
        username,
        agent,
        privateKey,
        passphrase,
        keepaliveInterval: 30000,
        keepaliveCountMax: 3,
        readyTimeout: READY_TIMEOUT_MS,
        hostVerifier: (key: Buffer) => {
          const fingerprint = createHash("sha256").update(key).digest("base64").replace(/=+$/, "");
          hostKeyRejected = `SHA256:${fingerprint}` !== hostKeyFingerprint;
          return !hostKeyRejected;
        },
      };

      client.on("ready", () => {
        if (settled) return;
        settled = true;
        const now = new Date();
        this.sessions.set(id, {
          id,
          host,
          username,
          client,
          connectedAt: now,
          lastUsedAt: now,
        });
        resolve(id);
      });

      client.on("error", () => {
        if (!settled) {
          settled = true;
          client.end();
          reject(new Error(hostKeyRejected
            ? "SSH host key does not match the configured fingerprint."
            : "SSH connection failed. Check host reachability and the configured SSH identity."));
          return;
        }
        // Post-connect error: drop the session (a 'close' event usually follows).
        this.cleanup(id);
      });

      client.on("close", () => {
        if (!settled) {
          settled = true;
          reject(new Error(`SSH connection to ${host}:${port} closed before ready`));
        }
        this.cleanup(id);
      });

      try {
        client.connect(connectConfig);
      } catch {
        settled = true;
        reject(new Error("Cannot initialize SSH authentication. Check the configured SSH identity."));
      }
    });
  }

  /** Close a session and any shells attached to it. */
  async disconnect(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    this.cleanup(sessionId);
    session.client.end();
  }

  getSession(sessionId: string): SSHSession | undefined {
    const session = this.sessions.get(sessionId);
    if (session) session.lastUsedAt = new Date();
    return session;
  }

  listSessions(): SessionSummary[] {
    return [...this.sessions.values()].map((s) => ({
      id: s.id,
      host: s.host,
      username: s.username,
      connectedAt: s.connectedAt,
    }));
  }

  async exec(sessionId: string, command: string, timeout = 30000): Promise<ExecResult> {
    const result = await this.execWithDeadline(sessionId, command, timeout);
    if (result.timedOut) throw new Error(`Command timed out after ${timeout}ms; remote termination is unconfirmed.`);
    return result;
  }

  execWithDeadline(sessionId: string, command: string, timeout: number): Promise<ExecResult & { timedOut: boolean }> {
    const session = this.getSession(sessionId);
    if (!session) return Promise.reject(new Error(`Session not found: ${sessionId}`));

    return new Promise((resolve, reject) => {
      const stdout = new CommandOutput();
      const stderr = new CommandOutput();
      let channel: ClientChannel | undefined;
      let timedOut = false;
      let exitCode: number | null = null;
      const result = () => ({
        stdout: stdout.text, stderr: stderr.text, exitCode, timedOut,
        truncated: stdout.truncated || stderr.truncated,
      });
      const stop = (stream: ClientChannel) => {
        stream.on("error", () => {});
        try { stream.signal("KILL"); } catch { /* Signal delivery is best effort. */ }
        try { stream.close(); } catch { /* Channel may already be closed. */ }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        if (channel) stop(channel);
        resolve(result());
      }, timeout);

      try {
        session.client.exec(command, (err, stream) => {
          if (err) {
            clearTimeout(timer);
            reject(err);
            return;
          }
          if (timedOut) {
            stop(stream);
            return;
          }
          channel = stream;
          stream.on("data", (data: Buffer) => stdout.append(data));
          stream.stderr.on("data", (data: Buffer) => stderr.append(data));
          stream.on("exit", (code: number | null) => { exitCode = code; });
          stream.on("error", (error: Error) => {
            clearTimeout(timer);
            reject(error);
          });
          stream.on("close", () => {
            clearTimeout(timer);
            session.lastUsedAt = new Date();
            resolve(result());
          });
        });
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  /** Remove a session and its shells from the maps (idempotent). */
  private cleanup(sessionId: string): void {
    for (const [shellId, shell] of this.shellSessions) {
      if (shell.sshSessionId === sessionId) {
        try {
          shell.stream.close();
        } catch {
          // ignore
        }
        this.shellSessions.delete(shellId);
      }
    }
    this.sessions.delete(sessionId);
  }
}

export const sessionManager = new SessionManager();
