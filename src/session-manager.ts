import { randomUUID } from "node:crypto";
import { Client } from "ssh2";
import type { ConnectConfig } from "ssh2";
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
    return new Promise<string>((resolve, reject) => {
      const client = new Client();
      const id = randomUUID();
      let settled = false;

      const connectConfig: ConnectConfig = {
        host: config.host,
        port: config.port,
        username: config.username,
        keepaliveInterval: 30000,
        keepaliveCountMax: 3,
        readyTimeout: READY_TIMEOUT_MS,
      };
      if (config.password !== undefined) connectConfig.password = config.password;
      if (config.privateKey !== undefined) {
        connectConfig.privateKey = config.privateKey;
        if (config.passphrase !== undefined) connectConfig.passphrase = config.passphrase;
      }
      if (config.password === undefined && config.privateKey === undefined) {
        // Fall back to the local SSH agent.
        const agent = process.env.SSH_AUTH_SOCK ?? (process.platform === "win32" ? "pageant" : undefined);
        if (!agent) {
          reject(new Error("No password, privateKey, or SSH agent available for authentication"));
          return;
        }
        connectConfig.agent = agent;
      }

      client.on("ready", () => {
        if (settled) return;
        settled = true;
        const now = new Date();
        this.sessions.set(id, {
          id,
          config,
          client,
          connectedAt: now,
          lastUsedAt: now,
        });
        resolve(id);
      });

      client.on("error", (err) => {
        if (!settled) {
          settled = true;
          client.end();
          reject(new Error(`SSH connection to ${config.host}:${config.port} failed: ${err.message}`));
          return;
        }
        // Post-connect error: drop the session (a 'close' event usually follows).
        this.cleanup(id);
      });

      client.on("close", () => {
        if (!settled) {
          settled = true;
          reject(new Error(`SSH connection to ${config.host}:${config.port} closed before ready`));
        }
        this.cleanup(id);
      });

      try {
        client.connect(connectConfig);
      } catch (err) {
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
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
      host: s.config.host,
      username: s.config.username,
      connectedAt: s.connectedAt,
    }));
  }

  exec(sessionId: string, command: string): Promise<ExecResult> {
    const session = this.getSession(sessionId);
    if (!session) return Promise.reject(new Error(`Session not found: ${sessionId}`));

    return new Promise<ExecResult>((resolve, reject) => {
      session.client.exec(command, (err, stream) => {
        if (err) {
          reject(err);
          return;
        }
        let stdout = "";
        let stderr = "";
        let exitCode: number | null = null;
        stream.on("exit", (code: number | null) => {
          exitCode = code;
        });
        stream.on("data", (d: Buffer) => {
          stdout += d.toString("utf8");
        });
        stream.stderr.on("data", (d: Buffer) => {
          stderr += d.toString("utf8");
        });
        stream.on("error", reject);
        stream.on("close", (code?: number | null) => {
          if (exitCode === null && typeof code === "number") exitCode = code;
          session.lastUsedAt = new Date();
          resolve({ stdout, stderr, exitCode });
        });
      });
    });
  }

  /** Remove a session and its shells from the maps (idempotent). */
  private cleanup(sessionId: string): void {
    for (const [shellId, shell] of this.shellSessions) {
      if (shell.sshSessionId === sessionId) {
        try {
          shell.stream.end();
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
