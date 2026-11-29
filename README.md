# ssh-mcp-server

[![npm version](https://img.shields.io/npm/v/ssh-mcp-server.svg)](https://www.npmjs.com/package/ssh-mcp-server)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](#license)
[![MCP](https://img.shields.io/badge/MCP-compatible-8A2BE2.svg)](https://modelcontextprotocol.io)

**Give AI agents SSH access to your servers, through the Model Context Protocol.**

`ssh-mcp-server` is an [MCP](https://modelcontextprotocol.io) server that lets an agent connect to a VPS or any SSH host, run commands, manage files, services and Docker containers, and check server health. Its key feature is **persistent sessions**: connect once, run many commands, and the connection stays open between calls.

---

## Table of contents

- [Features](#-features)
- [Quick start](#-quick-start)
- [Installation](#-installation)
- [Configuration](#-configuration)
- [Tool reference](#-tool-reference)
- [Security considerations](#-security-considerations)
- [Architecture](#-architecture)
- [Development](#-development)
- [License](#license)

---

## ✨ Features

| | Feature | What it means |
|---|---|---|
| 🔌 | **Persistent sessions** | Connect once with `ssh_connect`; every later call reuses that connection. Working directory and environment changes made in a shell survive between calls. |
| ⚡ | **One-shot execution** | `ssh_exec` runs a command and returns `stdout`, `stderr`, `exitCode` and `timedOut`. |
| 🖥️ | **Interactive PTY shells** | Drive `top`, `vim`, `psql` or any other terminal program with `ssh_shell_*`. |
| ⏳ | **Background jobs** | Start long-running commands with `ssh_job_start`, poll their output, and kill them when needed. |
| 📁 | **File operations** | Read, write, list, stat, delete and create remote files and directories over SFTP. Writes back up the old file by default. |
| 📊 | **Server snapshot** | One call returns OS, uptime, load, memory, disks, failed services, Docker containers and logged-in users. |
| 🛠️ | **systemd & Docker** | Inspect, start, stop and restart services and containers, read their logs, and run Compose stacks. |
| 🛡️ | **Guarded by design** | Commands are classified by risk. Destructive operations are refused unless explicitly confirmed, and mutating actions are audit-logged. |
| 🔑 | **Flexible auth** | Password, private key (inline PEM), or your local SSH agent. |

---

## 🚀 Quick start

```bash
git clone <repository-url> ssh-mcp-server
cd ssh-mcp-server
bun install
bun run build
claude mcp add ssh -- node "$(pwd)/dist/index.js"
```

Then ask your agent to connect to a server and run `uptime`. The agent calls `ssh_connect`, then `ssh_exec`.

---

## 📦 Installation

### Requirements

- **Node.js 18 or later** to run the server (required by the MCP SDK).
- **[Bun](https://bun.sh)** to build from source. The build script calls `bun build`.

### From source

```bash
# Using Bun (recommended)
bun install
bun run build          # writes dist/index.js

# Using npm for dependencies
npm install
npm run build          # still needs bun on your PATH
```

`bun run build` produces `dist/index.js`, a single file built for Node. It is the entry point used in the configuration examples below.

### Verify

```bash
node dist/index.js
# [ssh-mcp-server] started on stdio
```

The server speaks MCP over stdin/stdout. Stop it with <kbd>Ctrl</kbd>+<kbd>C</kbd>. Logs go to stderr so they do not corrupt the protocol stream.

---

## ⚙️ Configuration

### Claude Code

Add the server with the CLI, using an absolute path to the built file:

```bash
claude mcp add ssh -- node /absolute/path/to/ssh-mcp-server/dist/index.js
```

To make it available to everyone working in a project, commit a `.mcp.json` at the project root:

```json
{
  "mcpServers": {
    "ssh": {
      "command": "node",
      "args": ["/absolute/path/to/ssh-mcp-server/dist/index.js"]
    }
  }
}
```

### Other MCP clients

Any MCP client that supports stdio servers uses the same shape. For example, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "ssh": {
      "command": "node",
      "args": ["/absolute/path/to/ssh-mcp-server/dist/index.js"]
    }
  }
}
```

### Using the SSH agent

If you connect without a password or key, the server uses your SSH agent:

- **Linux / macOS:** the agent socket from `SSH_AUTH_SOCK`.
- **Windows:** the `SSH_AUTH_SOCK` variable if set, otherwise Pageant.

Make sure the agent variable reaches the server process. Some clients start servers with a minimal environment, so pass it explicitly:

```json
{
  "mcpServers": {
    "ssh": {
      "command": "node",
      "args": ["/absolute/path/to/ssh-mcp-server/dist/index.js"],
      "env": {
        "SSH_AUTH_SOCK": "/path/to/agent.sock"
      }
    }
  }
}
```

---

## 🧰 Tool reference

The server exposes **32 tools** in seven groups. Parameters marked *optional* can be omitted. Defaults are shown in the table.

Every tool returns JSON as text. On failure it returns an error result whose text starts with the tool name, for example `ssh_exec failed: ...`.

### Connection

| Tool | Parameters | Returns | Description |
|---|---|---|---|
| `ssh_connect` | `host`, `username`, `port` (22), `password`?, `privateKey`?, `passphrase`? | `sessionId`, `message` | Open an SSH session. Uses the password, the inline PEM key, or the SSH agent if neither is given. |
| `ssh_disconnect` | `sessionId` | `message` | Close a session and any shells attached to it. |
| `ssh_list_sessions` | none | `count`, `sessions[]` | List active sessions with host, username and connection time. |

`ssh_connect` validates `host` (hostname, IPv4 or IPv6) and `username` before it connects. `privateKey` takes the key **contents** (the PEM text), not a file path.

```json
// ssh_connect
{
  "host": "203.0.113.10",
  "username": "deploy",
  "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----"
}
```

```json
// result
{
  "sessionId": "5f0c2a7e-9b1d-4f3a-8c2e-1a2b3c4d5e6f",
  "message": "Connected to 203.0.113.10:22"
}
```

Sessions send a keepalive every 30 seconds. A connection that misses three keepalives is dropped. Sessions live in the server's memory and end when the server process exits.

### Command execution

| Tool | Parameters | Returns | Description |
|---|---|---|---|
| `ssh_exec` | `sessionId`, `command`, `timeout` (30000 ms) | `stdout`, `stderr`, `exitCode`, `timedOut` | Run one command and wait for it to finish. |
| `ssh_shell_start` | `sessionId` | `shellId` | Open an interactive PTY shell (`xterm`). |
| `ssh_shell_send` | `shellId`, `input` | `sent` | Type text into the shell. A trailing newline is added if missing. |
| `ssh_shell_read` | `shellId` | `output` | Return output produced since the last read, and clear it. |
| `ssh_shell_close` | `shellId` | `closed` | Close the shell. |

```json
// ssh_exec
{ "sessionId": "5f0c2a7e-…", "command": "df -h /" }
```

```json
// result
{
  "stdout": "Filesystem      Size  Used Avail Use% Mounted on\n/dev/vda1        40G   12G   28G  30% /\n",
  "stderr": "",
  "exitCode": 0,
  "timedOut": false
}
```

**Shells keep state.** A `cd` or `export` in one `ssh_shell_send` is still in effect for the next:

```json
// ssh_shell_start
{ "sessionId": "5f0c2a7e-…" }   // → { "shellId": "9d8c…" }

// ssh_shell_send
{ "shellId": "9d8c…", "input": "cd /var/www/app && export NODE_ENV=production" }

// ssh_shell_send
{ "shellId": "9d8c…", "input": "pwd" }

// ssh_shell_read
{ "shellId": "9d8c…" }   // → { "output": "/var/www/app\r\n..." }
```

> **Timeouts:** when `ssh_exec` times out, it stops waiting and returns `timedOut: true` with empty output. **The remote command keeps running.** Use a background job for anything that may run long.

### Background jobs

| Tool | Parameters | Returns | Description |
|---|---|---|---|
| `ssh_job_start` | `sessionId`, `command` | `jobId`, `status` | Start a command in the background. |
| `ssh_job_status` | `jobId` | `status`, `exitCode`, `startedAt`, `completedAt`, `outputLength` | Check whether a job is running, completed, failed or killed. |
| `ssh_job_output` | `jobId`, `tail`? | `stdout`, `stderr`, `complete` | Read output so far. Works while the job runs. `tail` keeps only the last N lines per stream. |
| `ssh_job_kill` | `jobId` | `killed` | Send `KILL` to a running job. |
| `ssh_job_list` | `sessionId`? | `jobs[]` | List jobs, optionally for one session. |

```json
// ssh_job_start
{ "sessionId": "5f0c2a7e-…", "command": "tar -czf /tmp/backup.tgz /var/www" }
// → { "jobId": "b41e…", "status": "running" }

// ssh_job_output
{ "jobId": "b41e…", "tail": 20 }
// → { "stdout": "", "stderr": "", "complete": false }
```

### File operations

File tools use SFTP. Paths are remote paths.

| Tool | Parameters | Returns | Description |
|---|---|---|---|
| `ssh_file_read` | `sessionId`, `path`, `maxBytes` (1 MB) | `content`, `size`, `truncated` | Read a file as UTF-8. Reads at most `maxBytes`. |
| `ssh_file_write` | `sessionId`, `path`, `content`, `backup` (true) | `written`, `backupPath`? | Write a file. If it exists and `backup` is true, it is copied to `<path>.bak.<timestamp>` first. |
| `ssh_file_list` | `sessionId`, `path` | `entries[]` | List a directory. Each entry has `name`, `type`, `size`, `modified`. |
| `ssh_file_stat` | `sessionId`, `path` | `exists`, `size`, `modified`, `isDirectory` | Get file metadata. Returns `exists: false` when the path is missing. |
| `ssh_file_delete` | `sessionId`, `path` | `deleted` | Delete one remote file. It does not remove directories. |
| `ssh_mkdir` | `sessionId`, `path` | `created` | Create one directory. It is not recursive. |

```json
// ssh_file_write
{
  "sessionId": "5f0c2a7e-…",
  "path": "/etc/nginx/conf.d/app.conf",
  "content": "server { listen 80; server_name example.com; }\n"
}
// → { "written": true, "backupPath": "/etc/nginx/conf.d/app.conf.bak.2026-11-29T10-00-00-000Z" }
```

### Server status

| Tool | Parameters | Returns | Description |
|---|---|---|---|
| `ssh_server_status` | `sessionId` | see below | Read-only snapshot of the host in one call. |

It runs seven read-only commands in parallel: `uname`, `uptime`, `free`, `df`, `systemctl list-units --failed`, `docker ps` and `who`. Each has a 15-second limit. If one section fails, the rest are still returned and the problem is listed under `warnings`. Docker fields are omitted when Docker is not installed.

```json
// result (abridged)
{
  "os": "Linux web-1 6.8.0-45-generic #45-Ubuntu SMP x86_64 GNU/Linux",
  "uptime": "3 days,  4:12",
  "load": { "one": 0.1, "five": 0.05, "fifteen": 0.01 },
  "memory": { "totalMB": 3934, "usedMB": 1201, "freeMB": 2733, "percentUsed": 30.5 },
  "disks": [
    { "mount": "/", "size": "40G", "used": "12G", "available": "28G", "percentUsed": 30 }
  ],
  "failedServices": [],
  "dockerContainers": [ { "name": "web", "status": "Up 3 days" } ],
  "loggedInUsers": ["deploy"]
}
```

### systemd services

| Tool | Parameters | Returns | Risk | Description |
|---|---|---|---|---|
| `ssh_service_status` | `sessionId`, `serviceName` | `active`, `status`, `description`, `pid`?, `memory`?, `output` | Read-only | Show a unit's state. An inactive unit is a normal result, not an error. |
| `ssh_service_start` | `sessionId`, `serviceName` | `started` | Mutating | Start a unit. |
| `ssh_service_restart` | `sessionId`, `serviceName`, `verify` (true) | `restarted`, `verified`?, `status`? | Mutating | Restart a unit. With `verify`, waits 2 seconds and reports whether it is active. |
| `ssh_service_stop` | `sessionId`, `serviceName`, `allowDangerous` (false) | `stopped` | **Dangerous** | Stop a unit. Refused unless `allowDangerous` is `true`. |
| `ssh_service_logs` | `sessionId`, `serviceName`, `lines` (100, max 10000), `since`? | `logs` | Read-only | Read journal entries. `since` accepts values such as `"1h ago"` or `"2026-11-29 10:00"`. |

```json
// ssh_service_restart
{ "sessionId": "5f0c2a7e-…", "serviceName": "nginx" }
// → { "restarted": true, "verified": true, "status": "active (running) since …" }

// ssh_service_stop (refused without confirmation)
{ "sessionId": "5f0c2a7e-…", "serviceName": "nginx" }
// → error: policy denied … (requires confirmation: allowDangerous)

// ssh_service_stop (confirmed)
{ "sessionId": "5f0c2a7e-…", "serviceName": "nginx", "allowDangerous": true }
```

### Docker

| Tool | Parameters | Returns | Risk | Description |
|---|---|---|---|---|
| `ssh_docker_ps` | `sessionId`, `all` (false) | `containers[]` | Read-only | List containers with `id`, `name`, `image`, `status`, `ports`. `all: true` includes stopped ones. |
| `ssh_docker_logs` | `sessionId`, `container`, `tail` (100), `since`? | `logs` | Read-only | Container logs. `since` takes a duration (`10m`) or a timestamp. |
| `ssh_docker_start` | `sessionId`, `container` | `started` | Mutating | Start a container. |
| `ssh_docker_restart` | `sessionId`, `container` | `restarted` | Mutating | Restart a container. |
| `ssh_docker_stop` | `sessionId`, `container`, `allowDangerous` (false) | `stopped` | **Dangerous** | Stop a container. Refused unless `allowDangerous` is `true`. |
| `ssh_docker_compose_up` | `sessionId`, `path`, `detach` (true) | `started`, `output` | Mutating | Run `docker compose -f <path> up`. |
| `ssh_docker_compose_down` | `sessionId`, `path`, `allowDangerous` (false) | `stopped` | **Dangerous** | Run `docker compose -f <path> down`. Refused unless `allowDangerous` is `true`. |

```json
// ssh_docker_ps
{ "sessionId": "5f0c2a7e-…" }
// → {
//     "containers": [
//       { "id": "a1b2c3d4e5f6", "name": "web", "image": "nginx:1.27",
//         "status": "Up 3 days", "ports": "0.0.0.0:80->80/tcp" }
//     ]
//   }

// ssh_docker_compose_up
{ "sessionId": "5f0c2a7e-…", "path": "/srv/app/docker-compose.yml" }
```

`detach` defaults to `true`. Foreground mode has no timeout and can hang the session, so keep the default unless you have a reason.

---

## 🔒 Security considerations

This server gives an AI agent a live shell on your machines. Read this section before you point it at anything important.

### Command classification

Shell commands are classified into four risk tiers by the policy engine (`src/policy.ts`). The classifier is deliberately conservative: compound commands (pipes, `;`, `&&`, subshells) take the tier of their riskiest part, and unknown commands count as **mutating**.

| Tier | Meaning | Examples | Behaviour |
|---|---|---|---|
| `safe` | Read-only | `ls`, `cat`, `systemctl status`, `docker ps` | Runs |
| `mutating` | Changes state | `mv`, `systemctl restart`, `docker start` | Runs |
| `dangerous` | Destructive or disruptive | `rm -rf /tmp/x`, `kill -9`, `systemctl stop`, `docker stop` | Refused unless `allowDangerous: true` |
| `blocked` | Never runs | `shutdown`, `reboot`, `rm -rf /`, `mkfs`, fork bombs | Always refused |

Where the policy engine applies:

| Tool group | Policy check | Audit log |
|---|---|---|
| `ssh_service_*` | ✅ | ✅ |
| `ssh_docker_*` | ✅ | ✅ |
| `ssh_server_status` | ✅ (its fixed read-only commands) | — |
| `ssh_exec`, `ssh_shell_*`, `ssh_job_*` | ❌ | ❌ |
| `ssh_file_*`, `ssh_mkdir` | ❌ | ❌ |

> **Important:** `ssh_exec`, the shell tools and the job tools run the command you give them without classification. Use them with an account that is limited to what the agent should do. The policy engine is a guardrail for the tools that use it. It is not a sandbox.

### Audit logging

Operations from the service and Docker tools write one JSON line per attempt to **stderr**, including refused ones:

```json
{"timestamp":"2026-11-29T10:00:00.000Z","sessionId":"5f0c2a7e-…","command":"systemctl restart nginx","tier":"mutating","allowed":true,"exitCode":0,"durationMs":412}
```

Command text is written as-is. Do not put secrets on command lines.

### Input validation

Inputs are checked before they reach the network or a shell:

| Input | Rule |
|---|---|
| `host` | Valid hostname, IPv4 or IPv6 literal. Whitespace and shell or URL characters are rejected. |
| `port` | Integer from 1 to 65535. |
| `username` | Up to 255 characters from `A-Z a-z 0-9 . _ @ \ $ -`. Cannot start with `-`. |
| `serviceName` | Letters, digits, `.`, `_`, `@`, `-`. Cannot start with `-`. |
| `container` | Letters, digits, `.`, `_`, `-`. Must start with a letter or digit. |
| File and compose paths | Must not contain NUL bytes. Compose paths must not contain newlines. |
| `since` (logs) | Restricted format, no control characters. |

`ssh_exec` passes the command to the remote shell **unchanged**. That is how it is meant to work, but it means the input is not validated.

### Known limitations

- **Host keys are not verified.** The SSH client is configured without a host key verifier, so it accepts whatever key the server presents. A machine in the middle could impersonate the server and capture passwords. Only connect over networks you trust, or add host key checking before relying on this in production.
- **Credentials stay in memory.** Passwords and keys arrive as tool arguments and are kept with the session for its lifetime.
- **`ssh_exec` timeouts do not cancel the remote command.** Use `ssh_job_start` for long work.
- **Output is not capped.** `ssh_exec`, `ssh_shell_read` and `ssh_job_output` return everything they have. Use `tail` for jobs and `maxBytes` for file reads.
- **Sessions are not persistent across restarts.** Closing the server closes every session.

### Recommendations

1. **Use a dedicated, non-root account** on each server, with `sudo` limited to the commands the agent needs.
2. **Require confirmation in your MCP client** for the SSH tools, so a human approves each call.
3. **Prefer key authentication** and protect the key with a passphrase or an agent.
4. **Keep `allowDangerous` off** unless you have reviewed the exact command.
5. **Check audit logs** on the server's stderr after an agent session.

---

## 🏗️ Architecture

```
┌────────────────────────┐        stdio (MCP / JSON-RPC)        ┌──────────────────────────────────────┐
│  MCP client            │ ◄──────────────────────────────────► │  ssh-mcp-server                      │
│  (Claude Code, etc.)   │                                       │                                      │
└────────────────────────┘                                       │  tools/*        32 MCP tools         │
                                                                 │     │                                │
                                                                 │     ├── policy.ts      risk tiers    │
                                                                 │     ├── audit.ts       JSON audit    │
                                                                 │     ├── validation.ts  input checks  │
                                                                 │     ▼                                │
                                                                 │  session-manager.ts   (ssh2 Client)  │
                                                                 │     ├── shell-session.ts   PTY       │
                                                                 │     ├── job-manager.ts     jobs      │
                                                                 │     └── sftp-manager.ts    files     │
                                                                 └───────────────────┬──────────────────┘
                                                                                     │  SSH
                                                                                     ▼
                                                                 ┌──────────────────────────────────────┐
                                                                 │  Remote hosts (VPS, servers, ...)    │
                                                                 └──────────────────────────────────────┘
```

| Path | Role |
|---|---|
| `src/index.ts` | Entry point. Registers every tool group and connects the stdio transport. |
| `src/server.ts` | The shared MCP server instance. |
| `src/session-manager.ts` | Opens and tracks SSH connections. |
| `src/shell-session.ts` | Interactive PTY shells. |
| `src/job-manager.ts` | Background jobs and their output. |
| `src/sftp-manager.ts` | File operations over SFTP. |
| `src/policy.ts` | Command risk classifier. |
| `src/audit.ts` | JSON audit lines on stderr. |
| `src/validation.ts` | Host, port and username validators. |
| `src/tools/` | One file per tool group. |

---

## 🧑‍💻 Development

| Command | Does |
|---|---|
| `bun install` | Install dependencies. |
| `bun run build` | Bundle `src/index.ts` into `dist/index.js` (Node target). |
| `bun run start` | Run the built server with Bun. |
| `bun run typecheck` | Type-check with `tsc --noEmit`. |

The server writes logs to stderr only. Anything written to stdout breaks the MCP protocol.

---

## License

Released under the [MIT License](https://opensource.org/licenses/MIT).

```
MIT License

Copyright (c) 2026 ssh-mcp-server contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
