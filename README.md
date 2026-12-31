<div align="center">

# ssh-mcp-server

**Manage SSH hosts from your MCP client using local connection profiles.**

[![CI](https://github.com/k6w/ssh-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/k6w/ssh-mcp-server/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@regele/ssh-mcp-server?label=npm)](https://www.npmjs.com/package/@regele/ssh-mcp-server)
[![License](https://img.shields.io/github/license/k6w/ssh-mcp-server)](LICENSE)

[Quick start](#quick-start) &nbsp;·&nbsp; [Authentication](#authentication) &nbsp;·&nbsp; [Tools](#tools) &nbsp;·&nbsp; [Development](#development)

</div>

Run commands, open interactive shells, transfer files, and manage systemd services or Docker containers over a persistent SSH connection. The MCP client supplies a profile name. The server verifies the host key and authenticates using a local SSH agent or key file.

## Quick start

### 1. Install the server

Use Node.js 22. Install the published package globally or launch it with `npx` from your MCP client.

```sh
npm install -g @regele/ssh-mcp-server
```

<details>
<summary>Build from source</summary>

Install [Bun](https://bun.sh) and build the CLI.

```sh
git clone https://github.com/k6w/ssh-mcp-server.git
cd ssh-mcp-server
bun install --frozen-lockfile
bun run build
```

</details>

### 2. Configure a host

On the computer running the MCP server, create `~/.ssh/mcp-profiles.json`.

```json
{
  "staging": {
    "host": "staging.example.com",
    "username": "deploy",
    "hostKeyFingerprint": "SHA256:<verified-host-key-fingerprint>"
  }
}
```

Replace the example host, username, and fingerprint with your own values. Get the server's fingerprint through a trusted channel. For example, an administrator can run `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256` on the server. Use the fingerprint of the host key negotiated by your server. SSH defaults to port 22. Set `port` in the profile when needed.

### 3. Add it to your MCP client

Use `npx` to launch the published package.

```json
{
  "mcpServers": {
    "ssh": {
      "command": "npx",
      "args": ["-y", "@regele/ssh-mcp-server"]
    }
  }
}
```

For Claude Code, run `claude mcp add ssh -- npx -y @regele/ssh-mcp-server`. For a source build, use `node` as the command and pass the absolute path to `dist/index.js`. Set `SSH_MCP_PROFILES` in the MCP server environment to use a different profile file.

Call `ssh_connect` with `{"profile":"staging"}` and use the returned `sessionId` for operations such as `ssh_server_status`. Existing callers using inline connection arguments need to pass a profile name.

## Authentication

| Method | Configuration |
| --- | --- |
| SSH agent | Load your key into the agent before connecting. The MCP server uses `SSH_AUTH_SOCK` when set. On Windows, it defaults to the OpenSSH agent. Set `SSH_AUTH_SOCK=pageant` for Pageant. |
| Local key file | Add `identityFile` to the profile. Relative paths resolve from the profile file's directory. |
| Encrypted key file | Add `identityFile` and `passphraseEnv`, which names an environment variable supplied directly to the MCP server process. |

A mismatched host key stops the connection before authentication. Verify host-key rotations before changing the profile. Keep private keys and passphrases in the local authentication setup.

## Tools

### Connection

| Tool | Description |
|------|-------------|
| `ssh_connect` | Open a session using a configured SSH profile |
| `ssh_disconnect` | Close session |
| `ssh_list_sessions` | List active sessions |

### Execution

| Tool | Description |
|------|-------------|
| `ssh_exec` | Run a command with a deadline and return output, exit code, and truncation status |
| `ssh_shell_start` | Open interactive PTY shell |
| `ssh_shell_send` | Send input to shell |
| `ssh_shell_read` | Read shell output |
| `ssh_shell_close` | Close shell |

### Background jobs

| Tool | Description |
|------|-------------|
| `ssh_job_start` | Start long-running command |
| `ssh_job_status` | Check job state |
| `ssh_job_output` | Read job output |
| `ssh_job_kill` | Request termination and check job status for confirmation |
| `ssh_job_list` | List jobs |

### Files (SFTP)

| Tool | Description |
|------|-------------|
| `ssh_file_read` | Read file contents |
| `ssh_file_write` | Stage a write and back up the original by default |
| `ssh_file_list` | List directory |
| `ssh_file_stat` | Get file metadata |
| `ssh_file_delete` | Delete file (requires `allowDangerous`) |
| `ssh_mkdir` | Create directory |

### Status

| Tool | Description |
|------|-------------|
| `ssh_server_status` | System snapshot: OS, load, memory, disk, services, containers |

### Services (systemd)

| Tool | Risk | Description |
|------|------|-------------|
| `ssh_service_status` | safe | Distinguish inactive, missing, and unavailable units |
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

## Security and behavior

Use a dedicated SSH account with only the permissions the MCP tools need. The command policy classifies shell text, and the remote account's permissions determine what its commands and SFTP operations can access.

| Area | Behavior |
| --- | --- |
| Command policy | Exec, shell input, job start, systemd, Docker, and status commands are classified before execution. Dangerous commands such as `docker stop` require `allowDangerous: true`. Blocked commands are refused. |
| File operations | File deletion requires `allowDangerous: true`. Overwriting a file requires the OpenSSH atomic rename extension. The replacement is a new file, so ownership or ACLs can differ. |
| Audit logs | Audited operations write JSON to stderr with command length, classification, and outcome. |
| Deadlines | A timed-out command triggers a termination request and channel close. SSH servers may ignore signals. Job status reports `killed` after the server reports SIGKILL. |
| Output | Command, job, and shell buffers retain the first 256 KiB. A shell read clears its buffer. Completed job records are retained for up to an hour, subject to the 64-job limit. |

## Development

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
node --test tests/integration.test.mjs
```

The integration suite runs the built MCP server against a disposable SSH host and agent. CI runs on Windows and Linux.

## License

[MIT](LICENSE)
