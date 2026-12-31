import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import ssh2 from "ssh2";

function key(encryption = {}) {
  return generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem", ...encryption },
    publicKeyEncoding: { type: "pkcs1", format: "pem" },
  }).privateKey;
}

function listen(server, options) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options, resolve);
  });
}

function sftpString(text) {
  const value = Buffer.from(text);
  const buffer = Buffer.alloc(4 + value.length);
  buffer.writeUInt32BE(value.length);
  value.copy(buffer, 4);
  return buffer;
}

function advertiseAtomicRename(sftp, files) {
  // ssh2's server sends a fixed VERSION packet. Extend it for this test channel.
  const protocol = sftp._protocol;
  const channelData = protocol.channelData;
  protocol.channelData = function (id, data) {
    if (id === sftp.outgoing.id && data.length === 9 && data[4] === 2) {
      this.channelData = channelData;
      data = Buffer.concat([data, sftpString("posix-rename@openssh.com"), sftpString("1")]);
      data.writeUInt32BE(data.length - 4);
    }
    return channelData.call(this, id, data);
  };
  sftp.on("EXTENDED", (id, name, data) => {
    const { OK, NO_SUCH_FILE, OP_UNSUPPORTED } = ssh2.utils.sftp.STATUS_CODE;
    if (name !== "posix-rename@openssh.com") return sftp.status(id, OP_UNSUPPORTED);
    const end = 4 + data.readUInt32BE();
    const from = data.toString("utf8", 4, end);
    const to = data.toString("utf8", end + 4, end + 4 + data.readUInt32BE(end));
    if (!files.has(from)) return sftp.status(id, NO_SUCH_FILE);
    files.set(to, files.get(from));
    files.delete(from);
    sftp.status(id, OK);
  });
}

function serveFiles(sftp, files, atomicRename) {
  if (atomicRename) advertiseAtomicRename(sftp, files);
  const { OK, EOF, NO_SUCH_FILE, FAILURE } = ssh2.utils.sftp.STATUS_CODE;
  const handles = new Map();
  sftp.on("LSTAT", (id, path) => {
    const data = files.get(path);
    if (data) sftp.attrs(id, { size: data.length, mode: 0o100600 });
    else sftp.status(id, NO_SUCH_FILE);
  });
  sftp.on("OPEN", (id, path, flags) => {
    const writing = Boolean(flags & ssh2.utils.sftp.OPEN_MODE.WRITE);
    if (!writing && !files.has(path)) return sftp.status(id, NO_SUCH_FILE);
    if (writing && files.has(path)) return sftp.status(id, FAILURE);
    if (writing) files.set(path, Buffer.alloc(0));
    const handle = Buffer.from(randomUUID());
    handles.set(handle.toString(), path);
    sftp.handle(id, handle);
  });
  sftp.on("READ", (id, handle, offset, length) => {
    const data = files.get(handles.get(handle.toString())).subarray(offset, offset + length);
    if (data.length) sftp.data(id, data);
    else sftp.status(id, EOF);
  });
  sftp.on("WRITE", (id, handle, offset, data) => {
    const path = handles.get(handle.toString());
    if (data.toString() === "fail-upload") return sftp.status(id, FAILURE);
    const original = files.get(path);
    const updated = Buffer.alloc(Math.max(original.length, offset + data.length));
    original.copy(updated);
    data.copy(updated, offset);
    files.set(path, updated);
    sftp.status(id, OK);
  });
  sftp.on("CLOSE", (id, handle) => {
    const path = handles.get(handle.toString());
    handles.delete(handle.toString());
    const status = files.get(path)?.toString() === "fail-close" ? FAILURE : OK;
    setTimeout(() => sftp.status(id, status), 15);
  });
  sftp.on("REMOVE", (id, path) => sftp.status(id, files.delete(path) ? OK : NO_SUCH_FILE));
  sftp.on("RENAME", (id, from, to) => {
    if (files.has(to)) return sftp.status(id, FAILURE);
    files.set(to, files.get(from));
    files.delete(from);
    sftp.status(id, OK);
  });
}

