import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/session";

/** 첫 화면: 로그인했으면 프로젝트 목록(처음 가입한 사람도 여기서 시작한다 — 사용자 요청 2026-10-29), 아니면 로그인. */
export default async function Home() {
  const user = await getSessionUser();
  redirect(user ? "/projects" : "/login");
}
