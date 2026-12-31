import { CommandOutput } from "./command-output.js";
import { randomUUID } from "node:crypto";
import type { ClientChannel } from "ssh2";
import { sessionManager } from "./session-manager.js";

export interface Job {
  id: string;
  sessionId: string;
  command: string;
  status: "running" | "completed" | "failed" | "killed";
  stdout: CommandOutput;
  stderr: CommandOutput;
  cancelRequested: boolean;
  exitSignal?: string;
  exitCode: number | null;
  startedAt: Date;
  completedAt?: Date;
  stream?: ClientChannel; // For killing
}

export class JobManager {
  private openings = 0;
  private jobs = new Map<string, Job>();

  /** Start a command in the background and return the job ID. */
  startJob(sessionId: string, command: string): Promise<string> {
    const session = sessionManager.getSession(sessionId);
    if (!session) return Promise.reject(new Error(`Session not found: ${sessionId}`));

    this.prune();
    if (this.jobs.size + this.openings >= 64) {
      const oldest = [...this.jobs.values()].find((job) => job.completedAt);
      if (!oldest) return Promise.reject(new Error("Too many active jobs"));
      this.jobs.delete(oldest.id);
    }
    this.openings++;
    return new Promise<string>((resolve, reject) => {
      session.client.exec(command, (err, stream) => {
        if (err) {
          reject(err);
          return;
        }
        const job: Job = {
          id: randomUUID(),
          sessionId,
          command,
          status: "running",
          stdout: new CommandOutput(),
          stderr: new CommandOutput(),
          cancelRequested: false,
          exitCode: null,
          startedAt: new Date(),
          stream,
        };
        this.jobs.set(job.id, job);

        const finish = (status: Job["status"]): void => {
          if (job.status !== "running") return;
          job.status = status;
          job.completedAt = new Date();
          delete job.stream;
        };

        stream.on("exit", (code: number | null, signal?: string) => {
          job.exitSignal = signal;
          if (typeof code === "number") job.exitCode = code;
        });
        stream.on("data", (d: Buffer) => {
          job.stdout.append(d);
        });
        stream.stderr.on("data", (d: Buffer) => {
          job.stderr.append(d);
        });
        stream.on("error", (e: Error) => {
          job.stderr.append(Buffer.from(`\n[stream error] ${e.message}`));
          finish("failed");
        });
        stream.on("close", (code?: number | null) => {
          if (job.exitCode === null && typeof code === "number") job.exitCode = code;
          if (job.cancelRequested && job.exitSignal === "SIGKILL") finish("killed");
          else finish(job.exitCode === 0 ? "completed" : "failed");
        });

        resolve(job.id);
      });
    }).finally(() => { this.openings--; });
  }

  private prune(): void {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [id, job] of this.jobs) {
      if (job.completedAt && job.completedAt.getTime() < cutoff) this.jobs.delete(id);
    }
  }

  getJob(jobId: string): Job | undefined {
    this.prune();
    return this.jobs.get(jobId);
  }

  listJobs(sessionId?: string): Job[] {
    this.prune();
    const all = [...this.jobs.values()];
    return sessionId === undefined ? all : all.filter((j) => j.sessionId === sessionId);
  }

  readOutput(jobId: string): { stdout: string; stderr: string; complete: boolean; truncated: boolean } {
    const job = this.getJob(jobId);
    if (!job) throw new Error(`Job not found: ${jobId}`);
    return {
      stdout: job.stdout.text, stderr: job.stderr.text, complete: job.status !== "running",
      truncated: job.stdout.truncated || job.stderr.truncated,
    };
  }

  async killJob(jobId: string): Promise<void> {
    const job = this.getJob(jobId);
    if (!job) throw new Error(`Job not found: ${jobId}`);
    if (job.status !== "running") throw new Error(`Job is not running (status: ${job.status})`);
    if (!job.stream) throw new Error("Job channel is unavailable");
    job.stream.signal("KILL");
    job.cancelRequested = true;
  }
}

export const jobManager = new JobManager();
