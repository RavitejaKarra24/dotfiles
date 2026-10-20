import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { MetadataRecord } from "./metadata.js";

export const POLICY = Object.freeze({
  days: 14,
  bytes: 8 * 1024 * 1024,
  files: 128,
  chunkBytes: 64 * 1024,
  bufferRecords: 64,
  scanEntries: 512,
});
const LOG_NAME = /^metadata-\d{13}-[0-9a-f-]{36}\.jsonl$/;
const flags = fs.constants;
const uid = process.getuid?.();
function owned(stat: fs.Stats) {
  return uid !== undefined && stat.uid === uid;
}
function regular(stat: fs.Stats) {
  return (
    stat.isFile() &&
    owned(stat) &&
    stat.nlink === 1 &&
    (stat.mode & 0o777) === 0o600
  );
}
function reject(): never {
  throw new Error("Recorder storage unavailable");
}

// No recursive mkdir, path overrides from configuration, or names derived from events.
// Check every ancestor, not only the final path component. O_NOFOLLOW also protects opens.
function checkAncestors(directory: string) {
  const absolute = path.resolve(directory);
  if (
    absolute !== directory ||
    uid === undefined ||
    !flags.O_NOFOLLOW ||
    !flags.O_DIRECTORY
  )
    reject();
  const parts = absolute.split(path.sep).filter(Boolean);
  let current = path.parse(absolute).root;
  for (const part of parts) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (!owned(stat) && stat.uid !== 0)
    )
      reject();
    // System sticky directories (e.g. /tmp) are safe ancestors of user-owned private dirs.
    if (
      (stat.mode & 0o022) !== 0 &&
      !(stat.uid === 0 && (stat.mode & 0o1000) !== 0)
    )
      reject();
  }
}

