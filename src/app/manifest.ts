import type { MetadataRoute } from "next";

// 색은 globals.css 라이트 토큰과 같은 값: --canvas #f1ede6 (아이콘은 scripts/build-icons.mjs 가 만든다)
const CANVAS = "#f1ede6";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "WZ todo",
    short_name: "WZ todo",
    description: "와이주 팀이 함께 쓰는 할 일 보드",
    lang: "ko",
    start_url: "/projects",
    display: "standalone",
    background_color: CANVAS,
    theme_color: CANVAS,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
