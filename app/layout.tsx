import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Wordle Together",
  description: "Solve Wordle with a friend: shared board, voice chat, private rooms and random matchmaking.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light" data-contrast="0" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