test("SSH profiles and remote operations through MCP", { timeout: 25000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ssh-mcp-test-"));
  const passphrase = "disposable-passphrase";
  const hostKey = key();
  const identity = key({ cipher: "aes-256-cbc", passphrase });
  const parsed = ssh2.utils.parseKey(identity, passphrase);
  const fingerprint = "SHA256:" + createHash("sha256")
    .update(ssh2.utils.parseKey(hostKey).getPublicSSH()).digest("base64").replace(/=+$/, "");

  const socketPath = process.platform === "win32"
    ? String.raw`\\.\pipe\ssh-mcp-test-${randomUUID()}`
    : join(dir, "agent.sock");
  let agentSignatures = 0;
  const agent = createServer((socket) => {
    const protocol = new ssh2.AgentProtocol(false);
    socket.on("error", () => protocol.destroy());
    protocol.on("error", () => socket.destroy());
    socket.pipe(protocol).pipe(socket);
    protocol.on("identities", (request) => protocol.getIdentitiesReply(request, [parsed]));
    protocol.on("sign", (request, _publicKey, data, flags) => {
      agentSignatures++;
      protocol.signReply(request, parsed.sign(data, flags.hash));
    });
  });
  const files = new Map([["/existing", Buffer.from("original")]]);
  const signals = [];
  let authAttempts = 0;
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on("error", () => {});
    let username;
    client.on("authentication", (ctx) => {
      authAttempts++;
      if (ctx.method === "publickey" && ["deploy", "legacy"].includes(ctx.username)
        && ctx.key.data.equals(parsed.getPublicSSH())
        && (!ctx.signature || parsed.verify(ctx.blob, ctx.signature, ctx.hashAlgo))) {
        username = ctx.username;
        ctx.accept();
      } else ctx.reject(["publickey"]);
    });
    client.on("ready", () => client.on("session", (accept) => {
      const session = accept();
      let running;
      session.on("exec", (open, _reject, { command }) => {
        const channel = open();
        channel.on("error", () => {});
        if (command === "sleep 20") {
          running = channel;
          return;
        }
        if (command.startsWith("systemctl show")) {
          if (command.includes("broken")) {
            channel.stderr.write("Failed to connect to bus");
            channel.exit(1);
            channel.end();
            return;
          }
          channel.write("LoadState=loaded\nActiveState=inactive\nDescription=Test service\n");
        } else {
          channel.write(Buffer.alloc(300_000, "a"));
        }
        channel.exit(0);
        channel.end();
      });
      session.on("signal", (_accept, _reject, { name }) => {
        signals.push(name);
        running?.exit("KILL", false, "");
        running?.end();
      });
      session.on("sftp", (open) => serveFiles(open(), files, username === "deploy"));
    }));
  });

  const client = new Client({ name: "integration", version: "1" });
  t.after(async () => {
    await client.close();
    await Promise.all([agent, server].map((listener) => new Promise((done) => listener.close(done))));
    await rm(dir, { recursive: true, force: true });
  });
  await listen(agent, socketPath);
  await listen(server, { port: 0, host: "127.0.0.1" });
  const target = { host: "127.0.0.1", port: server.address().port, username: "deploy", hostKeyFingerprint: fingerprint };
  const keyProfile = { ...target, username: "legacy", identityFile: "identity", passphraseEnv: "TEST_KEY_PASSPHRASE" };
  const profilesPath = join(dir, "profiles.json");
  await writeFile(join(dir, "identity"), identity, { mode: 0o600 });
  await writeFile(profilesPath, JSON.stringify({
    agent: target,
    encrypted: keyProfile,
    wrongPassphrase: { ...keyProfile, passphraseEnv: "TEST_WRONG_PASSPHRASE" },
    wrongHost: { ...target, hostKeyFingerprint: "SHA256:" + "A".repeat(43) },
  }));
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: {
      SSH_MCP_PROFILES: profilesPath, SSH_AUTH_SOCK: socketPath,
      TEST_KEY_PASSPHRASE: passphrase, TEST_WRONG_PASSPHRASE: "disposable-wrong-passphrase",
    },
  }));

  const call = (name, args) => client.callTool({ name, arguments: args });
  const ok = async (name, args) => {
    const res = await call(name, args);
    assert.ok(!res.isError, JSON.stringify(res));
    return res.structuredContent ?? JSON.parse(res.content[0].text);
  };

  const connectTool = (await client.listTools()).tools.find(({ name }) => name === "ssh_connect");
  assert.deepEqual(Object.keys(connectTool.inputSchema.properties), ["profile"]);
  assert.ok((await call("ssh_connect", { profile: "agent", password: "disposable-inline" })).isError);
  const mismatch = await call("ssh_connect", { profile: "wrongHost" });
  assert.match(mismatch.content[0].text, /host key does not match/i);
  assert.equal(authAttempts, 0);
  const wrongPassphrase = await call("ssh_connect", { profile: "wrongPassphrase" });
  assert.ok(wrongPassphrase.isError);
  assert.doesNotMatch(wrongPassphrase.content[0].text, /disposable/);
  const encrypted = await ok("ssh_connect", { profile: "encrypted" });
  assert.ok((await call("ssh_file_write", {
    sessionId: encrypted.sessionId, path: "/existing", content: "unsupported replacement", backup: false,
  })).isError);
  assert.equal(files.get("/existing").toString(), "original");
  await ok("ssh_disconnect", { sessionId: encrypted.sessionId });
  const { sessionId } = await ok("ssh_connect", { profile: "agent" });
  assert.ok(agentSignatures > 0);

  const full = await ok("ssh_exec", { sessionId, command: "echo test" });
  assert.equal(full.exitCode, 0);
  assert.equal(full.stdout.length, 256 * 1024);
  assert.equal(full.truncated, true);
  const timeout = await ok("ssh_exec", { sessionId, command: "sleep 20", timeout: 250 });
  assert.equal(timeout.timedOut, true);
  const { jobId } = await ok("ssh_job_start", { sessionId, command: "sleep 20" });
  assert.equal((await ok("ssh_job_kill", { jobId })).cancelRequested, true);
  let job;
  for (let attempt = 0; attempt < 30; attempt++) {
    job = await ok("ssh_job_status", { jobId });
    if (job.status !== "running") break;
    await delay(25);
  }
  assert.equal(job.status, "killed");
  assert.equal(job.exitSignal, "SIGKILL");
  assert.equal(signals.length, 2);

  const inactive = await ok("ssh_service_status", { sessionId, serviceName: "test.service" });
  assert.equal(inactive.status, "inactive");
  assert.ok((await call("ssh_service_status", { sessionId, serviceName: "broken.service" })).isError);
  assert.ok((await call("ssh_file_delete", { sessionId, path: "/existing" })).isError);
  assert.ok((await call("ssh_file_write", { sessionId, path: "/existing", content: "fail-upload" })).isError);
  assert.equal(files.get("/existing").toString(), "original");
  const { backupPath } = await ok("ssh_file_write", { sessionId, path: "/existing", content: "replacement" });
  assert.equal(files.get("/existing").toString(), "replacement");
  assert.equal(files.get(backupPath).toString(), "original");
  assert.ok((await call("ssh_file_write", { sessionId, path: "/new", content: "fail-close" })).isError);
  assert.equal(files.has("/new"), false);
  await ok("ssh_file_write", { sessionId, path: "/new", content: "created" });
  assert.equal(files.get("/new").toString(), "created");
  assert.deepEqual([...files.keys()].sort(), ["/existing", backupPath, "/new"]);
  await ok("ssh_disconnect", { sessionId });
});
