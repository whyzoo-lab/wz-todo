import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/LoginForm";
import { nextPathAfterLogin } from "@/lib/client-api";
import { getSessionUser } from "@/lib/session";

export const metadata: Metadata = { title: "로그인" };

/** `?next=<앱 안 경로>` 면 로그인한 뒤 그리로 돌아간다(초대 링크 등). */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const next = nextPathAfterLogin((await searchParams).next);
  if (await getSessionUser()) redirect(next);
  return <LoginForm next={next} />;
}
