import { Dpapi, isPlatformSupported } from "@primno/dpapi";

export const windowsMortgageIdentityStorage = {
  isEncryptionAvailable: (): boolean => isPlatformSupported,
  encryptString: (value: string): Buffer => Buffer.from(
    Dpapi.protectData(Buffer.from(value, "utf8"), null, "CurrentUser")
  ),
  decryptString: (value: Buffer): string => Buffer.from(
    Dpapi.unprotectData(value, null, "CurrentUser")
  ).toString("utf8"),
};
