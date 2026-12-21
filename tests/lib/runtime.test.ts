import { expect, test, vi } from "vitest";
import { createDriver } from "@/lib/driver";
import { assertProductionConfig, isPostgresUrl } from "@/lib/runtime";

test("production refuses an empty or short SESSION_SECRET", () => {
  expect(() => assertProductionConfig({ NODE_ENV: "production" })).toThrow("SESSION_SECRET");
  expect(() => assertProductionConfig({ NODE_ENV: "production", SESSION_SECRET: "" })).toThrow("SESSION_SECRET");
  expect(() => assertProductionConfig({ NODE_ENV: "production", SESSION_SECRET: "x".repeat(31) })).toThrow("SESSION_SECRET");
});

const PG = "postgres://wztodo:pw@127.0.0.1:5432/wztodo?sslmode=disable";

test("production accepts a 32+ character SESSION_SECRET with a Postgres DATABASE_URL", () => {
  expect(() => assertProductionConfig({ NODE_ENV: "production", SESSION_SECRET: "x".repeat(32), DATABASE_URL: PG })).not.toThrow();
});

test("production refuses a DATABASE_URL that is not PostgreSQL", () => {
  const secret = "x".repeat(32);
  expect(() => assertProductionConfig({ NODE_ENV: "production", SESSION_SECRET: secret })).toThrow("DATABASE_URL");
  expect(() => assertProductionConfig({ NODE_ENV: "production", SESSION_SECRET: secret, DATABASE_URL: " " })).toThrow("DATABASE_URL");
  expect(() => assertProductionConfig({ NODE_ENV: "production", SESSION_SECRET: secret, DATABASE_URL: "file:./x.sqlite" })).toThrow("DATABASE_URL");
});

test("development and test do not require SESSION_SECRET", () => {
  expect(() => assertProductionConfig({ NODE_ENV: "development" })).not.toThrow();
  expect(() => assertProductionConfig({ NODE_ENV: "test" })).not.toThrow();
  expect(() => assertProductionConfig({})).not.toThrow();
});

test("isPostgresUrl accepts only postgres:// and postgresql://", () => {
  expect(isPostgresUrl(PG)).toBe(true);
  expect(isPostgresUrl(" postgresql://u@h/db ")).toBe(true);
  expect(isPostgresUrl(undefined)).toBe(false);
  expect(isPostgresUrl("")).toBe(false);
  expect(isPostgresUrl("file:./x.sqlite")).toBe(false);
  expect(isPostgresUrl("mysql://u@h/db")).toBe(false);
});

test("the driver refuses to open anything but PostgreSQL, in every environment", async () => {
  for (const value of ["", "file:./dev.sqlite", ":memory:"]) {
    vi.stubEnv("DATABASE_URL", value);
    await expect(createDriver()).rejects.toThrow("DATABASE_URL");
  }
  vi.unstubAllEnvs();
});
