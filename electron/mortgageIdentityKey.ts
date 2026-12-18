import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  createMortgageIdentityFingerprinter,
  type MortgageIdentityFingerprinter,
} from "../src/domain/import/mortgageIdentityFingerprint.js";

interface ProtectedStringStorage {
  isEncryptionAvailable: () => boolean;
  encryptString: (value: string) => Buffer;
  decryptString: (value: Buffer) => string;
}

const nativeKeyHeader = Buffer.from("budget-mortgage-dpapi-v1\0", "utf8");

function decodeMortgageIdentityKey(encodedKey: string): Buffer {
  const key = Buffer.from(encodedKey, "base64");
  if (key.byteLength !== 32 || key.toString("base64") !== encodedKey) {
    throw new Error("The protected mortgage identity key is invalid.");
  }
  return key;
}

export function loadOrCreateMortgageIdentityFingerprinter(
  keyPath: string,
  protectedStorage: ProtectedStringStorage,
  nativeStorage?: ProtectedStringStorage
): MortgageIdentityFingerprinter {
  function loadExisting(): MortgageIdentityFingerprinter {
    const encryptedKey = readFileSync(keyPath);
    const usesNativeStorage = encryptedKey.subarray(0, nativeKeyHeader.length).equals(nativeKeyHeader);
    const storage = usesNativeStorage ? nativeStorage : protectedStorage;
    if (storage === undefined || !storage.isEncryptionAvailable()) {
      throw new Error("Operating-system encryption is unavailable for the mortgage identity key.");
    }
    return createMortgageIdentityFingerprinter(
      decodeMortgageIdentityKey(storage.decryptString(
        usesNativeStorage ? encryptedKey.subarray(nativeKeyHeader.length) : encryptedKey
      ))
    );
  }

  if (existsSync(keyPath)) return loadExisting();
  const storage = nativeStorage ?? protectedStorage;
  if (!storage.isEncryptionAvailable()) {
    throw new Error("Operating-system encryption is unavailable for the mortgage identity key.");
  }
  mkdirSync(dirname(keyPath), { recursive: true });
  const key = randomBytes(32);
  const ciphertext = storage.encryptString(key.toString("base64"));
  const encryptedKey = nativeStorage === undefined
    ? ciphertext
    : Buffer.concat([nativeKeyHeader, ciphertext]);
  const temporaryPath = `${keyPath}.${randomUUID()}.tmp`;
  writeFileSync(temporaryPath, encryptedKey, { flag: "wx", mode: 0o600 });
  try {
    linkSync(temporaryPath, keyPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      return loadExisting();
    }
    throw error;
  } finally {
    rmSync(temporaryPath, { force: true });
  }
  return createMortgageIdentityFingerprinter(key);
}
