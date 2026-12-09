declare module "cloudflare:workers" {
  export class DurableObject {
    constructor(ctx: any, env: any);
    ctx: any;
    env: any;
    [name: string]: any;
  }
}

declare module "*.html" {
  const text: string;
  export default text;
}

declare const WebSocketPair: any;

interface ResponseInit {
  webSocket?: any;
}
