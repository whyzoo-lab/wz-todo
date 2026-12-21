import type { NextConfig } from "next";

// Next injects inline bootstrap/hydration scripts and Tailwind ships inline styles, so those two
// directives must stay permissive. Everything else is locked down: no third-party scripts, no
// plugins, no <base> hijacking, and forms can only post back to us.
const appCsp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

// Routes that serve uploaded content set their own restrictive CSP per response.
// They are excluded here so this config cannot overwrite it.
const USER_CONTENT = "api/files";

const nextConfig: NextConfig = {
  // "standalone" produces the self-contained server the Dockerfile copies. Vercel builds its
  // own output and does not want it, so only emit it when self-hosting.
  ...(process.env.VERCEL ? {} : { output: "standalone" as const }),
  poweredByHeader: false,
  // next/image 는 아이콘 두 개에만 쓴다. 이미지 최적화(/_next/image)를 꺼 그 엔드포인트의 공격면(권고 GHSA-2xp9·2464·cjq9)을 없앤다.
  images: { unoptimized: true },
  async headers() {
    const base = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];
    // HSTS belongs to the TLS terminator (see deploy/Caddyfile.todo). Setting it here too would merge
    // into one comma-joined value, which browsers may discard entirely.
    return [
      {
        // The app itself: never framed, locked-down CSP.
        source: `/((?!${USER_CONTENT}).*)`,
        headers: [...base, { key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: appCsp }],
      },
      {
        source: "/api/files/:path*",
        headers: [...base, { key: "X-Frame-Options", value: "DENY" }],
      },
      {
        // 서비스 워커는 브라우저/CDN 이 캐시하면 갱신이 늦어진다. 앞 규칙의 보안 헤더는 그대로 두고 이 헤더만 더한다.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
