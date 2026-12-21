import { NextResponse } from "next/server";
import { get } from "@/lib/db";

export async function GET() {
  try {
    await get("SELECT 1 AS ok");
    // 드라이버는 PostgreSQL 만 연다(driver.ts) — 여기까지 왔으면 PostgreSQL 에 붙은 것이다.
    return NextResponse.json({ ok: true, service: "wz-todo", database: "postgres" });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
