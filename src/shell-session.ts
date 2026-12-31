import { CommandOutput } from "./command-output.js";
import { randomUUID } from "node:crypto";
import { sessionManager } from "./session-manager.js";
import type { ShellSession } from "./types.js";

export class ShellManager {
  /** Open an interactive PTY shell on an SSH session; returns the shell ID. */
  startShell(sshSessionId: string): Promise<string> {
    const session = sessionManager.getSession(sshSessionId);
    if (!session) return Promise.reject(new Error(`Session not found: ${sshSessionId}`));

    return new Promise<string>((resolve, reject) => {
      session.client.shell({ term: "xterm" }, (err, stream) => {
        if (err) {
          reject(err);
          return;
        }
        const id = randomUUID();
        const shell: ShellSession = { id, sshSessionId, stream, buffer: new CommandOutput() };
        stream.on("data", (d: Buffer) => {
          shell.buffer.append(d);
        });
        stream.stderr.on("data", (d: Buffer) => {
          shell.buffer.append(d);
        });
        stream.on("close", () => {
          sessionManager.shellSessions.delete(id);
        });
        stream.on("error", () => {
          sessionManager.shellSessions.delete(id);
        });
        sessionManager.shellSessions.set(id, shell);
        resolve(id);
      });
    });
  }

  private getShell(shellId: string): ShellSession {
    const shell = sessionManager.shellSessions.get(shellId);
    if (!shell) throw new Error(`Shell not found: ${shellId}`);
    return shell;
  }

  sendToShell(shellId: string, input: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let shell: ShellSession;
      try {
        shell = this.getShell(shellId);
      } catch (e) {
        reject(e);
        return;
      }
      shell.stream.write(input, (err?: Error | null) => (err ? reject(err) : resolve()));
    });
  }

  /** Return accumulated output and clear the buffer. */
  readFromShell(shellId: string): { output: string; truncated: boolean } {
    const shell = this.getShell(shellId);
    const { text: output, truncated } = shell.buffer;
    shell.buffer = new CommandOutput();
    return { output, truncated };
  }

  closeShell(shellId: string): void {
    const shell = this.getShell(shellId);
    sessionManager.shellSessions.delete(shellId);
    try {
      shell.stream.close();
    } catch {
      // ignore
    }
  }
}

export const shellManager = new ShellManager();
