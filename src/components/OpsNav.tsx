"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/lib/client";

const LINKS = [
  { href: "/ops", label: "Queue" },
  { href: "/ops/numbers", label: "Numbers" },
  { href: "/ops/brands", label: "Brand rules" },
  { href: "/ops/test", label: "Test a chat" },
];

export function OpsNav({ name }: { name: string }) {
  const path = usePathname();
  async function signOut() {
    await api("/api/ops/logout", { method: "POST" });
    window.location.href = "/login";
  }
  return (
    <header className="topbar">
      <a className="skip" href="#main">Skip to content</a>
      <Link href="/ops" className="brandmark" translate="no"><span>NDR</span>Rescue</Link>
      <nav className="topnav" aria-label="Console">
        {LINKS.map((l) => (
          <Link key={l.href} href={l.href} aria-current={path === l.href ? "page" : undefined}>{l.label}</Link>
        ))}
      </nav>
      <div className="who">
        <span className="name">{name}</span>
        <button className="btn" onClick={signOut}>Sign out</button>
      </div>
    </header>
  );
}
