import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter, Noto_Sans_KR } from "next/font/google";
import { NightSkyBackground } from "@/components/NightSkyBackground";
import { DialogProvider } from "@/components/DialogProvider";
import { ToastProvider } from "@/components/ToastProvider";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"], display: "swap" });
const notoSansKr = Noto_Sans_KR({ variable: "--font-noto-sans-kr", subsets: ["latin"], weight: ["300", "400", "500", "700"], display: "swap" });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "WZ todo", template: "%s | WZ todo" },
  description: "와이주 팀이 함께 쓰는 할 일 보드",
  appleWebApp: { capable: true, title: "WZ todo", statusBarStyle: "default" },
};

// 주소창·상태 표시줄 색 = globals.css 의 --canvas (라이트 #f1ede6, 다크 #07070f)
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f1ede6" },
    { media: "(prefers-color-scheme: dark)", color: "#07070f" },
  ],
  viewportFit: "cover",
};

const themeScript = `(function(){try{var t=localStorage.getItem('theme');if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme='light';}})();`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko" className={`${inter.variable} ${notoSansKr.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <NightSkyBackground />
        <ToastProvider>
          <DialogProvider>{children}</DialogProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
