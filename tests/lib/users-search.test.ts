import { beforeEach, expect, test } from "vitest";
import { INVITE_SEARCH_MIN_LENGTH, USER_SEARCH_LIMIT, userSearchQuery } from "@/lib/invite-view";
import { searchActiveUsers } from "@/lib/users";
import { makeUser, resetDb } from "../helpers/db";

beforeEach(resetDb);

test("userSearchQuery: members need at least 2 trimmed characters; admins may search anything; at most 100 characters", () => {
  expect(INVITE_SEARCH_MIN_LENGTH).toBe(2);
  for (const raw of ["", " ", "a", "  a  ", "김", "%"]) expect(userSearchQuery(raw, false), JSON.stringify(raw)).toBeNull();
  expect(userSearchQuery(" ab ", false)).toBe("ab");
  expect(userSearchQuery("김태", false)).toBe("김태");
  expect(userSearchQuery("", true)).toBe("");
  expect(userSearchQuery(" a ", true)).toBe("a");
  expect(userSearchQuery(`  ${"x".repeat(150)}`, false)).toBe("x".repeat(100));
});

test("member search returns at most 10 people", async () => {
  expect(USER_SEARCH_LIMIT).toBe(10);
  for (let i = 0; i < 12; i += 1) await makeUser({ name: `검색-${String(i).padStart(2, "0")}`, email: `search-${i}@example.com` });
  const found = await searchActiveUsers("검색", USER_SEARCH_LIMIT);
  expect(found).toHaveLength(10);
  expect(found[0]).toEqual({ id: expect.any(String), name: "검색-00", email: "search-0@example.com" });
});
