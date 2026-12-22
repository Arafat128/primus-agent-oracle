import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Primus Agent Oracle — Proof-Carrying AI Agent Data",
  description:
    "Generate cryptographically verifiable Primus zkTLS proofs for public HTTPS APIs, verify attestations independently, anchor on BSC Testnet, and connect any AI agent via MCP.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#09090b] text-zinc-100 antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