export function createStorage(directory: string, now = Date.now) {
  let failed = false;
  let buffer: string[] = [];
  let bufferBytes = 0;
  const clear = () => {
    buffer = [];
    bufferBytes = 0;
  };
  const fail = () => {
    failed = true;
    clear();
  };
  const withDirectory = <T>(action: (directoryFd: number) => T) => {
    checkAncestors(path.dirname(directory));
    try {
      fs.mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EEXIST"
      ))
        throw error;
    }
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !owned(stat)) reject();
    const fd = fs.openSync(
      directory,
      flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW,
    );
    try {
      const opened = fs.fstatSync(fd);
      if (!owned(opened) || opened.ino !== stat.ino || opened.dev !== stat.dev)
        reject();
      fs.fchmodSync(fd, 0o700);
      return action(fd);
    } finally {
      fs.closeSync(fd);
    }
  };
  const assertDirectory = (fd: number) => {
    const a = fs.fstatSync(fd);
    const b = fs.lstatSync(directory);
    if (
      !b.isDirectory() ||
      b.isSymbolicLink() ||
      a.dev !== b.dev ||
      a.ino !== b.ino
    )
      reject();
    checkAncestors(path.dirname(directory));
  };
  const readControl = (directoryFd: number) => {
    assertDirectory(directoryFd);
    let fd: number;
    try {
      fd = fs.openSync(
        path.join(directory, "control.json"),
        flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK,
      );
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return true;
      throw error;
    }
    try {
      const stat = fs.fstatSync(fd);
      if (!regular(stat) || stat.size > 128) reject();
      const bytes = Buffer.alloc(129);
      const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (count > 128) reject();
      const control: unknown = JSON.parse(
        bytes.subarray(0, count).toString("utf8"),
      );
      if (
        typeof control !== "object" ||
        control === null ||
        Array.isArray(control) ||
        Object.keys(control).length !== 1 ||
        !("enabled" in control) ||
        typeof control.enabled !== "boolean"
      )
        reject();
      return control.enabled;
    } finally {
      fs.closeSync(fd);
    }
  };
  const enabled = () => {
    try {
      return withDirectory(readControl);
    } catch {
      fail();
      return false;
    }
  };
  const withLock = <T>(directoryFd: number, action: () => T) => {
    assertDirectory(directoryFd);
    const lock = path.join(directory, ".recorder-lock");
    // Exclusive cooperative lock bounds total retained bytes across simultaneous Pi processes.
    // A crash can leave this empty lock behind: fail closed; never steal another writer's lock.
    const fd = fs.openSync(
      lock,
      flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW,
      0o600,
    );
    try {
      fs.fchmodSync(fd, 0o600);
      return action();
    } finally {
      fs.closeSync(fd);
      assertDirectory(directoryFd);
      fs.unlinkSync(lock);
    }
  };
  const prune = (directoryFd: number, incoming = 0) => {
    assertDirectory(directoryFd);
    const logs: {
      name: string;
      size: number;
      at: number;
      ino: number;
      dev: number;
    }[] = [];
    const dir = fs.opendirSync(directory);
    try {
      let count = 0;
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        if (++count > POLICY.scanEntries) reject();
        if (!LOG_NAME.test(entry.name)) continue;
        const stat = fs.lstatSync(path.join(directory, entry.name));
        if (!regular(stat)) reject();
        logs.push({
          name: entry.name,
          size: stat.size,
          at: Number(entry.name.slice(9, 22)),
          ino: stat.ino,
          dev: stat.dev,
        });
      }
    } finally {
      dir.closeSync();
    }
    logs.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
    let size = logs.reduce((total, log) => total + log.size, 0);
    let count = logs.length;
    for (const log of logs) {
      if (
        log.at >= now() - POLICY.days * 86400_000 &&
        size + incoming <= POLICY.bytes &&
        count + (incoming > 0 ? 1 : 0) <= POLICY.files
      )
        continue;
      assertDirectory(directoryFd);
      const filename = path.join(directory, log.name);
      const stat = fs.lstatSync(filename);
      if (!regular(stat) || stat.ino !== log.ino || stat.dev !== log.dev)
        reject();
      fs.unlinkSync(filename);
      size -= log.size;
      count--;
    }
  };
  const flush = () => {
    if (buffer.length === 0) return;
    const chunk = buffer.join("");
    clear(); // Never retain/retry an unbounded queue following an I/O failure.
    try {
      withDirectory((directoryFd) => {
        if (!readControl(directoryFd)) return;
        withLock(directoryFd, () => {
          // Serialize the final switch check with cooperating on/off commands.
          if (!readControl(directoryFd)) return;
          prune(directoryFd, Buffer.byteLength(chunk));
          assertDirectory(directoryFd);
          const filename = path.join(
            directory,
            `metadata-${now()}-${randomUUID()}.jsonl`,
          );
          const fd = fs.openSync(
            filename,
            flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW,
            0o600,
          );
          try {
            fs.fchmodSync(fd, 0o600);
            fs.writeFileSync(fd, chunk, "utf8");
          } finally {
            fs.closeSync(fd);
          }
        });
      });
    } catch {
      fail();
    }
  };
  return {
    active() {
      const active = enabled();
      if (!active) clear();
      return active;
    },
    write(record: MetadataRecord) {
      const line = `${JSON.stringify(record)}\n`;
      const bytes = Buffer.byteLength(line);
      if (bytes > POLICY.chunkBytes) {
        fail();
        return;
      }
      if (bufferBytes + bytes > POLICY.chunkBytes) flush();
      buffer.push(line);
      bufferBytes += bytes;
      if (buffer.length >= POLICY.bufferRecords) flush();
    },
    flush,
    clear,
    maintain() {
      try {
        withDirectory((fd) => {
          if (readControl(fd))
            withLock(fd, () => {
              if (readControl(fd)) prune(fd);
            });
        });
      } catch {
        fail();
      }
    },
    setEnabled(value: boolean) {
      clear();
      try {
        withDirectory((directoryFd) =>
          withLock(directoryFd, () => {
            // Validate any existing destination. Renaming never follows it, but fail closed on unsafe state.
            readControl(directoryFd);
            const temporary = path.join(
              directory,
              `.control-${randomUUID()}.tmp`,
            );
            const fd = fs.openSync(
              temporary,
              flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW,
              0o600,
            );
            try {
              try {
                fs.fchmodSync(fd, 0o600);
                fs.writeFileSync(fd, `${JSON.stringify({ enabled: value })}\n`);
                fs.fsyncSync(fd);
              } finally {
                fs.closeSync(fd);
              }
              assertDirectory(directoryFd);
              fs.renameSync(temporary, path.join(directory, "control.json"));
            } finally {
              assertDirectory(directoryFd);
              try {
                fs.unlinkSync(temporary);
              } catch (error) {
                if (!(
                  error instanceof Error &&
                  "code" in error &&
                  error.code === "ENOENT"
                ))
                  throw error;
              }
            }
          }),
        );
        failed = false;
        return true;
      } catch {
        fail();
        return false;
      }
    },
    status() {
      return {
        enabled: enabled(),
        storageError: failed,
        buffered: buffer.length,
        ...POLICY,
      };
    },
  };
}
