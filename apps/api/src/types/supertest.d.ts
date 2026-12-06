declare module "supertest" {
  import type { Express } from "express";

  type TestResponse = {
    status: number;
    text: string;
    headers: Record<string, string | string[] | undefined>;
    body: {
      error?: {
        code?: string;
        message?: string;
      };
      [key: string]: unknown;
    };
  };

  type TestRequest = Promise<TestResponse> & {
    set(name: string, value: string | string[]): TestRequest;
    send(body: unknown): TestRequest;
    query(values: Record<string, string>): TestRequest;
  };

  type TestAgent = {
    get(path: string): TestRequest;
    post(path: string): TestRequest;
    put(path: string): TestRequest;
    patch(path: string): TestRequest;
    delete(path: string): TestRequest;
  };

  export default function request(app: Express): TestAgent;
}
