export class WorkerEntrypoint {
  constructor(_ctx, env) { this.env = env; }
}

export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
