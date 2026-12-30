import type { Metadata } from "next";
import { IBM_Plex_Mono, Newsreader, Noto_Sans_SC, Noto_Serif_SC } from "next/font/google";
import "./globals.css";

const sans = Noto_Sans_SC({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  variable: "--font-sans",
  display: "swap",
});

const serif = Noto_Serif_SC({
  subsets: ["latin"],
  weight: ["600", "700"],
  variable: "--font-serif",
  display: "swap",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
});

const latinSerif = Newsreader({
  subsets: ["latin"],
  weight: ["600", "700"],
  variable: "--font-latin-serif",
  display: "swap",
});

export const metadata: Metadata = {
  title: "投资流量APP",
  description:
    "投资信息流与实时流量榜单。自动翻译为简体中文，持续更新宏观、资本与官方热度数据。",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="zh-CN"
      data-theme="dark"
      className={`${sans.variable} ${serif.variable} ${latinSerif.variable} ${mono.variable} h-full antialiased`}
    >
      <head>
        <meta property="og:title" content="投资流量APP" />
        <meta property="og:image" content="/og.jpg" />
        <meta property="og:image:type" content="image/jpeg" />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta name="twitter:card" content="summary_large_image" />
      </head>
      <body className="min-h-full">{children}</body>
    </html>
  );
}
