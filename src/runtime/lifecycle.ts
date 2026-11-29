import { AppError } from "../observability/errors.js";
export class OperationLifecycle {
  private pending = new Set<Promise<unknown>>();
  private closing = false;
  private generationAbort = new AbortController();
  get generationSignal(): AbortSignal {
    return this.generationAbort.signal;
  }
  get isStopping(): boolean {
    return this.closing;
  }
  get pendingOperations(): number {
    return this.pending.size;
  }
  run = async <T>(action: () => Promise<T>): Promise<T> => {
    if (this.closing) throw new AppError("SHUTTING_DOWN");
    // Schedule action after registration, so synchronous shutdown observes accepted work.
    const promise = Promise.resolve().then(action);
    this.pending.add(promise);
    try {
      return await promise;
    } finally {
      this.pending.delete(promise);
    }
  };
  stopAccepting = (): void => {
    this.closing = true;
    this.generationAbort.abort(new AppError("SHUTTING_DOWN"));
  };
  drain = async (timeoutMs: number): Promise<boolean> => {
    if (!this.closing) throw new Error("Stop accepting work before draining.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.allSettled([...this.pending]).then(() => true),
        new Promise<boolean>((r) => {
          timer = setTimeout(() => r(false), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
}
