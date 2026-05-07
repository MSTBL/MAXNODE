import { execSync, spawn } from "node:child_process";

const ports = [3000, 5173];

function getListeningPidsOnWindows(port) {
  const cmd = `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique"`;

  try {
    const output = execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => Number(line))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

function killPidWindows(pid) {
  try {
    execSync(`taskkill /PID ${pid} /F`, { stdio: ["ignore", "ignore", "ignore"] });
    return true;
  } catch {
    return false;
  }
}

function cleanupPorts(portsToCleanup) {
  if (process.platform !== "win32") {
    return;
  }

  for (const port of portsToCleanup) {
    const pids = getListeningPidsOnWindows(port);
    if (!pids.length) {
      console.log(`[dev] port ${port} is free`);
      continue;
    }

    const killed = [];
    for (const pid of pids) {
      if (pid === process.pid) continue;
      if (killPidWindows(pid)) {
        killed.push(pid);
      }
    }

    if (killed.length) {
      console.log(`[dev] killed processes on port ${port}: ${killed.join(", ")}`);
    } else {
      console.log(`[dev] found processes on port ${port} but failed to kill them`);
    }
  }
}

function spawnProcess(name, command, args, options = {}) {
  const child = spawn(command, args, {
    stdio: "inherit",
    shell: true,
    env: process.env,
    ...options
  });

  child.on("exit", (code) => {
    if (!shuttingDown) {
      console.log(`[dev] ${name} exited with code ${code ?? 0}`);
      shutdown(code ?? 0);
    }
  });

  return child;
}

let shuttingDown = false;
let backend = null;
let frontend = null;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const child of [frontend, backend]) {
    if (child && !child.killed) {
      child.kill();
    }
  }

  setTimeout(() => process.exit(code), 250);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

cleanupPorts(ports);

backend = spawnProcess("backend", "npx", ["nodemon", "--watch", "src", "--ext", "js,json", "src/server.js"], {
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: "http://127.0.0.1:5173"
  }
});
frontend = spawnProcess("frontend", "npx", ["vite", "--host", "0.0.0.0", "--port", "5173", "--strictPort"]);

console.log("[dev] backend: http://127.0.0.1:3000");
console.log("[dev] frontend: http://127.0.0.1:5173");
