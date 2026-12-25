import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { OpsNav } from "@/components/OpsNav";
import { currentUser } from "@/lib/auth";

export default async function OpsLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  if (!user) redirect("/login");
  return (
    <div className="shell">
      <OpsNav name={user.name} />
      {children}
    </div>
  );
}
