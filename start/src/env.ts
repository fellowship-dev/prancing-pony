export type Bound = string | number | null;

export interface D1Statement {
  bind(...values: Bound[]): D1Statement;
  first<Row>(): Promise<Row | null>;
  run(): Promise<{ meta: { changes: number } }>;
  all<Row>(): Promise<{ results: Row[] }>;
}

export interface D1 {
  prepare(sql: string): D1Statement;
}

export interface EmailAddress {
  email: string;
  name: string;
}

export interface Mail {
  to: string;
  from: EmailAddress;
  replyTo: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<{ messageId: string }>;
}

export interface Env {
  DB: D1;
  EMAIL: Mailer;
  START_PAGE: string;
  ZONE: string;
  ZONE_ID: string;
  WORKERS_SUBDOMAIN: string;
  MAIL_FROM: string;
  MAIL_REPLY_TO: string;
  CODE_KEY: string;
  POOL_KEY: string;
  POOL_TOKEN: string;
  ROUTES_TOKEN: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_OFF?: string;
  CODES_A_DAY?: string;
}

export interface Waits {
  waitUntil(work: Promise<unknown>): void;
}
