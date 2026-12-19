import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadOrCreateMortgageIdentityFingerprinter } from "../../electron/mortgageIdentityKey.js";
import { createMortgageIdentityFingerprinter } from "../../src/domain/import/mortgageIdentityFingerprint.js";

it("keeps a new mortgage identity stable when Electron's encryption key changes", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-key-"));
  const path = join(directory, "identity.bin");
  const electronStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`electron:${value}`),
    decryptString: () => { throw new Error("Electron encryption key changed"); },
  };
  const durableStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`native:${value}`),
    decryptString: (value: Buffer) => {
      const text = value.toString();
      if (!text.startsWith("native:")) throw new Error("Invalid native ciphertext");
      return text.slice("native:".length);
    },
  };
  try {
    const first = loadOrCreateMortgageIdentityFingerprinter(path, electronStorage, durableStorage);
    const reopened = loadOrCreateMortgageIdentityFingerprinter(path, electronStorage, durableStorage);
    expect(reopened.fingerprint("synthetic-loan-123")).toBe(first.fingerprint("synthetic-loan-123"));
  } finally {
    rmSync(path, { force: true });
    rmdirSync(directory);
  }
});

it("uses the key another startup published while this startup was encrypting", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-key-race-"));
  const path = join(directory, "identity.bin");
  const existingKey = Buffer.alloc(32, 7);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => {
      writeFileSync(path, Buffer.from(existingKey.toString("base64")));
      return Buffer.from(value);
    },
    decryptString: (value: Buffer) => value.toString(),
  };
  try {
    const identity = loadOrCreateMortgageIdentityFingerprinter(path, storage);
    const existing = createMortgageIdentityFingerprinter(existingKey);
    expect(identity.fingerprint("synthetic-loan-123")).toBe(existing.fingerprint("synthetic-loan-123"));
    expect(loadOrCreateMortgageIdentityFingerprinter(path, storage).keyId).toBe(existing.keyId);
  } finally {
    rmSync(path, { force: true });
    rmdirSync(directory);
  }
});

it("preserves an existing Electron-protected identity when native protection is available", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-key-legacy-"));
  const path = join(directory, "identity.bin");
  const existingKey = Buffer.alloc(32, 9);
  const ciphertext = Buffer.from(`electron:${existingKey.toString("base64")}`);
  const electronStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`electron:${value}`),
    decryptString: (value: Buffer) => value.toString().slice("electron:".length),
  };
  const nativeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: () => { throw new Error("Existing keys must not be replaced"); },
    decryptString: () => { throw new Error("Existing keys must not be decrypted as native keys"); },
  };
  try {
    writeFileSync(path, ciphertext);
    const identity = loadOrCreateMortgageIdentityFingerprinter(path, electronStorage, nativeStorage);
    expect(identity.keyId).toBe(createMortgageIdentityFingerprinter(existingKey).keyId);
    expect(readFileSync(path)).toEqual(ciphertext);
  } finally {
    rmSync(path, { force: true });
    rmdirSync(directory);
  }
});

it("does not replace an existing key when its protection can no longer decrypt it", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-key-unreadable-"));
  const path = join(directory, "identity.bin");
  const ciphertext = Buffer.from("synthetic-existing-ciphertext");
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: () => { throw new Error("Cannot decrypt existing key"); },
  };
  try {
    writeFileSync(path, ciphertext);
    expect(() => loadOrCreateMortgageIdentityFingerprinter(path, storage, storage))
      .toThrow("Cannot decrypt existing key");
    expect(readFileSync(path)).toEqual(ciphertext);
  } finally {
    rmSync(path, { force: true });
    rmdirSync(directory);
  }
});

it("fails without writing a key when native encryption is unavailable", () => {
  const directory = mkdtempSync(join(tmpdir(), "budget-mortgage-key-unavailable-"));
  const path = join(directory, "identity.bin");
  const electronStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  };
  const nativeStorage = { ...electronStorage, isEncryptionAvailable: () => false };
  try {
    expect(() => loadOrCreateMortgageIdentityFingerprinter(path, electronStorage, nativeStorage))
      .toThrow("Operating-system encryption is unavailable");
    expect(() => readFileSync(path)).toThrow();
  } finally {
    rmSync(path, { force: true });
    rmdirSync(directory);
  }
});
