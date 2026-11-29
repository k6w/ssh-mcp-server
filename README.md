<div align="center">

# ssh-mcp-server

**SSH access for AI agents through the Model Context Protocol**

[![npm](https://img.shields.io/npm/v/ssh-mcp-server?style=flat-square)](https://www.npmjs.com/package/ssh-mcp-server)
[![license](https://img.shields.io/github/license/k6w/ssh-mcp-server?style=flat-square)](LICENSE)
[![node](https://img.shields.io/node/v/ssh-mcp-server?style=flat-square)](package.json)

[Installation](#installation) · [Configuration](#configuration) · [Tools](#tools) · [Security](#security)

</div>

---

An MCP server that lets AI agents connect to remote hosts over SSH. Run commands, manage files, control services and containers, and monitor server health — all through a persistent connection.

## Why

- **Persistent sessions** — connect once, run many commands without reconnecting
- **State preservation** — shell environment and working directory persist between calls
- **Policy enforcement** — commands classified by risk; destructive operations require confirmation
- **Audit logging** — all operations logged to stderr as JSON

## Installation

Requires [Node.js](https://nodejs.org) 18+ and [Bun](https://bun.sh) for building.

```bash
git clone https://github.com/k6w/ssh-mcp-server.git
cd ssh-mcp-server
bun install
bun run build
```

Verify:

```bash
node dist/index.js
# [ssh-mcp-server] started on stdio
```

## Configuration

### Claude Code

```bash
claude mcp add ssh -- node /path/to/ssh-mcp-server/dist/index.js
```

### MCP config file

```json
{
  "mcpServers": {
    "ssh": {
      "command": "node",
      "args": ["/path/to/ssh-mcp-server/dist/index.js"]
    }
  }
}
```

### SSH agent

Without password or key, the server uses your SSH agent (`SSH_AUTH_SOCK` or Pageant on Windows). Pass the socket explicitly if your client uses a minimal environment:

```json
{
  "mcpServers": {
    "ssh": {
      "command": "node",
      "args": ["/path/to/ssh-mcp-server/dist/index.js"],
      "env": { "SSH_AUTH_SOCK": "/path/to/agent.sock" }
    }
  }
}
```

## Architecture

```mermaid
flowchart LR
    subgraph Client
        A[MCP Client<br/>Claude Code, etc.]
    end

    subgraph Server[ssh-mcp-server]
        direction TB
        T[32 MCP Tools]
        T --> P[policy.ts<br/>risk classification]
        T --> AU[audit.ts<br/>JSON logging]
        T --> V[validation.ts<br/>input checks]
        T --> SM[session-manager.ts<br/>ssh2 connections]
        SM --> SS[shell-session.ts<br/>PTY shells]
        SM --> JM[job-manager.ts<br/>background jobs]
        SM --> SF[sftp-manager.ts<br/>file operations]
    end

    subgraph Remote
        H[Remote Hosts]
    end

    A <-->|stdio / JSON-RPC| T
    SM <-->|SSH| H
```

## Tools

32 tools across 7 categories.

### Connection

| Tool | Description |
|------|-------------|
| `ssh_connect` | Open session with password, key, or agent auth |
| `ssh_disconnect` | Close session |
| `ssh_list_sessions` | List active sessions |

### Execution

| Tool | Description |
|------|-------------|
| `ssh_exec` | Run command, return stdout/stderr/exitCode |
| `ssh_shell_start` | Open interactive PTY shell |
| `ssh_shell_send` | Send input to shell |
| `ssh_shell_read` | Read shell output |
| `ssh_shell_close` | Close shell |

### Background Jobs

| Tool | Description |
|------|-------------|
| `ssh_job_start` | Start long-running command |
| `ssh_job_status` | Check job state |
| `ssh_job_output` | Read job output |
| `ssh_job_kill` | Kill running job |
| `ssh_job_list` | List jobs |

### Files (SFTP)

| Tool | Description |
|------|-------------|
| `ssh_file_read` | Read file contents |
| `ssh_file_write` | Write file (auto-backup) |
| `ssh_file_list` | List directory |
| `ssh_file_stat` | Get file metadata |
| `ssh_file_delete` | Delete file |
| `ssh_mkdir` | Create directory |

### Status

| Tool | Description |
|------|-------------|
| `ssh_server_status` | System snapshot: OS, load, memory, disk, services, containers |

### Services (systemd)

| Tool | Risk | Description |
|------|------|-------------|
| `ssh_service_status` | safe | Show unit state |
| `ssh_service_start` | mutating | Start unit |
| `ssh_service_restart` | mutating | Restart with verification |
| `ssh_service_stop` | dangerous | Stop unit (requires `allowDangerous`) |
| `ssh_service_logs` | safe | Read journal entries |

### Docker

| Tool | Risk | Description |
|------|------|-------------|
| `ssh_docker_ps` | safe | List containers |
| `ssh_docker_logs` | safe | Container logs |
| `ssh_docker_start` | mutating | Start container |
| `ssh_docker_restart` | mutating | Restart container |
| `ssh_docker_stop` | dangerous | Stop container (requires `allowDangerous`) |
| `ssh_docker_compose_up` | mutating | Start compose stack |
| `ssh_docker_compose_down` | dangerous | Stop compose stack (requires `allowDangerous`) |

## Security

### Risk Tiers

Commands are classified before execution:

| Tier | Behavior | Examples |
|------|----------|----------|
| `safe` | Runs | `ls`, `cat`, `docker ps`, `systemctl status` |
| `mutating` | Runs | `mv`, `cp`, `docker start`, `systemctl restart` |
| `dangerous` | Requires `allowDangerous: true` | `rm -rf`, `kill -9`, `docker stop` |
| `blocked` | Always refused | `shutdown`, `reboot`, `rm -rf /`, `mkfs` |

### Coverage

| Tools | Policy | Audit |
|-------|--------|-------|
| `ssh_service_*`, `ssh_docker_*` | Yes | Yes |
| `ssh_server_status` | Yes | No |
| `ssh_exec`, `ssh_shell_*`, `ssh_job_*` | No | No |
| `ssh_file_*` | No | No |

> `ssh_exec` and shell tools pass commands directly. Use a restricted account.

### Audit Format

```json
{"timestamp":"2026-11-29T10:00:00.000Z","sessionId":"...","command":"systemctl restart nginx","tier":"mutating","allowed":true,"exitCode":0,"durationMs":412}
```

### Limitations

- **No host key verification** — accepts any server key
- **Credentials in memory** — passwords/keys kept for session lifetime
- **Timeouts don't cancel remote commands** — use jobs for long work
- **Sessions lost on restart** — not persistent

### Recommendations

1. Use a dedicated non-root account with limited sudo
2. Enable confirmation prompts in your MCP client
3. Prefer key authentication with passphrase
4. Keep `allowDangerous` off unless necessary
5. Review audit logs after agent sessions

## Development

```bash
bun install          # install dependencies
bun run build        # bundle to dist/index.js
bun run typecheck    # type-check with tsc
bun run start        # run server
```

## License

[MIT](LICENSE)
