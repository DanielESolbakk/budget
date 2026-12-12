export class LedgerOperationCoordinator {
  private tail: Promise<void> = Promise.resolve();
  private blockedBy: Error | undefined;

  blockUntilRestart(error: Error): void {
    this.blockedBy = error;
  }

  assertAvailable(): void {
    if (this.blockedBy !== undefined) throw this.blockedBy;
  }

  runExclusive<Result>(operation: () => Result | Promise<Result>): Promise<Result> {
    const result = this.tail.then(() => {
      this.assertAvailable();
      return operation();
    });
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}