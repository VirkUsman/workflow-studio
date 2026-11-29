import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = { title: "Workflow Studio", description: "DAG workflow orchestration with retries and dead letters" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav className="nav">
          <strong>Workflow Studio</strong>
          <Link href="/">Workflows</Link>
          <Link href="/editor">Editor</Link>
          <Link href="/dead-letters">Dead letters</Link>
        </nav>
        <main>{children}</main>
      </body>
    </html>
  );
}
